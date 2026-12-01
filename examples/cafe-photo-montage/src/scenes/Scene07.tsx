import type {ReactNode} from "react";
import {Grain} from "../components/Stickers";
import {Wall} from "../components/Wall";
import {colors} from "../theme";
import type {SceneProps} from "./types";

// Reference 3.867–4.0s · empty slate-navy "grain-mat" (the photo lands on the next cut).
export const NavyMat = ({children}: {children?: ReactNode}) => (
  <div style={{width: 994, height: 1460, background: colors.slateNavy, position: "relative", overflow: "hidden", display: "flex", justifyContent: "center", alignItems: "center"}}>
    <Grain />
    {children}
  </div>
);

export const Scene07 = (_: SceneProps) => <Wall><NavyMat /></Wall>;
