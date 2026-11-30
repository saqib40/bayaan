import {interpolate, useCurrentFrame} from "remotion";
import {PhotoSlot} from "../components/PhotoSlot";
import {KettleEngraving} from "../components/Stickers";
import {Wall} from "../components/Wall";
import {mark} from "../timeline";
import {colors, theme} from "../theme";
import type {SceneProps} from "./types";

// Reference 12.167–15.322s · two quick photos (the second steps down in size at mark `shrink`), then the
// end card: line-art kettle lands large (mark `engraving`), settles one frame later ("step-scale"), the
// brand lockup fades in over it (mark `title`) and slams to 1.24 (mark `slam`).
export const Scene17 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  const [receipt, shrink, engraving, settle, title, slam] =
    ["receipt", "shrink", "engraving", "settle", "title", "slam"].map((m) => mark(scene, m));

  if (frame < receipt) {
    return <Wall><PhotoSlot label="worn shoes after a double shift" width={950} height={730} tone="#4E5560" scale={1.04} filter="contrast(1.1) saturate(0.9)" /></Wall>;
  }
  if (frame < engraving) {
    return <Wall><PhotoSlot label="the day's receipt roll" width={950} height={730} tone="#1F2D35"
      scale={interpolate(frame, [receipt, engraving], [1, 1.08])} filter="contrast(1.08) saturate(1.05)"
      style={{transform: `scale(${frame < shrink ? 1 : 0.75})`}} /></Wall>;
  }

  const showArt = frame < title + 8;
  const glow = showArt ? "0 4px 18px rgba(255,255,255,0.9)" : "none";
  return (
    <Wall>
      {showArt && (
        <div style={{transform: `scale(${frame < settle ? 1 : 0.85})`}}>
          <KettleEngraving style={{width: 760, height: 530}} />
        </div>
      )}
      {frame >= title && (
        <div style={{
          position: "absolute", textAlign: "center", color: colors.inkNavy, fontFamily: theme.sans,
          opacity: interpolate(frame, [title, title + 4], [0, 1], {extrapolateRight: "clamp"}),
          transform: `scale(${frame >= slam ? 1.24 : 0.86})`,
        }}>
          <div style={{fontWeight: 800, fontSize: 40, letterSpacing: 12, textShadow: glow}}>EXAMPLE</div>
          <div style={{fontWeight: 900, fontSize: 122, letterSpacing: -2, lineHeight: 0.92, textShadow: glow}}>CHAI CO.</div>
        </div>
      )}
    </Wall>
  );
};
