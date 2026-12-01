import {interpolate, useCurrentFrame} from "remotion";
import {PhotoSlot} from "../components/PhotoSlot";
import {Grain} from "../components/Stickers";
import {Wall} from "../components/Wall";
import {mark} from "../timeline";
import {colors} from "../theme";
import type {SceneProps} from "./types";

// Reference 7.367–8.7s · "split-stack": a warm amber grain mat, two landscape photos appear 4 frames
// apart, overhanging its top and bottom edges, each with its own push-in; they leave in the same order.
export const Scene14 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  const [top, bottom, topOut, bottomOut] = ["top", "bottom", "topOut", "bottomOut"].map((m) => mark(scene, m));
  return (
    <Wall>
      <div style={{width: 930, height: 690, background: colors.warmAmber, position: "relative", overflow: "hidden"}}><Grain /></div>
      {frame >= top && frame < topOut && (
        <div style={{position: "absolute", top: 498, left: "50%", transform: "translateX(-50%)"}}>
          <PhotoSlot label="crew, mid-pour" width={780} height={430} tone="#412F23" flipX
            scale={interpolate(frame, [top, topOut], [1.01, 1.08])} filter="contrast(1.1) saturate(1.1)" />
        </div>
      )}
      {frame >= bottom && frame < bottomOut && (
        <div style={{position: "absolute", top: 990, left: "50%", transform: "translateX(-50%)"}}>
          <PhotoSlot label="crew, plating" width={780} height={435} tone="#7C5944"
            scale={interpolate(frame, [bottom, bottomOut], [1, 1.07])} filter="contrast(1.08) saturate(1.1)" />
        </div>
      )}
    </Wall>
  );
};
