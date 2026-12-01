import {Lockup} from "../components/Lockup";
import {Stage} from "../components/Stage";
import type {SceneProps} from "./types";

// Reference 0–2.8s · hook / logo intro: centred mark, then "lockup-wipe".
export const Scene01 = ({scene}: SceneProps) => (
  <Stage scene={scene}>
    <Lockup start={0.15} size={56} />
  </Stage>
);
