import {interpolate, useCurrentFrame} from "remotion";
import {PhotoSlot} from "../components/PhotoSlot";
import {ReceiptRush} from "../components/Stickers";
import {Wall} from "../components/Wall";
import {mark} from "../timeline";
import type {SceneProps} from "./types";

// Reference 4.5–5.8s · wide kitchen photo with a continuous push-in and pan ("drift"); from mark
// `receipts` the photo darkens and blurs under a scrolling receipt roll ("receipt-rush").
export const Scene11 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  const receipts = mark(scene, "receipts");
  const end = scene.durationInFrames - 1;
  const rush = frame >= receipts;
  return (
    <Wall>
      <PhotoSlot
        label="kitchen line in the rush" width={1015} height={760} tone="#32261A"
        scale={interpolate(frame, [0, end], [1.02, 1.12])} translateX={interpolate(frame, [0, end], [-12, 14])}
        filter={rush ? "contrast(1.2) brightness(0.45) blur(2px)" : "contrast(1.16) brightness(0.94)"}
      />
      {rush && <div style={{position: "absolute"}}><ReceiptRush progress={interpolate(frame, [receipts, end], [0, 1])} /></div>}
    </Wall>
  );
};
