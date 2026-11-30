import {Stage} from "../components/Stage";
import type {SceneProps} from "./types";

// Reference 30.1–30.133s · one-frame white "flash" between sections. Keep it: it is a real cut.
export const Scene13 = ({scene}: SceneProps) => <Stage scene={scene}>{null}</Stage>;
