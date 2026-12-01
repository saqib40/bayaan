import type {CSSProperties} from "react";
import {interpolate, useCurrentFrame} from "remotion";
import {colors, fadeIn, prog, theme} from "../theme";

type WordRiseProps = {
  words: readonly string[];
  /** Scene-local seconds of the first word. */
  start: number;
  /** Seconds between words. */
  stagger?: number;
  /** Seconds each word takes to settle. */
  duration?: number;
  size?: number;
  color?: string;
  style?: CSSProperties;
};

/** "word-rise": each word fades up from ~12 px below and settles with the Swiss ease. */
export const WordRise = ({
  words, start, stagger = 0.14, duration = 0.3, size = 48, color = colors.white, style,
}: WordRiseProps) => {
  const frame = useCurrentFrame();
  return (
    <div style={{
      display: "flex", flexWrap: "wrap", gap: size * 0.3, fontFamily: theme.sans,
      fontSize: size, fontWeight: 500, letterSpacing: "-0.02em", color, ...style,
    }}>
      {words.map((word, i) => {
        const p = prog(frame, start + i * stagger, start + i * stagger + duration);
        return (
          <span key={`${word}-${i}`} style={{
            display: "inline-block", opacity: fadeIn(p),
            transform: `translateY(${interpolate(p, [0, 1], [size / 4, 0])}px)`,
          }}>
            {word}
          </span>
        );
      })}
    </div>
  );
};
