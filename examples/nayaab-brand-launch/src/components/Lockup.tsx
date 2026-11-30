import {interpolate, useCurrentFrame} from "remotion";
import {colors, fadeIn, prog, theme} from "../theme";

type LockupProps = {
  /** Scene-local seconds when the mark starts to appear. */
  start: number;
  size?: number;
  color?: string;
};

/**
 * Nayaab text lockup: the Kannada mark enters centred, then slides left while the Latin
 * wordmark wipes in beside it ("lockup-wipe" in the style spec). Text only, no logo file.
 */
export const Lockup = ({start, size = 54, color = colors.black}: LockupProps) => {
  const frame = useCurrentFrame();
  const enter = prog(frame, start, start + 0.6);
  const lockup = prog(frame, start + 0.75, start + 1.7, theme.inOut);
  const wordClip = interpolate(lockup, [0.15, 1], [100, 0], {extrapolateLeft: "clamp", extrapolateRight: "clamp"});

  return (
    <div style={{
      display: "flex", alignItems: "baseline", gap: size / 3, fontFamily: theme.sans, color,
      opacity: fadeIn(enter), transform: `scale(${interpolate(enter, [0, 1], [0.85, 1])})`,
    }}>
      <span style={{
        fontSize: size * 0.96, fontWeight: 600, letterSpacing: "-0.02em", lineHeight: 1,
        transform: `translateX(${interpolate(lockup, [0, 1], [size * 2, 0])}px)`,
      }}>
        ನಯಾಬ್
      </span>
      <span style={{
        fontSize: size, fontWeight: 600, letterSpacing: "-0.035em", lineHeight: 1,
        clipPath: `inset(0 ${wordClip}% 0 0)`,
        transform: `translateX(${interpolate(lockup, [0, 1], [-18, 0])}px)`,
      }}>
        Nayaab
      </span>
    </div>
  );
};
