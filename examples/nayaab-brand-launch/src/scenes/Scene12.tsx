import {interpolate, useCurrentFrame} from "remotion";
import {Stage} from "../components/Stage";
import {colors, prog, theme} from "../theme";
import type {SceneProps} from "./types";

// Reference 27.267–30.1s · "ticker": a line types on while drifting left at constant speed, above a
// ribbon of circles and half-circles that breathes open and shut.
const TICKER = "pretending to understand your soul.   ";
const RIBBON = [colors.poppy, colors.black, colors.skyBlue, colors.white, colors.poppy, colors.black, colors.white, colors.skyBlue];

export const Scene12 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  const t = frame / scene.durationInFrames;
  const chars = Math.min(TICKER.length * 3, Math.floor(prog(frame, 0, 1.3, theme.ease) * TICKER.length * 2.4) + 14);

  return (
    <Stage scene={scene} center={false}>
      <div style={{
        position: "absolute", top: 310, whiteSpace: "nowrap", fontSize: 112, letterSpacing: "-0.03em", color: colors.white,
        transform: `translateX(${interpolate(t, [0, 1], [420, -1650])}px)`,
      }}>
        {TICKER.repeat(3).slice(0, chars)}
      </div>
      <div style={{position: "absolute", top: 520, display: "flex", gap: 10, transform: `translateX(${interpolate(t, [0, 1], [0, -600])}px)`}}>
        {[...RIBBON, ...RIBBON].map((color, i) => {
          const open = (Math.sin(t * Math.PI * 4 + i * 0.65) * 0.5 + 0.5) * 26;
          return (
            <div key={i} style={{display: "flex", gap: open}}>
              <div style={{width: 90, height: 180, borderRadius: "90px 0 0 90px", background: color}} />
              <div style={{width: 90, height: 180, borderRadius: "0 90px 90px 0", background: color}} />
            </div>
          );
        })}
      </div>
    </Stage>
  );
};
