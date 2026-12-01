import {interpolate, useCurrentFrame} from "remotion";
import {PhotoSlot} from "../components/PhotoSlot";
import {Wall} from "../components/Wall";
import {mark} from "../timeline";
import type {SceneProps} from "./types";

// Reference 8.7–11.733s · flash frame; a small quiet photo with a slow push-in; a 7-frame sepia insert;
// then a big celebration photo with a push-in and, from mark `wobble`, a beat-synced tilt wobble.
export const Scene15 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  const quiet = mark(scene, "quiet");
  const sepia = mark(scene, "sepia");
  const laugh = mark(scene, "laugh");
  const wobble = mark(scene, "wobble");
  if (frame < quiet) return <Wall />;
  if (frame < sepia) {
    return <Wall><PhotoSlot label="quiet moment, close-up" width={550} height={420} tone="#676159"
      scale={interpolate(frame, [quiet, sepia], [1, 1.08])} filter="contrast(1.08) brightness(1.03)" /></Wall>;
  }
  if (frame < laugh) {
    return <Wall><PhotoSlot label="opening day, archive" width={886} height={650} tone="#8F755F" filter="sepia(0.85) contrast(1.15) brightness(0.95)" /></Wall>;
  }
  const tilt = frame >= wobble ? Math.sin((frame - wobble) * 0.45) * 1.2 : 0;
  return (
    <Wall>
      <div style={{transform: `rotate(${tilt}deg)`}}>
        <PhotoSlot label="crew celebrating" width={886} height={650} tone="#32261A"
          scale={interpolate(frame, [laugh, scene.durationInFrames - 1], [1, 1.1])} filter="contrast(1.1) saturate(1.1)" />
      </div>
    </Wall>
  );
};
