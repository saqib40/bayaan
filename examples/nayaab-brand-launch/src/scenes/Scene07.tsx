import {interpolate, useCurrentFrame} from "remotion";
import {Stage} from "../components/Stage";
import {WordRise} from "../components/WordRise";
import {mark} from "../timeline";
import {colors, prog, theme} from "../theme";
import type {SceneProps} from "./types";

// Reference 14.2–18.733s · line → "shrink-to-dot", then a 4×4 dot grid scales up from that dot and the
// anti-diagonal turns poppy, one cell every 0.25 s. The grid phase starts at the `grid` mark (16.2 s).
const CELL = 114;

export const Scene07 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  const gridAt = mark(scene, "grid");

  if (frame < gridAt) {
    const shrink = prog(frame, 1.55, 1.98, theme.inOut);
    return (
      <Stage scene={scene}>
        <div style={{opacity: 1 - shrink, transform: `scale(${interpolate(shrink, [0, 1], [1, 0.06])})`}}>
          <WordRise words={["This", "is", "perception"]} start={0.05} stagger={0.25} color={colors.black} />
        </div>
      </Stage>
    );
  }

  const local = frame - gridAt;
  const scale = prog(local, 0, 0.55, theme.expoOut);
  const dots = prog(local, 0.4, 1.0);
  return (
    <Stage scene={scene}>
      <div style={{
        display: "grid", gridTemplateColumns: `repeat(4, ${CELL}px)`, background: colors.black,
        transform: `scale(${interpolate(scale, [0, 1], [0.08, 1])})`,
      }}>
        {Array.from({length: 16}, (_, i) => {
          const row = Math.floor(i / 4);
          const diagonal = row + (i % 4) === 3;
          const lit = diagonal && prog(local, 0.85 + (3 - row) * 0.25, 1.05 + (3 - row) * 0.25) > 0.3;
          const size = dots * (CELL - 2);
          return (
            <div key={i} style={{width: CELL, height: CELL, display: "flex", justifyContent: "center", alignItems: "center"}}>
              <div style={{width: size, height: size, borderRadius: "50%", background: lit ? colors.poppy : colors.offWhite}} />
            </div>
          );
        })}
      </div>
    </Stage>
  );
};
