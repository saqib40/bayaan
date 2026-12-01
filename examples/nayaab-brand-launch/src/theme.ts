import {Easing, interpolate} from "remotion";
import {FPS, type SceneId} from "./timeline";

// Colours sampled from the livingbridge reference (palette.json), heaviest first.
export const palette: readonly string[] = ["#010101", "#eae6e1", "#c8c0b5", "#dc3a37", "#1b1919"];

// Brand remap (.bayaan/brief.md §4): the reference's Swiss roles, with Nayaab's sky blue as the extra accent.
export const colors = {
  white: "#FFFFFF",
  offWhite: "#F0EBE8",
  specimen: "#FDFDFD",
  black: "#000000",
  poppy: "#E03C39",
  sand: "#CCC4B5",
  sandLight: "#E3DFD9",
  skyBlue: "#2DA8FF",
  mutedDark: "#4A4A4A",
} as const;

// Background per scene: the reference's dominant colour, remapped to the brand palette.
export const sceneBackgrounds: Record<SceneId, string> = {
  scene01: colors.offWhite,
  scene02: colors.poppy,
  scene03: colors.black,
  scene04: colors.offWhite,
  scene05: colors.specimen,
  scene06: colors.black,
  scene07: colors.sandLight,
  scene08: colors.black,
  scene09: colors.sandLight,
  scene10: colors.black,
  scene11: colors.black,
  scene12: colors.sand,
  scene13: colors.white,
  scene14: colors.sand,
  scene15: colors.offWhite,
  scene16: colors.black,
  scene17: colors.black,
  scene18: colors.sand,
  scene19: colors.black,
  scene20: colors.offWhite,
};

export const theme = {
  background: colors.offWhite,
  foreground: colors.black,
  accent: colors.poppy,
  display: "'Inter', 'Noto Sans Kannada', sans-serif",
  sans: "'Inter', 'Noto Sans Kannada', sans-serif",
  /** Fast in, long settle: every entrance. */
  ease: Easing.bezier(0.16, 1, 0.3, 1),
  /** Symmetric: lockup slides, shrinks, curtain wipes. */
  inOut: Easing.bezier(0.76, 0, 0.24, 1),
  /** Slight overshoot: dots and pins. */
  pop: Easing.bezier(0.22, 1.25, 0.36, 1),
  /** Expo out: zooms and panel slides. */
  expoOut: Easing.out(Easing.exp),
  exitEase: Easing.in(Easing.cubic),
};

/** 0..1 progress between two scene-local times in seconds. */
export const prog = (
  frame: number,
  startSec: number,
  endSec: number,
  easing: (t: number) => number = theme.ease,
): number =>
  interpolate(frame, [startSec * FPS, Math.max(endSec, startSec + 1 / FPS) * FPS], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing,
  });

/** Fade-in that reaches full opacity early in the move. */
export const fadeIn = (p: number) => interpolate(p, [0, 0.3, 1], [0, 1, 1]);
