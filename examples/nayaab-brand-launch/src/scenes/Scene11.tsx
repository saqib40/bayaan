import {interpolate, useCurrentFrame} from "remotion";
import {Stage} from "../components/Stage";
import {WordRise} from "../components/WordRise";
import {mark} from "../timeline";
import {colors, prog, theme} from "../theme";
import type {SceneProps} from "./types";

// Reference 23.2–27.267s.
// Phase A · a full 8×8 grid of sand dots is on screen from the first frame (that hard change is the
// cut at 23.2 s); a "diagonal-wave" then sweeps from the top-right tile to the bottom-left, recolouring
// tiles poppy / sky blue / white, while two text columns build either side.
// Phase B (from the `dotField` mark, 25.6 s) · a dot field grows from the centre with a bright
// elliptical "eye" opening around a poppy dot, under a two-word claim.
const TILE = 90;
const waveColors = [colors.poppy, colors.skyBlue, colors.white, colors.sand];

const Mosaic = ({frame}: {frame: number}) => {
  const front = interpolate(prog(frame, 0.18, 1.25, theme.inOut), [0, 1], [-0.5, 18.5]);
  return (
    <div style={{display: "grid", gridTemplateColumns: `repeat(8, ${TILE}px)`, gap: 0}}>
      {Array.from({length: 64}, (_, i) => {
        const row = Math.floor(i / 8);
        const d = row + (7 - (i % 8));
        const color = front >= d ? waveColors[(row * 3 + i) % waveColors.length] : colors.sand;
        const pulse = interpolate(front - d, [0, 0.6, 1.5], [1, 0.7, 1], {extrapolateLeft: "clamp", extrapolateRight: "clamp"});
        return (
          <div key={i} style={{width: TILE, height: TILE, display: "flex", justifyContent: "center", alignItems: "center"}}>
            <div style={{width: (TILE - 8) * pulse, height: (TILE - 8) * pulse, borderRadius: "50%", background: color}} />
          </div>
        );
      })}
    </div>
  );
};

const DotField = ({frame}: {frame: number}) => {
  const field = interpolate(prog(frame, 0, 0.55), [0, 1], [2, 44]);
  const eye = interpolate(prog(frame, 0.5, 1.65, theme.inOut), [0, 1], [0.2, 11.5]);
  const dots = [];
  for (let r = 0; r < 36; r++) {
    if (r >= 16 && r <= 19) continue;
    for (let c = 0; c < 64; c++) {
      if (Math.hypot((c - 32) * 0.72, r - 17.5) > field) continue;
      const inEye = Math.hypot((c - 37) * 0.55, (r - 17.5) * 1.15) < eye;
      dots.push(<circle key={`${r}-${c}`} cx={c * 30 + 14} cy={r * 30 + 12} r={4.5} fill={`rgba(255,255,255,${inEye ? 0.95 : 0.26})`} />);
    }
  }
  return <svg width={1920} height={1080} style={{position: "absolute", inset: 0}}>{dots}</svg>;
};

export const Scene11 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  const dotFieldAt = mark(scene, "dotField");

  if (frame < dotFieldAt) {
    return (
      <Stage scene={scene}>
        <div style={{display: "flex", alignItems: "center", gap: 68}}>
          <WordRise words={["is", "one", "less", "Friday", "spent"]} start={0.3} size={32} style={{width: 400, justifyContent: "flex-end"}} />
          <Mosaic frame={frame} />
          <WordRise words={["explaining", "your", "startup", "to", "a", "golden", "retriever."]} start={0.9} size={32} style={{width: 400}} />
        </div>
      </Stage>
    );
  }

  const local = frame - dotFieldAt;
  return (
    <Stage scene={scene} center={false}>
      <DotField frame={local} />
      <div style={{position: "absolute", left: 110, top: "50%", transform: "translateY(-50%)", display: "flex", alignItems: "center", gap: 140}}>
        <WordRise words={["Zero", "algorithms"]} start={0.04} stagger={0.22} size={40} />
        <div style={{width: 34, height: 34, borderRadius: "50%", background: colors.poppy, transform: `scale(${prog(local, 0.45, 0.85)})`}} />
      </div>
    </Stage>
  );
};
