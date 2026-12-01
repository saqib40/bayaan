import {NoteCard} from "../components/Stickers";
import {Wall} from "../components/Wall";
import type {SceneProps} from "./types";

// Reference 6.867–7.367s · the note card alone on white, settled to scale 1.
export const Scene13 = (_: SceneProps) => <Wall><NoteCard /></Wall>;
