import {colors, theme} from "../theme";

/** "slam-stack": condensed words stretched to the full width, stacked top-down, no easing at all. */
export const SlamWords = ({words}: {words: readonly string[]}) => (
  <div style={{position: "absolute", inset: 0, padding: "76px 26px", display: "flex", flexDirection: "column", gap: 22}}>
    {words.map((word, i) => (
      <svg key={word} viewBox={`0 0 ${word.length * 46} 108`} preserveAspectRatio="none"
        style={{width: "100%", height: 572, display: "block", transform: i === words.length - 1 ? "scale(1.02)" : undefined}}>
        <text x="50%" y={95} textAnchor="middle" fill={colors.ink} fontFamily={theme.display} fontSize={102} letterSpacing={-1.5}>
          {word}
        </text>
      </svg>
    ))}
  </div>
);
