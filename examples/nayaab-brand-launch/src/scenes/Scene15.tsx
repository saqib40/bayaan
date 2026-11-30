import {Stage} from "../components/Stage";
import {WordRise} from "../components/WordRise";
import {colors} from "../theme";
import type {SceneProps} from "./types";

// Reference 34.667–36.933s · setup line for scene16, word-rise on off-white.
export const Scene15 = ({scene}: SceneProps) => (
  <Stage scene={scene}>
    <WordRise words={["engineered", "purely", "to"]} start={0} stagger={0.22} duration={0.42} color={colors.black} />
  </Stage>
);
