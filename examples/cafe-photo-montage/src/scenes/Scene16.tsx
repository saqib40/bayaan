import {useCurrentFrame} from "remotion";
import {CutoutSlot} from "../components/Stickers";
import {Wall} from "../components/Wall";
import {mark} from "../timeline";
import type {SceneProps} from "./types";

// Reference 11.733–12.167s · "step-scale": a product cutout on white jumps 0.88 → 1.04 → 1.18 in hard steps.
export const Scene16 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  const scale = frame < mark(scene, "step2") ? 0.88 : frame < mark(scene, "step3") ? 1.04 : 1.18;
  return (
    <Wall>
      <div style={{transform: `scale(${scale})`, filter: "drop-shadow(0 22px 26px rgba(0,0,0,0.2))"}}>
        <CutoutSlot label="iced drink" width={265} height={420} />
      </div>
    </Wall>
  );
};
