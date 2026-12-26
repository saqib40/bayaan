import { z } from 'zod';
import type { DoctorReport } from '../commands/doctor.js';
import { BayaanError } from '../errors.js';

export const ROUTING_INTENTS = [
  'motion-graphics',
  'footage-edit',
  'text-behind-subject',
  'hero-3d',
  'filmic-finish',
  'nle-handoff',
] as const;

export type RoutingIntent = (typeof ROUTING_INTENTS)[number];

export const routingTierSchema = z.enum(['tier0', 'tier1', 'tier2', 'tier3']);
export type RoutingTier = z.infer<typeof routingTierSchema>;

export const routeRecommendationSchema = z.object({
  intent: z.enum(ROUTING_INTENTS),
  tier: routingTierSchema,
  engine: z.string(),
  fallbackUsed: z.boolean(),
  primarySkill: z.string(),
  supportingSkills: z.array(z.string()),
  commands: z.array(z.string()),
  notes: z.array(z.string()),
  upgradeHint: z.string().nullable(),
});

export type RouteRecommendation = z.infer<typeof routeRecommendationSchema>;

export const availableTiersSchema = z.object({
  tier0: z.object({
    ready: z.boolean(),
    remotion: z.boolean(),
    gradeReady: z.boolean(),
    sttReady: z.boolean(),
  }),
  tier1: z.object({
    ffmpegComposite: z.boolean(),
    melt: z.boolean(),
    kdenlive: z.boolean(),
  }),
  tier2: z.object({
    bestBackend: z.enum(['custom', 'rvm', 'chroma', 'luma', 'none']),
    customReady: z.boolean(),
    rvmReady: z.boolean(),
    chromaLumaReady: z.boolean(),
  }),
  tier3: z.object({
    blender: z.boolean(),
    blenderVersion: z.string().nullable(),
    recommendedVersion: z.boolean(),
  }),
});

export type AvailableTiers = z.infer<typeof availableTiersSchema>;

export const routeResultSchema = z.object({
  ok: z.literal(true),
  intent: z.union([z.literal('all'), z.enum(ROUTING_INTENTS)]),
  availableTiers: availableTiersSchema,
  recommendations: z.array(routeRecommendationSchema),
});

export type RouteResult = z.infer<typeof routeResultSchema>;

export interface CapabilitySnapshot {
  nodeOk?: boolean;
  requiredFiltersOk?: boolean;
  ffmpegOk: boolean;
  ffprobeOk: boolean;
  remotionFound: boolean;
  optionalFilters: Record<string, boolean>;
  sttReady: boolean;
  meltFound: boolean;
  kdenliveFound: boolean;
  blenderFound: boolean;
  blenderVersion: string | null;
  matteCustomReady: boolean;
  matteRvmReady: boolean;
}

/** Extracts a normalized capability snapshot from a {@link DoctorReport}. */
export function snapshotFromDoctor(report: DoctorReport): CapabilitySnapshot {
  const sttReady = Boolean(
    report.stt &&
      (report.stt.whisperCli.found ||
        report.stt.customCmdSet ||
        Object.values(report.stt.keys).some(Boolean)),
  );
  const matteCustomReady = Boolean(report.matting?.customCmdSet && !report.matting.customCmdError);
  const matteRvmReady = Boolean(report.matting?.rvmModelFound && report.matting.onnxRuntimeReady);
  const requiredValues = Object.values(report.filters.required);
  const requiredFiltersOk = requiredValues.length > 0 && requiredValues.every(Boolean);
  return {
    nodeOk: report.node.ok,
    requiredFiltersOk,
    ffmpegOk: report.ffmpeg.ok,
    ffprobeOk: report.ffprobe.ok,
    remotionFound: report.remotion.found,
    optionalFilters: { ...report.filters.optional },
    sttReady,
    meltFound: Boolean(report.engines?.melt.found),
    kdenliveFound: Boolean(report.engines?.kdenlive.found),
    blenderFound: Boolean(report.engines?.blender?.found),
    blenderVersion: report.engines?.blender?.version ?? null,
    matteCustomReady,
    matteRvmReady,
  };
}

function isRecommendedBlenderVersion(version: string | null): boolean {
  if (!version) return false;
  const match = version.match(/(\d+)\.(\d+)/);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > 4 || (major === 4 && minor >= 2);
}

