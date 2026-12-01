import {interpolate, useCurrentFrame} from "remotion";
import {Stage} from "../components/Stage";
import {colors, fadeIn, prog, theme} from "../theme";
import type {SceneProps} from "./types";

// Reference 2.8–5.067s · claim: two-part line, the second half wipes in as the first slides left;
// faint grid lines fade in before the cut ("grid-hint").
export const Scene02 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  const first = prog(frame, 0.05, 0.5);
  const second = prog(frame, 0.85, 1.5, theme.inOut);
  const grid = prog(frame, 1.65, 2.26) * 0.25;
  const clip = interpolate(second, [0.1, 1], [100, 0], {extrapolateLeft: "clamp", extrapolateRight: "clamp"});
  const line = {position: "absolute", background: colors.white, opacity: grid} as const;
  const text = {fontSize: 66, fontWeight: 500, letterSpacing: "-0.025em", color: colors.white} as const;

  return (
    <Stage scene={scene}>
      <div style={{...line, left: 0, right: 0, top: 340, height: 1}} />
      <div style={{...line, left: 0, right: 0, bottom: 340, height: 1}} />
      <div style={{...line, top: 0, bottom: 0, left: 640, width: 1}} />
      <div style={{
        display: "flex", alignItems: "baseline", gap: 18,
        transform: `scale(${interpolate(first, [0, 1], [0.92, 1])}) translateX(${interpolate(second, [0, 1], [115, 0])}px)`,
      }}>
        <span style={{...text, opacity: fadeIn(first)}}>We refactored</span>
        <span style={{...text, display: "inline-block", opacity: fadeIn(second), clipPath: `inset(0 ${clip}% 0 0)`}}>
          our face.
        </span>
      </div>
    </Stage>
  );
};
