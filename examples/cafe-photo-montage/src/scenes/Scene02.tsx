import {SlamWords} from "../components/SlamWords";
import {Wall} from "../components/Wall";
import type {SceneProps} from "./types";

// Reference 1.067–1.167s · second slam word lands on the cut.
export const Scene02 = (_: SceneProps) => <Wall><SlamWords words={["WHO", "ORDERED"]} /></Wall>;
