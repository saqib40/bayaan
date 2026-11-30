import type {ReactNode} from "react";
import {AbsoluteFill} from "remotion";
import {colors} from "../theme";

/** The reference's white "gallery wall": every shot sits centred on it. */
export const Wall = ({children}: {children?: ReactNode}) => (
  <AbsoluteFill style={{background: colors.wall, justifyContent: "center", alignItems: "center", overflow: "hidden"}}>
    {children}
  </AbsoluteFill>
);
