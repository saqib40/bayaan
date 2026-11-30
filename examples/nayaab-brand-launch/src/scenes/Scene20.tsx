import {interpolate, useCurrentFrame} from "remotion";
import {Lockup} from "../components/Lockup";
import {Stage} from "../components/Stage";
import {mark, toSeconds} from "../timeline";
import {colors, fadeIn, prog} from "../theme";
import type {SceneProps} from "./types";

// Reference 55.167–60.067s · end card. "outward-reveal": the poppy full stop lands first, then the words
// before it, right to left. From mark `lockup` (57.133 s) the minimal lockup + tagline holds to the end.
export const Scene20 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  const lockupAt = mark(scene, "lockup");

  if (frame >= lockupAt) {
    const local = frame - lockupAt;
    const tagline = prog(local, 1.25, 1.85);
    return (
      <Stage scene={scene}>
        <div style={{display: "flex", flexDirection: "column", alignItems: "center", gap: 14}}>
          <Lockup start={toSeconds(lockupAt) + 0.05} size={54} />
          <div style={{
            fontSize: 18, color: colors.mutedDark, opacity: fadeIn(tagline),
            transform: `translateY(${interpolate(tagline, [0, 1], [8, 0])}px)`,
          }}>
            Proof that other humans still exist.
          </div>
        </div>
      </Stage>
    );
  }

  const dot = prog(frame, 0.05, 0.35);
  const back = prog(frame, 0.25, 0.58);
  const were = prog(frame, 0.45, 0.85);
  const word = (p: number) => ({display: "inline-block", opacity: fadeIn(p), transform: `translateX(${interpolate(p, [0, 1], [24, 0])}px)`});

  return (
    <Stage scene={scene}>
      <div style={{fontSize: 72, fontWeight: 600, letterSpacing: "-0.03em", color: colors.black, display: "flex", gap: 18}}>
        <span style={word(were)}>we&apos;re</span>
        <span>
          <span style={word(back)}>back</span>
          <span style={{color: colors.poppy, opacity: dot}}>.</span>
        </span>
      </div>
    </Stage>
  );
};
