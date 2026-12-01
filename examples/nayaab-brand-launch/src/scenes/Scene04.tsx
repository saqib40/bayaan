import {interpolate, useCurrentFrame} from "remotion";
import {Stage} from "../components/Stage";
import {colors, fadeIn, prog, theme} from "../theme";
import type {SceneProps} from "./types";

// Reference 7.333–9.633s · palette: five swatches "pop-stretch" left to right, 0.24 s apart;
// pills grow up from a circle, the last stays a circle.
const swatches = [
  {name: "White", bg: colors.white, fg: colors.black, meta: ["Like your ceiling", "HEX #FFFFFF"], height: 700},
  {name: "Black", bg: colors.black, fg: colors.white, meta: ["Like your terminal", "HEX #000000"], height: 700},
  {name: "Poppy", bg: colors.poppy, fg: colors.white, meta: ["Mild panic", "HEX #E03C39"], height: 690},
  {name: "Sand", bg: colors.sand, fg: colors.black, meta: ["Your social battery", "HEX #CCC4B5"], height: 660},
  {name: "Sky Blue", bg: colors.skyBlue, fg: colors.black, meta: ["Unread texts", "HEX #2DA8FF"], height: 300},
] as const;

export const Scene04 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  return (
    <Stage scene={scene}>
      <div style={{display: "flex", alignItems: "flex-end", gap: 54}}>
        {swatches.map((s, i) => {
          const delay = i * 0.24;
          const pop = prog(frame, delay, delay + 0.35);
          const stretch = prog(frame, delay + 0.15, delay + 0.85, theme.expoOut);
          const text = prog(frame, delay + 0.45, delay + 0.85);
          const circle = s.height === 300;
          return (
            <div key={s.name} style={{
              width: 300, height: interpolate(stretch, [0, 1], [300, s.height]), borderRadius: 150,
              background: s.bg, color: s.fg, opacity: fadeIn(pop), boxSizing: "border-box",
              transform: `scale(${interpolate(pop, [0, 1], [0.2, 1])})`, transformOrigin: "center bottom",
              display: "flex", flexDirection: "column", justifyContent: circle ? "center" : "space-between",
              padding: circle ? "34px 28px" : "250px 36px 84px", textAlign: circle ? "center" : "left",
            }}>
              <div style={{fontSize: 42, fontWeight: 600, letterSpacing: "-0.025em", opacity: text}}>{s.name}</div>
              <div style={{fontSize: 18, fontWeight: 500, lineHeight: 1.4, opacity: text * 0.86}}>
                {s.meta.map((line) => <div key={line}>{line}</div>)}
              </div>
            </div>
          );
        })}
      </div>
    </Stage>
  );
};
