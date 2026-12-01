import type {CSSProperties} from "react";

type PhotoSlotProps = {
  /** What the brand must supply here, e.g. "barista pouring chai, close-up". */
  label: string;
  width: number;
  height: number;
  /** Placeholder fill; pick something close to the photo's average tone so luma diffs stay honest. */
  tone?: string;
  scale?: number;
  translateX?: number;
  flipX?: boolean;
  filter?: string;
  style?: CSSProperties;
};

/**
 * Placeholder for a brand photo. The real project used the brand's own photos via
 * <Img src={staticFile("photos/...")} />; this example ships no media, so each slot is a
 * labelled block that keeps the frame size, crop, push-in and filter of the original.
 * To use real photos, replace the inner <div> with <Img> (same transform and filter).
 */
export const PhotoSlot = ({
  label, width, height, tone = "#6E675E", scale = 1, translateX = 0, flipX = false, filter, style,
}: PhotoSlotProps) => (
  <div style={{width, height, overflow: "hidden", position: "relative", ...style}}>
    <div style={{
      position: "absolute", inset: 0, filter, background: tone,
      backgroundImage: "repeating-linear-gradient(135deg, rgba(255,255,255,0.08) 0 24px, transparent 24px 48px)",
      transform: `${flipX ? "scaleX(-1) " : ""}scale(${scale}) translateX(${translateX}px)`,
    }} />
    <div style={{
      position: "absolute", left: 24, bottom: 20, right: 24, color: "rgba(255,255,255,0.9)",
      fontFamily: "monospace", fontSize: 26, lineHeight: 1.25,
    }}>
      PHOTO · {label}
    </div>
  </div>
);
