import {useCurrentFrame} from "remotion";
import {PhotoSlot} from "../components/PhotoSlot";
import {BrandPlaque, CutoutSlot, OrderTicket} from "../components/Stickers";
import {Wall} from "../components/Wall";
import {mark} from "../timeline";
import type {SceneProps} from "./types";

// Reference 1.867–2.7s · "snap-expand": the same photo jumps to near full width, then three stickers
// "pop" on, 4 frames apart (top cutout, centre ticket, bottom plaque). Pops scale 1.08–1.1 for one frame.
export const Scene05 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  const cup = mark(scene, "cup");
  const ticket = mark(scene, "ticket");
  const plaque = mark(scene, "plaque");
  return (
    <Wall>
      <PhotoSlot label="order screen, kitchen" width={908} height={1190} tone="#2F2F26" filter="contrast(1.08) saturate(1.1)" />
      {frame >= cup && (
        <div style={{position: "absolute", top: 66, left: "50%", transform: `translateX(-50%) rotate(-4deg) scale(${frame === cup ? 1.1 : 1})`}}>
          <CutoutSlot label="signature cup" width={220} height={300} />
        </div>
      )}
      {frame >= ticket && (
        <div style={{position: "absolute", top: "50%", left: "50%", transform: `translate(-50%, -50%) scale(${frame === ticket ? 1.08 : 1})`}}>
          <OrderTicket localFrame={frame - ticket} />
        </div>
      )}
      {frame >= plaque && (
        <div style={{position: "absolute", top: "83%", left: "50%", transform: `translate(-50%, -50%) scale(${frame === plaque ? 1.08 : 1})`}}>
          <BrandPlaque />
        </div>
      )}
    </Wall>
  );
};
