import {interpolate, useCurrentFrame} from "remotion";
import {Stage} from "../components/Stage";
import {colors, prog, theme} from "../theme";
import type {SceneProps} from "./types";

// Reference 5.067–7.333s · logo on grid: oversized wordmark slides in from the right, then a slow
// "zoom-settle" (1.95 → 1.1) while construction lines and corner brackets fade in.
export const Scene03 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  const grid = prog(frame, 0, 0.35);
  const slide = prog(frame, 0.12, 1.35, theme.expoOut);
  const zoom = prog(frame, 0.85, 2.26, theme.expoOut);
  const tx = interpolate(slide, [0, 1], [1150, 0]) + interpolate(zoom, [0, 1], [160, -20]);
  const rule = `rgba(255,255,255,${0.38 * grid})`;

  return (
    <Stage scene={scene}>
      <div style={{
        position: "relative", display: "flex", alignItems: "baseline", gap: 44, color: colors.white,
        transform: `translateX(${tx}px) scale(${interpolate(zoom, [0, 1], [1.95, 1.1])})`,
      }}>
        <div style={{position: "absolute", left: -2400, right: -2400, top: -18, height: 1.5, background: rule}} />
        <div style={{position: "absolute", left: -2400, right: -2400, bottom: -18, height: 1.5, background: rule}} />
        <div style={{position: "absolute", top: -1200, bottom: -1200, left: -18, width: 1.5, background: rule}} />
        <svg width={600} height={260} viewBox="0 0 600 260" style={{position: "absolute", left: -56, top: -54, opacity: grid}}>
          <polyline points="46,12 46,46 12,46" fill="none" stroke={colors.poppy} strokeWidth={14} />
          <polyline points="12,208 46,208 46,242" fill="none" stroke={colors.poppy} strokeWidth={14} />
          <polyline points="540,18 540,46 568,46" fill="none" stroke={colors.skyBlue} strokeWidth={6} />
        </svg>
        <span style={{fontSize: 172, fontWeight: 600, lineHeight: 1}}>ನಯಾಬ್</span>
        <span style={{fontSize: 186, fontWeight: 600, letterSpacing: "-0.04em", lineHeight: 1}}>Nayaab</span>
      </div>
    </Stage>
  );
};
