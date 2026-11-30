import {PhotoSlot} from "../components/PhotoSlot";
import {Wall} from "../components/Wall";
import type {SceneProps} from "./types";

// Reference 1.633–1.867s · small portrait photo, centred (it "snap-expand"s on the next cut).
export const Scene04 = (_: SceneProps) => (
  <Wall><PhotoSlot label="order screen, kitchen" width={562} height={730} tone="#2F2F26" filter="contrast(1.08) saturate(1.1)" /></Wall>
);