export function parseRoutingIntent(raw: string | undefined): RoutingIntent | 'all' {
  if (raw === undefined || raw.trim() === '' || raw.trim().toLowerCase() === 'all') return 'all';
  const normalized = raw.trim().toLowerCase();
  if ((ROUTING_INTENTS as readonly string[]).includes(normalized)) {
    return normalized as RoutingIntent;
  }
  throw new BayaanError(
    `Unknown routing intent "${raw}". Expected one of: all, ${ROUTING_INTENTS.join(', ')}.`,
  );
}

function summarizeTiers(cap: CapabilitySnapshot): AvailableTiers {
  const tier0Ready = Boolean(
    cap.ffmpegOk && cap.ffprobeOk && (cap.nodeOk ?? true) && (cap.requiredFiltersOk ?? true),
  );
  const gradeReady = Boolean(
    cap.ffmpegOk &&
      (cap.optionalFilters.lut3d || cap.optionalFilters.eq || cap.optionalFilters.vignette),
  );
  const chromaReady = Boolean(cap.ffmpegOk && cap.optionalFilters.colorkey && cap.optionalFilters.alphaextract);
  const lumaReady = Boolean(cap.ffmpegOk && cap.optionalFilters.lumakey && cap.optionalFilters.alphaextract);
  const chromaLumaReady = Boolean(
    (chromaReady || lumaReady) && cap.optionalFilters.alphamerge && cap.optionalFilters.scale2ref,
  );
  const bestBackend: AvailableTiers['tier2']['bestBackend'] = cap.matteCustomReady
    ? 'custom'
    : cap.matteRvmReady
      ? 'rvm'
      : chromaReady
        ? 'chroma'
        : lumaReady
          ? 'luma'
          : 'none';

  const recommendedVersion = Boolean(cap.blenderFound && isRecommendedBlenderVersion(cap.blenderVersion));

  return {
    tier0: {
      ready: tier0Ready,
      remotion: cap.remotionFound,
      gradeReady,
      sttReady: cap.sttReady,
    },
    tier1: {
      ffmpegComposite: cap.ffmpegOk && cap.ffprobeOk,
      melt: cap.meltFound,
      kdenlive: cap.kdenliveFound,
    },
    tier2: {
      bestBackend,
      customReady: cap.matteCustomReady,
      rvmReady: cap.matteRvmReady,
      chromaLumaReady,
    },
    tier3: {
      blender: cap.blenderFound,
      blenderVersion: cap.blenderVersion,
      recommendedVersion,
    },
  };
}

