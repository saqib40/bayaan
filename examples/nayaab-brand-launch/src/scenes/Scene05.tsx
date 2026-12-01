import {interpolate, useCurrentFrame} from "remotion";
import {Stage} from "../components/Stage";
import {colors, prog, theme} from "../theme";
import type {SceneProps} from "./types";

// Reference 9.633–11.9s · type specimen: font name types on, a rule draws out, the specimen rises;
// on the right a giant weight label steps Reg → Med → Bold on the third beats of the scene.
const TITLE = "Inter";

export const Scene05 = ({scene}: SceneProps) => {
  const frame = useCurrentFrame();
  const chars = Math.min(TITLE.length, Math.floor(prog(frame, 0.05, 0.55) * TITLE.length) + 1);
  const sub = prog(frame, 0.55, 1.05);
  const rule = prog(frame, 0.25, 0.95, theme.inOut);
  const rise = prog(frame, 0.2, 0.8);
  const step = Math.min(2, Math.floor((frame / scene.durationInFrames) * 3));
  const weight = (["Reg", "Med", "Bold"] as const)[step];

  return (
    <Stage scene={scene} center={false}>
      <div style={{position: "absolute", left: 72, bottom: 84, width: 840, color: colors.black}}>
        <div style={{fontSize: 92, fontWeight: 600, letterSpacing: "-0.04em", marginBottom: 16}}>{TITLE.slice(0, chars)}</div>
        <div style={{fontSize: 30, color: colors.mutedDark, marginBottom: 24, opacity: sub}}>
          For sentences you don&apos;t need an LLM to write.
        </div>
        <div style={{height: 1.5, width: interpolate(rule, [0, 1], [0, 720]), background: colors.black, marginBottom: 28}} />
        <div style={{
          display: "flex", alignItems: "flex-end", gap: 36, opacity: rise,
          transform: `translateY(${interpolate(rise, [0, 1], [28, 0])}px)`,
        }}>
          <span style={{fontSize: 228, letterSpacing: "-0.04em", lineHeight: 0.85}}>Aa</span>
          <div style={{fontSize: 26, lineHeight: 1.32}}>
            <div style={{fontWeight: 500}}>ABCDEFGHIJKLM</div>
            <div style={{fontWeight: 500}}>NOPQRSTUVWXYZ</div>
            <div style={{fontSize: 19}}>abcdefghijklmnopqrstuvwxyz</div>
          </div>
        </div>
      </div>
      <div style={{position: "absolute", right: 250, top: interpolate(frame, [0, scene.durationInFrames], [-265, -395])}}>
        {[0, 1, 2].map((i) => (
          <div key={i} style={{width: 540, height: 540, marginBottom: 12, borderRadius: "50%", background: colors.sandLight}} />
        ))}
      </div>
      <div style={{
        position: "absolute", right: 170, top: "50%", transform: "translateY(-52%)", fontSize: 380,
        fontWeight: [400, 500, 700][step], letterSpacing: "-0.04em", color: colors.black, lineHeight: 1,
      }}>
        {weight}
      </div>
    </Stage>
  );
};
