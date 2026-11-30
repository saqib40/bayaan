import {PhotoSlot} from "../components/PhotoSlot";
import {Wall} from "../components/Wall";
import {NavyMat} from "./Scene07";
import type {SceneProps} from "./types";

// Reference 4.0–4.233s · large portrait photo on the navy mat ("double-shrink", step 1).
export const Scene08 = (_: SceneProps) => (
  <Wall><NavyMat><PhotoSlot label="team portrait before shift" width={880} height={1240} tone="#4C3B31" filter="contrast(1.06) saturate(0.95)" /></NavyMat></Wall>
);