function routeForIntent(intent: RoutingIntent, cap: CapabilitySnapshot, tiers: AvailableTiers): RouteRecommendation {
  switch (intent) {
    case 'motion-graphics': {
      const notes = [
        'Use Remotion + src/timeline.ts as the single source of timing truth for kinetic typography, UI demos, and brand motion graphics.',
      ];
      if (!cap.remotionFound) {
        notes.push('Remotion is not installed in the current directory yet; run `bayaan new <dir> --blank` (or `--from-ref`) and `npm install`.');
      }
      return {
        intent,
        tier: 'tier0',
        engine: 'remotion+ffmpeg',
        fallbackUsed: false,
        primarySkill: 'bayaan-workflow',
        supportingSkills: ['bayaan-story-edit', 'bayaan-repair-loop'],
        commands: [
          'bayaan new video --blank --width 1920 --height 1080 --duration 15 --fps 30',
          'bayaan audit --json',
          'bayaan inspect out/video.mp4 --fps 1 --json',
        ],
        notes,
        upgradeHint: null,
      };
    }

    case 'footage-edit': {
      const useMelt = cap.meltFound;
      const engine = useMelt ? 'melt' : 'ffmpeg';
      const notes = [
        'Keep 4K camera clips native in `.bayaan/edit.json` and render only transparent HUD/titles via `bayaan render-overlay`.',
        useMelt
          ? 'MLT (`melt`) is installed and ready for native multi-track NLE compositing (`--engine melt`).'
          : 'Using FFmpeg compositor (`--engine ffmpeg`); smooth transitions use `xfade` when available.',
      ];
      if (!cap.optionalFilters.xfade && !useMelt) {
        notes.push('FFmpeg `xfade` filter was not detected; cuts work cleanly while crossfades fall back to hard cuts.');
      }
      return {
        intent,
        tier: 'tier1',
        engine,
        fallbackUsed: !useMelt,
        primarySkill: 'bayaan-story-edit',
        supportingSkills: ['bayaan-workflow'],
        commands: [
          'bayaan render-overlay --out out/hud.mov --codec prores --json',
          `bayaan composite --out out/video.mp4 --engine ${engine} --json`,
          'bayaan inspect out/video.mp4 --fps 1 --json',
        ],
        notes,
        upgradeHint: useMelt
          ? null
          : 'Install open-source MLT (`melt`) or Kdenlive to unlock `--engine melt` and native GUI `.kdenlive` finishing.',
      };
    }

    case 'text-behind-subject': {
      const backend = tiers.tier2.bestBackend;
      const isNeuralOrCustom = backend === 'custom' || backend === 'rvm';
      const cutoutCmd =
        backend === 'chroma'
          ? 'bayaan cutout media/speaker.mp4 --backend chroma --key-color green --out out/speaker-matte.mp4 --json'
          : backend === 'none'
            ? 'bayaan doctor --json'
            : `bayaan cutout media/speaker.mp4 --backend ${backend} --out out/speaker-matte.mp4 --json`;
      const commands =
        backend === 'none'
          ? [cutoutCmd]
          : [cutoutCmd, 'bayaan composite --out out/video.mp4 --engine ffmpeg --json'];
      const notes = [
        'Layer `[base clip] -> [title/HUD overlay] -> [speaker clip with matte: { src: "out/speaker-matte.mp4" }]` in `.bayaan/edit.json`.',
        'For `--engine melt` or DaVinci Resolve / Kdenlive exports, also pass `--fg-out out/speaker-fg.mov` to `bayaan cutout` and reference that alpha `.mov` directly.',
      ];
      if (backend === 'none') {
        notes.push(
          'No matting backend is ready: FFmpeg keying filters (`colorkey`/`lumakey` + `alphaextract`) and neural/custom matting are unavailable.',
        );
      } else if (!isNeuralOrCustom) {
        notes.push(
          `No neural/custom matting pipeline configured; falling back to FFmpeg \`--backend ${backend}\` (best on solid/green/blue or high-contrast studio backgrounds).`,
        );
      }
      if (!tiers.tier2.chromaLumaReady && !isNeuralOrCustom && backend !== 'none') {
        notes.push('FFmpeg `alphamerge` or `scale2ref` was not detected; verify matte compositing filters via `bayaan doctor --json`.');
      }
      return {
        intent,
        tier: 'tier2',
        engine: backend === 'none' ? 'unavailable' : `cutout:${backend}`,
        fallbackUsed: !isNeuralOrCustom,
        primarySkill: 'bayaan-story-edit',
        supportingSkills: ['bayaan-workflow'],
        commands,
        notes,
        upgradeHint: isNeuralOrCustom
          ? null
          : 'Set `BAYAAN_RVM_MODEL=/path/to/rvm.onnx` (with Python `onnxruntime` + `numpy`) or `BAYAAN_MATTE_CMD` for background-agnostic neural subject matting.',
      };
    }

    case 'hero-3d': {
      if (cap.blenderFound) {
        const notes = [
          'Blender is installed; render beveled 3D titles (`title-3d`), studio device stages (`device-stage`), or custom `.blend` scenes with AgX tone mapping.',
          'Use `--transparent --out out/title3d.mov` (ProRes 4444) or `.webm` (VP9) to layer 3D hero shots over footage in `bayaan composite` or Remotion.',
        ];
        if (!tiers.tier3.recommendedVersion) {
          notes.push(`Detected Blender ${cap.blenderVersion ?? 'unknown'}; upgrade to Blender 4.2+/5.x for native AgX and modern compositor nodes.`);
        }
        return {
          intent,
          tier: 'tier3',
          engine: 'blender',
          fallbackUsed: false,
          primarySkill: 'bayaan-story-edit',
          supportingSkills: ['bayaan-workflow'],
          commands: [
            'bayaan vfx presets --json',
            'bayaan vfx render --preset title-3d --transparent --out out/title3d.mov --json',
            'bayaan composite --out out/video.mp4 --json',
          ],
          notes,
          upgradeHint: tiers.tier3.recommendedVersion
            ? null
            : 'Upgrade Blender to 4.2+ or 5.x for AgX view transform and Blender 5.0 compositor nodes.',
        };
      }
      return {
        intent,
        tier: 'tier0',
        engine: 'remotion+css3d',
        fallbackUsed: true,
        primarySkill: 'bayaan-story-edit',
        supportingSkills: ['bayaan-workflow'],
        commands: [
          'bayaan render-overlay --out out/title-overlay.mov --codec prores --json',
          'bayaan composite --out out/video.mp4 --json',
        ],
        notes: [
          'Blender is not installed; falling back to Tier 0 Remotion 2.5D/CSS3D typography or transparent overlay rendering.',
        ],
        upgradeHint:
          'Install open-source Blender 4.2+/5.x (https://www.blender.org) or set `BAYAAN_BLENDER` to unlock `bayaan vfx render` (`title-3d`, `device-stage`, `--blend`).',
      };
    }

    case 'filmic-finish': {
      if (cap.blenderFound) {
        return {
          intent,
          tier: 'tier3',
          engine: 'blender:filmic-grade',
          fallbackUsed: false,
          primarySkill: 'bayaan-story-edit',
          supportingSkills: ['bayaan-workflow'],
          commands: [
            'bayaan vfx render --preset filmic-grade --input out/master.mp4 --out out/filmic.mp4 --bloom 0.35 --look agx --json',
            'bayaan inspect out/filmic.mp4 --fps 1 --json',
          ],
          notes: [
            'Blender is available for 32-bit linear float AgX view transform, optical Fog Glow bloom, lens dispersion, and vignette.',
            'For fast 3D `.cube` LUT + luma grain passes without Blender overhead, `bayaan grade` remains available.',
          ],
          upgradeHint: tiers.tier3.recommendedVersion
            ? null
            : 'Upgrade Blender to 4.2+/5.x for native AgX view transform.',
        };
      }
      return {
        intent,
        tier: 'tier0',
        engine: 'ffmpeg:grade',
        fallbackUsed: true,
        primarySkill: 'bayaan-story-edit',
        supportingSkills: ['bayaan-workflow'],
        commands: [
          'bayaan grade out/master.mp4 --out out/graded.mp4 --grain 3 --vignette 0.25 --contrast 1.04 --json',
          'bayaan inspect out/graded.mp4 --fps 1 --json',
        ],
        notes: [
          'Blender is not installed; routing to Tier 0 `bayaan grade` (16-bit `gbrp16le` 3D `.cube` LUT, optical vignette, luma film grain, and BT.709 color tagging).',
        ],
        upgradeHint:
          'Install Blender 4.2+/5.x or set `BAYAAN_BLENDER` to unlock 32-bit linear float AgX bloom & chromatic dispersion via `bayaan vfx render --preset filmic-grade`.',
      };
    }

    case 'nle-handoff': {
      const notes = [
        'One-way export from `.bayaan/edit.json`: `.otio` opens in DaVinci Resolve, Kdenlive, Premiere Pro, and Final Cut Pro; `.kdenlive`/`.mlt` opens natively in Kdenlive and renders via `melt`.',
        'Use alpha-channel `.mov` overlays (`bayaan render-overlay` or `bayaan cutout --fg-out`) for portable transparency across external NLEs.',
      ];
      if (cap.kdenliveFound) {
        notes.push('Kdenlive is installed locally and ready to open exported `.kdenlive` / `.otio` timelines.');
      }
      return {
        intent,
        tier: 'tier1',
        engine: cap.kdenliveFound ? 'otio+kdenlive' : 'otio+mlt',
        fallbackUsed: false,
        primarySkill: 'bayaan-workflow',
        supportingSkills: ['bayaan-story-edit'],
        commands: [
          'bayaan export otio --out out/timeline.otio --json',
          'bayaan export mlt --out out/project.kdenlive --json',
        ],
        notes,
        upgradeHint: cap.kdenliveFound
          ? null
          : 'Install open-source Kdenlive (or DaVinci Resolve) to open exported `.kdenlive` and `.otio` projects directly.',
      };
    }
  }
}

/**
 * Computes a deterministic capability-based engine & skill routing plan for one intent or all intents.
 */
export function planCapabilityRoute(
  capabilities: CapabilitySnapshot,
  intent: RoutingIntent | 'all' = 'all',
): RouteResult {
  const availableTiers = summarizeTiers(capabilities);
  const selectedIntents: readonly RoutingIntent[] = intent === 'all' ? ROUTING_INTENTS : [intent];
  const recommendations = selectedIntents.map((item) => {
    const rec = routeForIntent(item, capabilities, availableTiers);
    if (!availableTiers.tier0.ready) {
      return {
        ...rec,
        notes: [
          'Core Tier 0 prerequisites (Node 20+, FFmpeg/FFprobe, and required filters) are incomplete; run `bayaan doctor --json` before rendering.',
          ...rec.notes,
        ],
      };
    }
    return rec;
  });
  return routeResultSchema.parse({
    ok: true,
    intent,
    availableTiers,
    recommendations,
  });
}
