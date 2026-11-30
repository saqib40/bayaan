import {interpolate, useCurrentFrame} from "remotion";
import {Stage} from "../components/Stage";
import {mark} from "../timeline";
import {colors, fadeIn, prog} from "../theme";
import type {SceneProps} from "./types";

// Reference 50.6–55.167s · "dot-tunnel": rings of dots stream outward from the centre behind a two-line
// claim; from mark `noSwipes` (52.833 s) the rings become radial pill streaks behind the second claim.
const Tunnel = ({frame, pills}: {frame: number; pills: boolean}) => {
  const items = [];
  for (let ring = 0; ring < 9; ring++) {
    const z = (ring / 9 + frame * 0.0048) % 1;
    const radius = 215 + Math.pow(z, 1.6) * 1020;
    const alpha = interpolate(z, [0, 0.14, 0.85, 1], [0.85, 0.44, 0.24, 0.04]);
    for (let i = 0; i < 26; i++) {
      const angle = (i / 26) * Math.PI * 2 + ring * 0.12 + frame * 0.0012;
      const x = 960 + Math.cos(angle) * radius;
      const y = 540 + Math.sin(angle) * radius;
      items.push(pills
        ? <line key={`${ring}-${i}`} x1={x} y1={y} x2={x + Math.cos(angle) * 40 * (1 + z)} y2={y + Math.sin(angle) * 40 * (1 + z)}
            stroke={i % 7 === 0 ? colors.poppy : `rgba(255,255,255,${alpha})`} strokeWidth={10 + z * 8} strokeLinecap="round" />
        : <circle key={`${ring}-${i}`} cx={x} cy={y} r={6 + z * 10} fill={`rgba(255,255,255,${alpha})`} />);
    }
  }
  return <svg width={1920} height={1080} style={{position: "absolute", inset: 0}}>{items}</svg>;
};

export const Scene19 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  const swipesAt = mark(scene, "noSwipes");
  const second = frame >= swipesAt;
  const enter = prog(second ? frame - swipesAt : frame, 0, 0.55);
  const lines = second ? ["no swipes, no influencers,", "no 'let's circle back'"] : ["New UI.", "Same city."];

  return (
    <Stage scene={scene}>
      <Tunnel frame={frame} pills={second} />
      <div style={{
        textAlign: "center", fontSize: second ? 56 : 96, fontWeight: 500, letterSpacing: "-0.03em", lineHeight: 1.1,
        color: colors.white, opacity: fadeIn(enter), transform: `scale(${interpolate(enter, [0, 1], [0.94, 1])})`,
      }}>
        {lines.map((l) => <div key={l}>{l}</div>)}
      </div>
    </Stage>
  );
};
