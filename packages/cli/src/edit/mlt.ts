import type { ResolvedClip, ResolvedEdit, ResolvedOverlay } from './schema.js';

export interface MltExportOptions {
  /** Use relative paths instead of absolute paths (default: false for reliable melt/Kdenlive resolution). */
  relativePaths?: boolean;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toFrames(seconds: number, fps: number): number {
  return Math.max(0, Math.round(seconds * fps));
}

function fpsFraction(fps: number): { num: number; den: number } {
  if (Math.abs(fps - 23.976) < 0.01) return { num: 24000, den: 1001 };
  if (Math.abs(fps - 29.97) < 0.01) return { num: 30000, den: 1001 };
  if (Math.abs(fps - 59.94) < 0.01) return { num: 60000, den: 1001 };
  const num = Math.round(fps * 1000);
  return num % 1000 === 0 ? { num: num / 1000, den: 1 } : { num, den: 1000 };
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

function packOverlayLanes(overlays: readonly ResolvedOverlay[]): ResolvedOverlay[][] {
  const lanes: ResolvedOverlay[][] = [];
  const sorted = [...overlays].sort((a, b) => a.atS - b.atS);
  for (const overlay of sorted) {
    let placed = false;
    for (const lane of lanes) {
      const last = lane[lane.length - 1]!;
      if (last.endS <= overlay.atS + 1e-4) {
        lane.push(overlay);
        placed = true;
        break;
      }
    }
    if (!placed) lanes.push([overlay]);
  }
  return lanes;
}

interface ClipFramePlan {
  idx: number;
  clip: ResolvedClip;
  inF: number;
  durF: number;
  outF: number;
  startF: number;
  endF: number;
  transInDurF: number;
}

interface OverlayMatteFramePlan {
  mattePid: string;
  fgPlaylistId: string;
  mattePlaylistId: string;
  tractorId: string;
  inF: number;
  outF: number;
}

interface OverlayFramePlan {
  pid: string;
  overlay: ResolvedOverlay;
  inF: number;
  durF: number;
  outF: number;
  startF: number;
  endF: number;
  mattePlan?: OverlayMatteFramePlan;
}

/**
 * Generates an MLT CLI profile file so `melt -profile <file>` renders at the exact edit
 * dimensions, frame rate, and BT.709 colorspace instead of falling back to `dv_pal` (720x576).
 */
export function buildMltProfile(edit: ResolvedEdit): string {
  const { num: fpsNum, den: fpsDen } = fpsFraction(edit.fps);
  const ratioDiv = gcd(edit.width, edit.height);
  const darNum = edit.width / ratioDiv;
  const darDen = edit.height / ratioDiv;
  return [
    `description=Bayaan ${edit.width}x${edit.height} ${edit.fps}fps`,
    `frame_rate_num=${fpsNum}`,
    `frame_rate_den=${fpsDen}`,
    `width=${edit.width}`,
    `height=${edit.height}`,
    'progressive=1',
    'sample_aspect_num=1',
    'sample_aspect_den=1',
    `display_aspect_num=${darNum}`,
    `display_aspect_den=${darDen}`,
    'colorspace=709',
    '',
  ].join('\n');
}

/**
 * Generates a valid MLT 7+ XML document (renderable headless via `melt` and openable in Kdenlive).
 * - Wraps A/B base tracks inside a dedicated `v1_tractor` so `luma` dissolves (including B→A `reverse=1`)
 *   and non-overlapping B-track `qtblend` intervals compose cleanly without overwriting dissolves.
 * - Mixes native clip audio via `mix` transitions when `edit.audio` is omitted (so renders are never silent).
 * - Computes integer frame spans once per clip/overlay to prevent 1-frame rounding mismatches.
 */
export function buildMltXml(edit: ResolvedEdit, options: MltExportOptions = {}): string {
  const relativePaths = options.relativePaths === true;
  const { num: fpsNum, den: fpsDen } = fpsFraction(edit.fps);
  const ratioDiv = gcd(edit.width, edit.height);
  const darNum = edit.width / ratioDiv;
  const darDen = edit.height / ratioDiv;
  const mediaPath = (abs: string, rel: string) => escapeXml(relativePaths ? rel : abs);

  // Pre-compute exact integer frame boundaries once so producers, playlists, and transitions match identically.
  const clipPlans: ClipFramePlan[] = [];
  let cursorF = 0;
  edit.clips.forEach((clip, idx) => {
    const speed = clip.speed ?? 1;
    const inF = toFrames(clip.inS / speed, edit.fps);
    const durF = Math.max(1, toFrames(clip.durationS, edit.fps));
    const transInDurF = clip.transitionIn ? Math.max(1, toFrames(clip.transitionIn.durationS, edit.fps)) : 0;
    const startF = Math.max(0, cursorF - transInDurF);
    const endF = startF + durF - 1;
    clipPlans.push({ idx, clip, inF, durF, outF: inF + durF - 1, startF, endF, transInDurF });
    cursorF = startF + durF;
  });
  const totalFrames = Math.max(1, cursorF);

  const overlayLanes = packOverlayLanes(edit.overlays);
  const overlayLanePlans: OverlayFramePlan[][] = [];
  let ovCounter = 0;
  for (const lane of overlayLanes) {
    const lanePlans: OverlayFramePlan[] = [];
    let laneCursor = 0;
    for (const overlay of lane) {
      const ovIdx = ovCounter++;
      const pid = `overlay_${ovIdx}`;
      const ovSpeed = overlay.kind === 'image' ? 1 : (overlay.speed ?? 1);
      const inF = overlay.kind === 'image' ? 0 : toFrames(overlay.inS / ovSpeed, edit.fps);
      const startF = Math.min(totalFrames - 1, Math.max(laneCursor, toFrames(overlay.atS, edit.fps)));
      const durF = Math.max(1, Math.min(totalFrames - startF, toFrames(overlay.durationS, edit.fps)));
      const endF = startF + durF - 1;
      let mattePlan: OverlayMatteFramePlan | undefined;
      if (overlay.matte) {
        const matteInF = overlay.matte.kind === 'image' ? 0 : toFrames(overlay.matte.inS, edit.fps);
        mattePlan = {
          mattePid: `${pid}_matte`,
          fgPlaylistId: `playlist_${pid}_fg`,
          mattePlaylistId: `playlist_${pid}_matte`,
          tractorId: `overlay_matte_tractor_${ovIdx}`,
          inF: matteInF,
          outF: matteInF + durF - 1,
        };
      }
      lanePlans.push({
        pid,
        overlay,
        inF,
        durF,
        outF: inF + durF - 1,
        startF,
        endF,
        ...(mattePlan ? { mattePlan } : {}),
      });
      laneCursor = endF + 1;
    }
    overlayLanePlans.push(lanePlans);
  }

  const hasNativeClipAudio = !edit.audio && edit.clips.some((c) => !c.muted && c.volume > 0);
  const hasTransitions = clipPlans.some((p) => p.transInDurF > 0);

  const lines: string[] = [
    '<?xml version="1.0" encoding="utf-8"?>',
    `<mlt LC_NUMERIC="C" version="7.22.0" title="${escapeXml(edit.name)}" producer="main_tractor">`,
    `  <profile description="Bayaan ${edit.width}x${edit.height} ${edit.fps}fps" width="${edit.width}" height="${edit.height}" progressive="1" sample_aspect_num="1" sample_aspect_den="1" display_aspect_num="${darNum}" display_aspect_den="${darDen}" frame_rate_num="${fpsNum}" frame_rate_den="${fpsDen}" colorspace="709"/>`,
    `  <producer id="black_bg" in="0" out="${totalFrames - 1}">`,
    '    <property name="mlt_service">color</property>',
    '    <property name="resource">black</property>',
    `    <property name="length">${totalFrames}</property>`,
    '  </producer>',
  ];

  // Declare base clip producers (omit in/out here so <entry in/out> never double-seeks in MLT 7).
  for (const plan of clipPlans) {
    const speed = plan.clip.speed ?? 1;
    const isTimewarp = Math.abs(speed - 1) > 1e-4;
    const resPath = mediaPath(plan.clip.absSrc, plan.clip.src);
    lines.push(`  <producer id="clip_${plan.idx}">`);
    lines.push(`    <property name="resource">${isTimewarp ? `${speed}:${resPath}` : resPath}</property>`);
    lines.push(`    <property name="mlt_service">${isTimewarp ? 'timewarp' : 'avformat'}</property>`);
    if (edit.audio || plan.clip.muted || plan.clip.volume === 0) {
      lines.push('    <property name="audio_index">-1</property>');
    } else if (Math.abs(plan.clip.volume - 1) > 0.001) {
      lines.push('    <filter mlt_service="volume">');
      lines.push(`      <property name="gain">${plan.clip.volume}</property>`);
      lines.push('    </filter>');
    }
    lines.push('  </producer>');
  }

  // Declare overlay producers (and per-overlay luma matte producers when configured).
  for (const lane of overlayLanePlans) {
    for (const plan of lane) {
      const ovSpeed = plan.overlay.kind === 'video' ? (plan.overlay.speed ?? 1) : 1;
      const isTimewarp = Math.abs(ovSpeed - 1) > 1e-4;
      const resPath = mediaPath(plan.overlay.absSrc, plan.overlay.src);
      lines.push(`  <producer id="${plan.pid}">`);
      lines.push(`    <property name="resource">${isTimewarp ? `${ovSpeed}:${resPath}` : resPath}</property>`);
      lines.push(
        `    <property name="mlt_service">${plan.overlay.kind === 'image' ? 'qimage' : isTimewarp ? 'timewarp' : 'avformat'}</property>`,
      );
      lines.push('    <property name="audio_index">-1</property>');
      if (plan.overlay.kind === 'image') {
        lines.push(`    <property name="length">${plan.durF}</property>`);
      }
      lines.push('  </producer>');

      if (plan.overlay.matte && plan.mattePlan) {
        const matte = plan.overlay.matte;
        const matteResPath = mediaPath(matte.absSrc, matte.src);
        lines.push(`  <producer id="${plan.mattePlan.mattePid}">`);
        lines.push(`    <property name="resource">${matteResPath}</property>`);
        lines.push(`    <property name="mlt_service">${matte.kind === 'image' ? 'qimage' : 'avformat'}</property>`);
        lines.push('    <property name="audio_index">-1</property>');
        if (matte.kind === 'image') {
          lines.push(`    <property name="length">${plan.durF}</property>`);
        }
        if (matte.invert) {
          lines.push('    <filter mlt_service="invert"/>');
        }
        lines.push('  </producer>');
      }
    }
  }

  // Optional master audio producer.
  if (edit.audio) {
    lines.push('  <producer id="master_audio">');
    lines.push(`    <property name="resource">${mediaPath(edit.audio.absSrc, edit.audio.src)}</property>`);
    lines.push('    <property name="mlt_service">avformat</property>');
    lines.push('    <property name="video_index">-1</property>');
    if (Math.abs(edit.audio.volume - 1) > 0.001) {
      lines.push('    <filter mlt_service="volume">');
      lines.push(`      <property name="gain">${edit.audio.volume}</property>`);
      lines.push('    </filter>');
    }
    lines.push('  </producer>');
  }

  // Background playlist.
  lines.push('  <playlist id="playlist_bg">');
  lines.push(`    <entry producer="black_bg" in="0" out="${totalFrames - 1}"/>`);
  lines.push('  </playlist>');

  // Base video track: single playlist (no transitions) or dedicated A/B `v1_tractor` (with transitions).
  let v1ProducerId: string;
  if (!hasTransitions) {
    v1ProducerId = 'playlist_v1';
    lines.push('  <playlist id="playlist_v1">');
    for (const plan of clipPlans) {
      lines.push(`    <entry producer="clip_${plan.idx}" in="${plan.inF}" out="${plan.outF}"/>`);
    }
    lines.push('  </playlist>');
  } else {
    v1ProducerId = 'v1_tractor';
    const v1aEntries: string[] = [];
    const v1bEntries: string[] = [];
    const v1Transitions: string[] = [];
    let cursorA = 0;
    let cursorB = 0;

    for (let i = 0; i < clipPlans.length; i++) {
      const plan = clipPlans[i]!;
      const next = clipPlans[i + 1];
      const onB = i % 2 === 1;
      if (onB) {
        if (plan.startF > cursorB) v1bEntries.push(`    <blank length="${plan.startF - cursorB}"/>`);
        v1bEntries.push(`    <entry producer="clip_${plan.idx}" in="${plan.inF}" out="${plan.outF}"/>`);
        cursorB = plan.endF + 1;

        // Composite track 1 (B) over track 0 (A) ONLY outside transition windows so luma dissolves are never overwritten.
        const bodyStart = plan.startF + plan.transInDurF;
        const bodyEnd = next && next.transInDurF > 0 ? next.startF - 1 : plan.endF;
        if (bodyEnd >= bodyStart) {
          v1Transitions.push(
            `    <transition in="${bodyStart}" out="${bodyEnd}">\n` +
              '      <property name="a_track">0</property>\n' +
              '      <property name="b_track">1</property>\n' +
              '      <property name="mlt_service">qtblend</property>\n' +
              '      <property name="compositing">0</property>\n' +
              '    </transition>',
          );
        }
      } else {
        if (plan.startF > cursorA) v1aEntries.push(`    <blank length="${plan.startF - cursorA}"/>`);
        v1aEntries.push(`    <entry producer="clip_${plan.idx}" in="${plan.inF}" out="${plan.outF}"/>`);
        cursorA = plan.endF + 1;
      }

      if (plan.transInDurF > 0) {
        const tOut = plan.startF + plan.transInDurF - 1;
        // MLT requires a_track < b_track; set reverse=1 when dissolving from B (track 1) back to A (track 0).
        v1Transitions.push(
          `    <transition in="${plan.startF}" out="${tOut}">\n` +
            '      <property name="a_track">0</property>\n' +
            '      <property name="b_track">1</property>\n' +
            '      <property name="mlt_service">luma</property>\n' +
            '      <property name="softness">0.1</property>\n' +
            (onB ? '' : '      <property name="reverse">1</property>\n') +
            '    </transition>',
        );
      }
    }

    lines.push('  <playlist id="playlist_v1a">');
    lines.push(...v1aEntries);
    lines.push('  </playlist>');
    lines.push('  <playlist id="playlist_v1b">');
    lines.push(...v1bEntries);
    lines.push('  </playlist>');
    lines.push(`  <tractor id="v1_tractor" in="0" out="${totalFrames - 1}">`);
    lines.push('    <track producer="playlist_v1a"/>');
    lines.push('    <track producer="playlist_v1b"/>');
    lines.push(...v1Transitions);
    if (hasNativeClipAudio) {
      lines.push(`    <transition in="0" out="${totalFrames - 1}">`);
      lines.push('      <property name="a_track">0</property>');
      lines.push('      <property name="b_track">1</property>');
      lines.push('      <property name="mlt_service">mix</property>');
      lines.push('      <property name="always_active">1</property>');
      lines.push('    </transition>');
    }
    lines.push('  </tractor>');
  }

  // Per-overlay luma matte sub-tractors: copy matte luma (b_track=1) into overlay alpha (a_track=0).
  for (const lane of overlayLanePlans) {
    for (const plan of lane) {
      const mp = plan.mattePlan;
      if (!mp) continue;
      lines.push(`  <playlist id="${mp.fgPlaylistId}">`);
      lines.push(`    <entry producer="${plan.pid}" in="${plan.inF}" out="${plan.outF}"/>`);
      lines.push('  </playlist>');
      lines.push(`  <playlist id="${mp.mattePlaylistId}">`);
      lines.push(`    <entry producer="${mp.mattePid}" in="${mp.inF}" out="${mp.outF}"/>`);
      lines.push('  </playlist>');
      lines.push(`  <tractor id="${mp.tractorId}" in="0" out="${plan.durF - 1}">`);
      lines.push(`    <track producer="${mp.fgPlaylistId}"/>`);
      lines.push(`    <track producer="${mp.mattePlaylistId}"/>`);
      lines.push(`    <transition in="0" out="${plan.durF - 1}">`);
      lines.push('      <property name="a_track">0</property>');
      lines.push('      <property name="b_track">1</property>');
      lines.push('      <property name="mlt_service">matte</property>');
      lines.push('    </transition>');
      lines.push('  </tractor>');
    }
  }

  // Overlay playlists.
  overlayLanePlans.forEach((lane, laneIdx) => {
    lines.push(`  <playlist id="playlist_overlay_${laneIdx}">`);
    let laneCursor = 0;
    for (const plan of lane) {
      if (plan.startF > laneCursor) {
        lines.push(`    <blank length="${plan.startF - laneCursor}"/>`);
      }
      if (plan.mattePlan) {
        lines.push(`    <entry producer="${plan.mattePlan.tractorId}" in="0" out="${plan.durF - 1}"/>`);
      } else {
        lines.push(`    <entry producer="${plan.pid}" in="${plan.inF}" out="${plan.outF}"/>`);
      }
      laneCursor = plan.endF + 1;
    }
    lines.push('  </playlist>');
  });

  // Master audio playlist (if present).
  if (edit.audio) {
    const inF = toFrames(edit.audio.inS, edit.fps);
    lines.push('  <playlist id="playlist_audio">');
    lines.push(`    <entry producer="master_audio" in="${inF}" out="${inF + totalFrames - 1}"/>`);
    lines.push('  </playlist>');
  }

  // Main tractor combining background (track 0), V1 (track 1), overlay lanes (tracks 2..), and optional master audio.
  lines.push(`  <tractor id="main_tractor" in="0" out="${totalFrames - 1}">`);
  lines.push('    <track producer="playlist_bg"/>');
  lines.push(`    <track producer="${v1ProducerId}"/>`);

  let trackIndex = 2;
  const overlayTrackIndices: Array<{ track: number; lane: OverlayFramePlan[] }> = [];
  overlayLanePlans.forEach((lane, laneIdx) => {
    lines.push(`    <track producer="playlist_overlay_${laneIdx}"/>`);
    overlayTrackIndices.push({ track: trackIndex++, lane });
  });

  let audioTrackIndex: number | null = null;
  if (edit.audio) {
    lines.push('    <track producer="playlist_audio" hide="video"/>');
    audioTrackIndex = trackIndex++;
  }

  // Composite V1 onto background (track 0).
  lines.push(`    <transition in="0" out="${totalFrames - 1}">`);
  lines.push('      <property name="a_track">0</property>');
  lines.push('      <property name="b_track">1</property>');
  lines.push('      <property name="mlt_service">qtblend</property>');
  lines.push('      <property name="compositing">0</property>');
  lines.push('    </transition>');

  // Mix native clip audio from V1 onto track 0 when no master audio override is configured.
  if (hasNativeClipAudio) {
    lines.push(`    <transition in="0" out="${totalFrames - 1}">`);
    lines.push('      <property name="a_track">0</property>');
    lines.push('      <property name="b_track">1</property>');
    lines.push('      <property name="mlt_service">mix</property>');
    lines.push('      <property name="always_active">1</property>');
    lines.push('    </transition>');
  }

  // Alpha-blend each overlay onto track 0 with explicit placement & opacity.
  for (const { track, lane } of overlayTrackIndices) {
    for (const plan of lane) {
      const ov = plan.overlay;
      const w = ov.width ?? edit.width;
      const h = ov.height ?? edit.height;
      const opacity = Number(ov.opacity.toFixed(4));
      const rect = `${ov.x} ${ov.y} ${w} ${h} ${opacity}`;
      lines.push(`    <transition in="${plan.startF}" out="${plan.endF}">`);
      lines.push('      <property name="a_track">0</property>');
      lines.push(`      <property name="b_track">${track}</property>`);
      if (plan.mattePlan) {
        // MLT's `matte` transition outputs yuv422 + alpha; `composite` consumes yuv422 + alpha natively
        // (whereas `qtblend` requests rgba for non-identity rect/opacity/qimage, misinterpreting yuv422 bytes).
        lines.push('      <property name="mlt_service">composite</property>');
        lines.push('      <property name="progressive">1</property>');
        lines.push(`      <property name="geometry">${rect}</property>`);
        lines.push('      <property name="fill">1</property>');
        if (ov.fit === 'cover') {
          lines.push('      <property name="crop_to_fill">1</property>');
          lines.push('      <property name="distort">0</property>');
          lines.push('      <property name="halign">centre</property>');
          lines.push('      <property name="valign">middle</property>');
        } else if (ov.fit === 'contain') {
          lines.push('      <property name="distort">0</property>');
          lines.push('      <property name="halign">centre</property>');
          lines.push('      <property name="valign">middle</property>');
        } else {
          const explicitBoth = ov.width !== undefined && ov.height !== undefined;
          lines.push(`      <property name="distort">${explicitBoth ? 1 : 0}</property>`);
        }
      } else {
        lines.push('      <property name="mlt_service">qtblend</property>');
        lines.push(`      <property name="rect">${rect}</property>`);
        lines.push('      <property name="compositing">0</property>');
      }
      lines.push('    </transition>');
    }
  }

  if (audioTrackIndex !== null) {
    lines.push(`    <transition in="0" out="${totalFrames - 1}">`);
    lines.push('      <property name="a_track">0</property>');
    lines.push(`      <property name="b_track">${audioTrackIndex}</property>`);
    lines.push('      <property name="mlt_service">mix</property>');
    lines.push('      <property name="always_active">1</property>');
    lines.push('    </transition>');
  }

  lines.push('  </tractor>');
  lines.push('</mlt>');
  lines.push('');
  return lines.join('\n');
}
