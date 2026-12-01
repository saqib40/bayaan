import {SlamWords} from "../components/SlamWords";
import {Wall} from "../components/Wall";
import type {SceneProps} from "./types";

// Reference 1.167–1.633s · third slam word, hold.
export const Scene03 = (_: SceneProps) => <Wall><SlamWords words={["WHO", "ORDERED", "THIS"]} /></Wall>;
