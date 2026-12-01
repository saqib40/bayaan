import {interpolate, useCurrentFrame} from "remotion";
import {Stage} from "../components/Stage";
import {WordRise} from "../components/WordRise";
import {prog} from "../theme";
import type {SceneProps} from "./types";

// Reference 11.9–14.2s · claim: three words build one by one; the line re-centres as it grows.
export const Scene06 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  const shift = interpolate(prog(frame, 0.45, 0.85), [0, 1], [120, 0]) + interpolate(prog(frame, 0.95, 1.4), [0, 1], [150, 0]);
  return (
    <Stage scene={scene}>
      <div style={{transform: `translateX(${shift}px)`}}>
        <WordRise words={["Consciousness", "requires", "witnesses."]} start={0.05} stagger={0.45} duration={0.42} size={64} />
      </div>
    </Stage>
  );
};
