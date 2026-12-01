import {interpolate, useCurrentFrame} from "remotion";
import {Stage} from "../components/Stage";
import {toFrames} from "../timeline";
import {colors, fadeIn, prog, theme} from "../theme";
import type {SceneProps} from "./types";

// Reference 30.133–34.667s · "quadrant-slide": four colour quadrants slide in from the nearest edge
// within 0.5 s (expo out), labels fade up, then at ~2.1 s every label is pushed out vertically and
// replaced by a slowly rotating geometric motif.
const W = 960;
const H = 540;
const quadrants = [
  {label: "Riemann Hypothesis", bg: colors.black, fg: colors.white, x: 0, y: 0, from: [0, -H], delay: 0.06},
  {label: "Bad Board Games", bg: colors.sand, fg: colors.black, x: W, y: 0, from: [W, 0], delay: 0.1},
  {label: "7 AM Suffering", bg: colors.poppy, fg: colors.white, x: 0, y: H, from: [-W, 0], delay: 0},
  {label: "Unsolicited Opinions", bg: colors.skyBlue, fg: colors.black, x: W, y: H, from: [0, H], delay: 0.08},
] as const;

export const Scene14 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  const label = prog(frame, 0.32, 0.72);
  const swap = prog(frame, 2.1, 2.65, theme.inOut);
  const spin = interpolate(frame, [toFrames(2.1), scene.durationInFrames], [0, 180], {extrapolateLeft: "clamp"});

  return (
    <Stage scene={scene} center={false}>
      {quadrants.map((q, i) => {
        const slide = prog(frame, q.delay, q.delay + 0.42, theme.expoOut);
        const dir = q.y === 0 ? -1 : 1;
        return (
          <div key={q.label} style={{
            position: "absolute", left: q.x, top: q.y, width: W, height: H, background: q.bg, overflow: "hidden",
            transform: `translate(${interpolate(slide, [0, 1], [q.from[0], 0])}px, ${interpolate(slide, [0, 1], [q.from[1], 0])}px)`,
          }}>
            <div style={{
              position: "absolute", inset: 0, display: "flex", justifyContent: "center", alignItems: "center",
              fontSize: 48, fontWeight: 500, letterSpacing: "-0.02em", color: q.fg,
              opacity: fadeIn(label) * (1 - swap), transform: `translateY(${dir * swap * 140}px)`,
            }}>
              {q.label}
            </div>
            <div style={{
              position: "absolute", inset: 0, display: "flex", justifyContent: "center", alignItems: "center", gap: 40,
              opacity: swap, transform: `translateY(${-dir * (1 - swap) * H}px)`,
            }}>
              {[0, 1, 2].map((j) => (
                <div key={j} style={{
                  width: 96, height: 96, borderRadius: "50%", transform: `rotate(${(i + j) % 2 ? spin : -spin}deg)`,
                  border: `2px solid ${q.fg}`, background: j === 1 ? colors.poppy : "transparent",
                  borderTopColor: colors.white,
                }} />
              ))}
            </div>
          </div>
        );
      })}
    </Stage>
  );
};
