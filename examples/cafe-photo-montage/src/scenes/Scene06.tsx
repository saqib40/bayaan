import {interpolate, useCurrentFrame} from "remotion";
import {PhotoSlot} from "../components/PhotoSlot";
import {BrandPlaque, CutoutSlot, OrderTicket} from "../components/Stickers";
import {Wall} from "../components/Wall";
import {mark} from "../timeline";
import type {SceneProps} from "./types";

// Reference 2.7–3.867s · "deconstruct": the photo is gone, the stickers hold on white, cutout and ticket
// drop out, the plaque climbs 83% → 70% → centre in hard steps, then the storefront photo opens behind it.
export const Scene06 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  const out = mark(scene, "stickersOut");
  const centre = mark(scene, "plaqueCentre");
  const street = mark(scene, "street");
  return (
    <Wall>
      {frame >= street && (
        <PhotoSlot label="storefront at night" width={820} height={576} tone="#4C3B31" filter="contrast(1.08) saturate(1.05)"
          scale={interpolate(frame, [street, scene.durationInFrames - 1], [1, 1.06])} />
      )}
      {frame < out && (
        <>
          <div style={{position: "absolute", top: 66, left: "50%", transform: "translateX(-50%) rotate(-4deg)"}}>
            <CutoutSlot label="signature cup" width={220} height={300} />
          </div>
          <div style={{position: "absolute", top: "50%", left: "50%", transform: "translate(-50%, -50%)"}}>
            <OrderTicket localFrame={frame + 13} />
          </div>
        </>
      )}
      <div style={{
        position: "absolute", left: "50%", top: frame >= centre ? "50%" : frame >= out ? "70%" : "83%",
        transform: `translate(-50%, -50%) scale(${frame >= centre ? 0.98 : 1})`,
      }}>
        <BrandPlaque />
      </div>
    </Wall>
  );
};
