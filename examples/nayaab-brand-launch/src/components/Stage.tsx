import type {ReactNode} from "react";
import {AbsoluteFill} from "remotion";
import {sceneBackgrounds, theme} from "../theme";
import type {SceneProps} from "../scenes/types";

type StageProps = SceneProps & {children: ReactNode; center?: boolean; background?: string};

/** Full-frame scene background (theme.sceneBackgrounds unless overridden), centred content by default. */
export const Stage = ({scene, children, center = true, background}: StageProps) => (
  <AbsoluteFill style={{
    background: background ?? sceneBackgrounds[scene.id as keyof typeof sceneBackgrounds] ?? theme.background,
    fontFamily: theme.sans, overflow: "hidden",
    ...(center ? {justifyContent: "center", alignItems: "center"} : {}),
  }}>
    {children}
  </AbsoluteFill>
);
