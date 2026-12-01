import {interpolate, useCurrentFrame} from "remotion";
import {Stage} from "../components/Stage";
import {WordRise} from "../components/WordRise";
import {mark} from "../timeline";
import {colors, fadeIn, prog, theme} from "../theme";
import type {SceneProps} from "./types";

// Reference 36.933–43.767s · three stacked lines rise in and lift away (~38.0–38.8 s); after a calm beat
// the full stop returns as a small sand dot that grows inside rotating outline rings (zoom 37.8–40.2),
// then "circle-expand"s to fill the frame (40.7–41.5 s, zoom 40.8–41.9) with "Verified" inside; from the
// `verified` mark (41.5 s) the sand frame completes the line.
const LINES = ["trick you", "into leaving", "your PG."];

export const Scene16 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  const verifiedAt = mark(scene, "verified");

  if (frame >= verifiedAt) {
    const local = frame - verifiedAt;
    const second = prog(local, 0.2, 0.85);
    return (
      <Stage scene={scene} background={colors.sand}>
        <div style={{display: "flex", gap: 14, fontSize: 48, fontWeight: 500, letterSpacing: "-0.02em", color: colors.black}}>
          <span>Verified</span>
          <span style={{opacity: fadeIn(second), transform: `translateX(${interpolate(second, [0, 1], [-12, 0])}px)`}}>
            coordinates.
          </span>
        </div>
      </Stage>
    );
  }

  const out = prog(frame, 1.05, 1.85, theme.inOut);
  const grow = prog(frame, 2.25, 3.3);
  const expand = prog(frame, 3.75, 4.6, theme.inOut);
  const inside = prog(frame, 4.2, 4.5);
  const size = interpolate(expand, [0, 1], [interpolate(grow, [0, 1], [12, 240]), 2300]);
  const spin = (frame / scene.durationInFrames) * 360;

  return (
    <Stage scene={scene}>
      <div style={{opacity: 1 - out, transform: `translateY(${-out * 80}px)`}}>
        {LINES.map((line, i) => (
          <WordRise key={line} words={[line]} start={0.05 + i * 0.3} duration={0.42} size={84} />
        ))}
      </div>
      <svg width={1920} height={1080} style={{position: "absolute", inset: 0, opacity: grow * (1 - expand)}}>
        {Array.from({length: 12}, (_, i) => {
          const a = ((i * 30 + spin) * Math.PI) / 180;
          return <circle key={i} cx={960 + Math.cos(a) * 60} cy={540 + Math.sin(a) * 60} r={150} fill="none" stroke="rgba(255,255,255,0.35)" />;
        })}
      </svg>
      <div style={{
        position: "absolute", left: "50%", top: "50%", width: size, height: size, borderRadius: "50%",
        background: colors.sand, display: "flex", justifyContent: "center", alignItems: "center",
        opacity: grow > 0 ? 1 : 0, transform: "translate(-50%, -50%)",
      }}>
        <span style={{fontSize: 48, fontWeight: 500, letterSpacing: "-0.02em", color: colors.black, opacity: inside}}>Verified</span>
      </div>
    </Stage>
  );
};
