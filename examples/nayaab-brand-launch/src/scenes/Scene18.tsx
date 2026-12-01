import {interpolate, useCurrentFrame} from "remotion";
import {Stage} from "../components/Stage";
import {mark} from "../timeline";
import {colors, fadeIn, prog, theme} from "../theme";
import type {SceneProps} from "./types";

// Reference 46.033–50.6s · "circle-curtain": four rows of large coloured circles slide in opposite
// directions, then exit sideways row by row just before 48.37 s (zoom 47.8–48.6), revealing sand.
// The reference has no cut here: the Kannada line (mark `kannada`, 48.367 s) appears on the same
// sand field. The second line replaces it at mark `coffee`.
const CURTAIN = [colors.poppy, colors.black, colors.skyBlue, colors.offWhite, colors.white];
const D = 270;

export const Scene18 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  const kannadaAt = mark(scene, "kannada");
  const coffeeAt = mark(scene, "coffee");
  const slide = prog(frame, 0, 1.5, theme.inOut);
  const lineFrame = frame >= coffeeAt ? frame - coffeeAt : frame - kannadaAt;
  const enter = prog(lineFrame, 0, 0.4);
  const text = {fontSize: 54, fontWeight: 500, letterSpacing: "-0.02em", color: colors.black, opacity: fadeIn(enter)} as const;

  return (
    <Stage scene={scene}>
      {frame < kannadaAt ? [0, 1, 2, 3].map((row) => {
        const dir = row % 2 === 0 ? -1 : 1;
        const exit = prog(frame, 1.95 + row * 0.05, 2.3 + row * 0.01, theme.inOut);
        return (
          <div key={row} style={{
            position: "absolute", top: row * D, left: 0, display: "flex", whiteSpace: "nowrap",
            transform: `translateX(${dir * slide * (1000 + row * 160) - (dir > 0 ? 1100 : 50) + dir * exit * 2600}px)`,
          }}>
            {Array.from({length: 14}, (_, col) => (
              <div key={col} style={{
                width: D, height: D, flexShrink: 0, borderRadius: "50%",
                background: CURTAIN[(row * 3 + col) % CURTAIN.length],
              }} />
            ))}
          </div>
        );
      }) : frame < coffeeAt ? (
        <div style={{...text, transform: `scale(${interpolate(enter, [0, 1], [0.96, 1])})`}}>
          Runs on <span style={{fontWeight: 600}}>ಕನ್ನಡ</span> gossip
        </div>
      ) : (
        <div style={{...text, transform: `translateY(${interpolate(enter, [0, 1], [10, 0])}px)`}}>
          and ₹400 filter coffee.
        </div>
      )}
    </Stage>
  );
};
