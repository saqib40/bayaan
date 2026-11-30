import {interpolate, useCurrentFrame} from "remotion";
import {PhotoSlot} from "../components/PhotoSlot";
import {SlamWords} from "../components/SlamWords";
import {Wall} from "../components/Wall";
import {mark} from "../timeline";
import type {SceneProps} from "./types";

// Reference 0–1.067s · hook: two landscape photos on the white wall, each with a slow push-in, a
// one-frame white flash (mark `flash`), then the first slam word (mark `word`).
export const Scene01 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  const second = mark(scene, "secondShot");
  if (frame >= mark(scene, "word")) return <Wall><SlamWords words={["WHO"]} /></Wall>;
  if (frame >= mark(scene, "flash")) return <Wall />;
  const isSecond = frame >= second;
  return (
    <Wall>
      <PhotoSlot
        label={isSecond ? "barista at the counter" : "morning stock run"} width={800} height={540}
        tone={isSecond ? "#5B5C52" : "#3D4440"} filter="contrast(1.06) saturate(1.04)"
        scale={isSecond ? interpolate(frame, [second, mark(scene, "flash")], [1, 1.05]) : interpolate(frame, [0, second], [1, 1.04])}
      />
    </Wall>
  );
};
