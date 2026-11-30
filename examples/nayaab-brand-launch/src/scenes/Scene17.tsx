import {useCurrentFrame} from "remotion";
import {Stage} from "../components/Stage";
import {colors, fadeIn, prog, theme} from "../theme";
import type {SceneProps} from "./types";

// Reference 43.767–46.033s · dotted city map: poppy pins "pop" in 0.38 s apart, nearby dots brighten,
// a numbered list of spots builds on the left. Spot names are placeholders (brief §8).
const SPOTS = [
  {label: "1. [TBD: café]", x: 1080, y: 430, at: 0.15},
  {label: "2. [TBD: café]", x: 1320, y: 640, at: 0.52},
  {label: "3. [TBD: café]", x: 1460, y: 360, at: 0.9},
  {label: "4. [TBD: café]", x: 1180, y: 260, at: 1.28},
];

export const Scene17 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  const dots = [];
  for (let r = 0; r < 18; r++) {
    for (let c = 0; c < 34; c++) {
      if (Math.hypot((c - 17) / 17, (r - 9) / 9) > 1) continue;
      const x = 440 + c * 42;
      const y = 150 + r * 46;
      const glow = Math.max(0, ...SPOTS.map((s) => {
        const d = Math.hypot(x - s.x, y - s.y);
        return d < 105 ? prog(frame, s.at, s.at + 0.35) * (1 - d / 115) : 0;
      }));
      const v = Math.round(62 + glow * 120);
      dots.push(<circle key={`${r}-${c}`} cx={x} cy={y} r={7.2 + glow * 2.2} fill={`rgb(${v},${v},${v})`} />);
    }
  }

  return (
    <Stage scene={scene} center={false}>
      <svg width={1920} height={1080} style={{position: "absolute", inset: 0}}>
        {dots}
        {SPOTS.map((s) => {
          const p = prog(frame, s.at, s.at + 0.35, theme.pop);
          return <circle key={s.label} cx={s.x} cy={s.y - 30} r={22 * p} fill={colors.poppy} />;
        })}
      </svg>
      <div style={{position: "absolute", left: 110, top: 380, fontSize: 34, fontWeight: 500, color: colors.white, lineHeight: 1.6}}>
        {SPOTS.map((s) => <div key={s.label} style={{opacity: fadeIn(prog(frame, s.at + 0.1, s.at + 0.4))}}>{s.label}</div>)}
      </div>
    </Stage>
  );
};
