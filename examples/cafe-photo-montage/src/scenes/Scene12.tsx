import {useCurrentFrame} from "remotion";
import {PhotoSlot} from "../components/PhotoSlot";
import {NoteCard} from "../components/Stickers";
import {Wall} from "../components/Wall";
import {mark} from "../timeline";
import type {SceneProps} from "./types";

// Reference 5.8–6.867s · flash frame, then a tall counter photo; a framed street photo is "inset" on top
// (mark `inset`), replaced by the handwritten note card (mark `insetOut`), slightly enlarged.
export const Scene12 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  if (frame < mark(scene, "counter")) return <Wall />;
  const inset = frame >= mark(scene, "inset") && frame < mark(scene, "insetOut");
  return (
    <Wall>
      <PhotoSlot label="counter, window reflection" width={972} height={1228} tone="#7B715F" filter="contrast(1.14) brightness(1.08)" />
      {inset && (
        <div style={{position: "absolute", border: "6px solid #141414", boxShadow: "0 18px 40px rgba(0,0,0,0.45)"}}>
          <PhotoSlot label="street outside" width={560} height={390} tone="#10110B" filter="contrast(1.08) saturate(1.12)" />
        </div>
      )}
      {frame >= mark(scene, "insetOut") && <div style={{position: "absolute", transform: "scale(1.05)"}}><NoteCard /></div>}
    </Wall>
  );
};
