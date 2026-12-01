import {PhotoSlot} from "../components/PhotoSlot";
import {Wall} from "../components/Wall";
import {NavyMat} from "./Scene07";
import type {SceneProps} from "./types";

// Reference 4.233–4.467s · same photo, smaller ("double-shrink", step 2).
export const Scene09 = (_: SceneProps) => (
  <Wall><NavyMat><PhotoSlot label="team portrait before shift" width={540} height={750} tone="#4C3B31" filter="contrast(1.06) saturate(0.95)" /></NavyMat></Wall>
);
