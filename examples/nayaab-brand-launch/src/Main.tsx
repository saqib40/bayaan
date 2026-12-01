import type {ComponentType} from "react";
import {Audio} from "@remotion/media";
import {AbsoluteFill, Sequence, staticFile} from "remotion";
import {music, reference, scenes, type SceneId} from "./timeline";
import {theme} from "./theme";
import type {SceneProps} from "./scenes/types";
import {Scene01} from "./scenes/Scene01";
import {Scene02} from "./scenes/Scene02";
import {Scene03} from "./scenes/Scene03";
import {Scene04} from "./scenes/Scene04";
import {Scene05} from "./scenes/Scene05";
import {Scene06} from "./scenes/Scene06";
import {Scene07} from "./scenes/Scene07";
import {Scene08} from "./scenes/Scene08";
import {Scene09} from "./scenes/Scene09";
import {Scene10} from "./scenes/Scene10";
import {Scene11} from "./scenes/Scene11";
import {Scene12} from "./scenes/Scene12";
import {Scene13} from "./scenes/Scene13";
import {Scene14} from "./scenes/Scene14";
import {Scene15} from "./scenes/Scene15";
import {Scene16} from "./scenes/Scene16";
import {Scene17} from "./scenes/Scene17";
import {Scene18} from "./scenes/Scene18";
import {Scene19} from "./scenes/Scene19";
import {Scene20} from "./scenes/Scene20";

const components = {
  scene01: Scene01,
  scene02: Scene02,
  scene03: Scene03,
  scene04: Scene04,
  scene05: Scene05,
  scene06: Scene06,
  scene07: Scene07,
  scene08: Scene08,
  scene09: Scene09,
  scene10: Scene10,
  scene11: Scene11,
  scene12: Scene12,
  scene13: Scene13,
  scene14: Scene14,
  scene15: Scene15,
  scene16: Scene16,
  scene17: Scene17,
  scene18: Scene18,
  scene19: Scene19,
  scene20: Scene20,
} satisfies Record<SceneId, ComponentType<SceneProps>>;

export const Main = () => (
  <AbsoluteFill style={{background: theme.background}}>
    {scenes.map((scene) => {
      const Scene = components[scene.id];
      return <Sequence key={scene.id} from={scene.from} durationInFrames={scene.durationInFrames}
        name={`${scene.id} · ref ${scene.refRange[0]}–${scene.refRange[1]}s`}>
        <Scene scene={scene} />
      </Sequence>;
    })}
    {reference.audio ? <Audio src={staticFile(reference.audio)} /> : null}
    {music ? <Audio src={staticFile(music)} /> : null}
  </AbsoluteFill>
);
