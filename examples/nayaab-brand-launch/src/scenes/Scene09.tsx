import {interpolate, useCurrentFrame} from "remotion";
import {Stage} from "../components/Stage";
import {colors, prog, theme} from "../theme";
import type {SceneProps} from "./types";

// Reference 19.9–21.033s · "odometer": poppy panel slides in left, neighbourhood names roll up on the
// right; the active row turns black.
const HOODS = ["HSR", "Koramangala", "Indiranagar", "Church St"];
const ROW = 250;

export const Scene09 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  const panel = prog(frame, 0, 0.35);
  const active = interpolate(prog(frame, 0.05, 1.0, theme.inOut), [0, 1], [-0.4, 3]);
  const activeIndex = Math.max(0, Math.min(3, Math.round(active)));

  return (
    <Stage scene={scene} center={false}>
      <div style={{
        position: "absolute", left: 0, top: 0, bottom: 0, width: 725, padding: "54px 56px", boxSizing: "border-box",
        background: colors.poppy, color: colors.white, fontSize: 64, fontWeight: 500, letterSpacing: "-0.025em",
        transform: `translateX(${interpolate(panel, [0, 1], [-48, 0])}px)`,
      }}>
        Deploying across
      </div>
      <div style={{position: "absolute", left: 789, right: 0, top: "50%", height: ROW, marginTop: -ROW / 2}}>
        {HOODS.map((name, i) => {
          const delta = i - active;
          return (
            <div key={name} style={{
              position: "absolute", left: 0, height: ROW, display: "flex", alignItems: "center", whiteSpace: "nowrap",
              transformOrigin: "left center", fontSize: name.length > 9 ? 132 : 178, fontWeight: 500, letterSpacing: "-0.04em",
              transform: `translateY(${delta * ROW}px) scale(${interpolate(Math.abs(delta), [0, 1, 2], [1, 0.94, 0.9], {extrapolateRight: "clamp"})})`,
              color: i === activeIndex ? colors.black : "rgba(255,255,255,0.68)",
            }}>
              {name}
            </div>
          );
        })}
      </div>
    </Stage>
  );
};
