import {Stage} from "../components/Stage";
import {WordRise} from "../components/WordRise";
import type {SceneProps} from "./types";

// Reference 18.733–19.9s · punchline completing scene07, right-aligned on black.
export const Scene08 = ({scene}: SceneProps) => (
  <Stage scene={scene} center={false}>
    <WordRise
      words={["outside", "a", "delivery-app", "order", "history."]} start={0} stagger={0.14} duration={0.28}
      style={{position: "absolute", right: 130, top: "50%", transform: "translateY(-50%)"}}
    />
  </Stage>
);
