import {Easing} from "remotion";
import type {SceneId} from "./timeline";

// Colours sampled from the let-it-rip reference (palette.json), heaviest first.
export const palette: readonly string[] = ["#fbfbfb", "#342e26", "#706c64", "#0e0f12", "#e0e0de"];

// Brand remap (.bayaan/brief.md §4): the reference's white gallery wall stays; its two colour mats
// (deep navy at 3.87–4.47 s, orange at 7.37–8.7 s) become the brand's slate navy and warm amber.
export const colors = {
  wall: "#FCFCFC",
  ink: "#0A0A0A",
  slateNavy: "#0F1B33",
  warmAmber: "#E86F1F",
  inkNavy: "#1B253B",
  ticket: "#EBF2FC",
} as const;

export const sceneBackgrounds: Record<SceneId, string> = {
  scene01: colors.wall, scene02: colors.wall, scene03: colors.wall, scene04: colors.wall,
  scene05: colors.wall, scene06: colors.wall, scene07: colors.wall, scene08: colors.wall,
  scene09: colors.wall, scene10: colors.wall, scene11: colors.wall, scene12: colors.wall,
  scene13: colors.wall, scene14: colors.wall, scene15: colors.wall, scene16: colors.wall,
  scene17: colors.wall,
};

export const theme = {
  background: colors.wall,
  foreground: colors.ink,
  accent: colors.warmAmber,
  /** Condensed slam words. */
  display: "'Anton', Impact, sans-serif",
  /** End-card lockup. */
  sans: "'Montserrat', Helvetica, Arial, sans-serif",
  /** Handwritten note. */
  hand: "'Caveat', cursive",
  ease: Easing.bezier(0.22, 1, 0.36, 1),
  exitEase: Easing.in(Easing.cubic),
};
