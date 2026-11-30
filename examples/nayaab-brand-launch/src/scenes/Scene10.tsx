import {interpolate, useCurrentFrame} from "remotion";
import {Stage} from "../components/Stage";
import {WordRise} from "../components/WordRise";
import {colors, prog, theme} from "../theme";
import type {SceneProps} from "./types";

// Reference 21.033–23.2s · setup line, then a poppy dot "drops" in after the last word.
export const Scene10 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  const pop = prog(frame, 0.72, 1.15, theme.pop);
  const drop = interpolate(prog(frame, 0.8, 1.35, theme.inOut), [0, 1], [-18, 0]);
  return (
    <Stage scene={scene}>
      <div style={{display: "flex", alignItems: "center", gap: 20}}>
        <WordRise words={["Every", "table", "you", "claim"]} start={0} />
        <div style={{width: 28, height: 28, borderRadius: "50%", background: colors.poppy, transform: `translateY(${drop}px) scale(${pop})`}} />
      </div>
    </Stage>
  );
};
