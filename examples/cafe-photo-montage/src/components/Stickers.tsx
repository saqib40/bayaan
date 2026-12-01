import type {CSSProperties} from "react";
import {colors, theme} from "../theme";

/** Film-grain overlay for the colour mats ("grain-mat"). */
export const Grain = ({opacity = 0.14}: {opacity?: number}) => (
  <svg style={{position: "absolute", inset: 0, width: "100%", height: "100%", opacity, mixBlendMode: "overlay"}}>
    <filter id="grain"><feTurbulence type="fractalNoise" baseFrequency="0.82" numOctaves={3} stitchTiles="stitch" /></filter>
    <rect width="100%" height="100%" filter="url(#grain)" />
  </svg>
);

/** Placeholder for a transparent product cutout (PNG with alpha in the real project). */
export const CutoutSlot = ({label, width, height, style}: {label: string; width: number; height: number; style?: CSSProperties}) => (
  <div style={{
    width, height, borderRadius: width / 3, background: "#C8BBA8", color: colors.ink, display: "flex",
    alignItems: "center", justifyContent: "center", textAlign: "center", fontFamily: "monospace", fontSize: 22,
    padding: 12, boxSizing: "border-box", ...style,
  }}>
    CUTOUT · {label}
  </div>
);

const ITEMS: Array<[string, string]> = [["Masala chai", "2"], ["Ginger chai", "1"], ["Bun maska", "1"], ["Samosa", "2"], ["Iced tea", "1"]];

/** Kitchen order ticket; the highlighted row and the timer tick with the scene ("live-ticket"). */
export const OrderTicket = ({localFrame}: {localFrame: number}) => (
  <div style={{
    width: 268, background: colors.ticket, border: "3.5px solid #142235", borderRadius: 8, padding: "14px 16px",
    fontFamily: "'Courier New', monospace", color: "#111A24", boxShadow: "0 16px 32px rgba(0,0,0,0.38)", transform: "rotate(-2.2deg)",
  }}>
    <div style={{display: "flex", justifyContent: "space-between", borderBottom: "2px dashed #4E6E96", paddingBottom: 6, marginBottom: 8, fontWeight: 900, fontSize: 16}}>
      <span>TOKEN #08</span>
      <span>00:{String(20 + Math.floor(localFrame / 8)).padStart(2, "0")}</span>
    </div>
    {ITEMS.map(([item, qty], i) => (
      <div key={item} style={{
        display: "flex", justifyContent: "space-between", fontSize: 13.5, fontWeight: 800, lineHeight: 1.55, padding: "1px 5px",
        background: i === Math.floor(localFrame / 5) % ITEMS.length ? "#FFE0B2" : "transparent",
      }}>
        <span>{item}</span><span>{qty}</span>
      </div>
    ))}
  </div>
);

const RECEIPT = [
  "EXAMPLE CHAI CO.", "------------------------------", "TOKEN #08  2x MASALA CHAI", "TOKEN #09  1x BUN MASKA",
  "TOKEN #10  1x GINGER CHAI", "------------------------------", "  BREWED TO ORDER", "  [TBD: brand line]", "------------------------------",
];

/** Receipt roll scrolling upward behind a darkened photo ("receipt-rush"). */
export const ReceiptRush = ({progress}: {progress: number}) => (
  <div style={{
    width: 390, height: 760, background: "#FAF7EE", boxShadow: "0 24px 55px rgba(0,0,0,0.45)", overflow: "hidden",
    padding: "0 26px", fontFamily: "'Courier New', monospace", color: "#1F1E1C",
  }}>
    <div style={{transform: `translateY(${-progress * 420}px)`, paddingTop: 40}}>
      {[...RECEIPT, ...RECEIPT, ...RECEIPT].map((line, i) => (
        <div key={i} style={{fontSize: 19, fontWeight: 800, lineHeight: 1.75}}>{line}</div>
      ))}
    </div>
  </div>
);

/** Framed brand plaque; pops in at the bottom, rises, then centres ("plaque-climb"). */
export const BrandPlaque = () => (
  <div style={{
    width: 420, background: "#F3EED3", border: "6px solid #1C283B", boxShadow: "0 14px 30px rgba(0,0,0,0.3)",
    padding: "16px 22px", textAlign: "center", color: "#1C283B",
  }}>
    <div style={{border: "2.5px solid #1C283B", padding: "10px 14px"}}>
      <div style={{fontSize: 15, fontWeight: 800, letterSpacing: 4.5, fontFamily: "Georgia, serif"}}>EST. [TBD]</div>
      <div style={{fontSize: 56, lineHeight: 0.96, fontFamily: theme.display}}>EXAMPLE</div>
      <div style={{marginTop: 6, borderTop: "2px solid #1C283B", paddingTop: 5, fontSize: 14, fontWeight: 800, letterSpacing: 3.2, fontFamily: "Georgia, serif"}}>
        CHAI CO.
      </div>
    </div>
  </div>
);

/** Black-framed handwritten card ("note-card"). Copy is a draft; see brief §8. */
export const NoteCard = () => (
  <div style={{width: 540, height: 350, background: "#141414", padding: 14, boxShadow: "0 20px 46px rgba(0,0,0,0.36)", transform: "rotate(-1.5deg)", display: "flex"}}>
    <div style={{
      flex: 1, background: "#FBF9F3", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
      fontFamily: theme.hand, fontWeight: 700, fontSize: 50, lineHeight: 1.1, color: "#1B1B1B", textAlign: "center",
    }}>
      <div>Same kettle.</div>
      <div>Same corner.</div>
      <div style={{color: "#B71C1C"}}>Since [TBD].</div>
    </div>
  </div>
);

/** Line-art kettle and cup in ink navy (the end-card illustration). */
export const KettleEngraving = ({style}: {style?: CSSProperties}) => (
  <svg viewBox="0 0 600 420" style={style}>
    <g stroke={colors.inkNavy} fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path d="M275 110 C258 84 295 62 276 34" strokeWidth={4} strokeDasharray="7 4" />
      <path d="M312 104 C298 76 332 54 316 24" strokeWidth={4.2} />
      <path d="M170 210 C155 210 142 290 165 322 L335 322 C358 290 345 210 330 210 Z" fill="#FFFFFF" strokeWidth={6} />
      <path d="M180 210 C192 178 308 178 320 210 Z" fill="#FFFFFF" strokeWidth={5.2} />
      <path d="M336 250 C372 246 392 214 405 190 L422 198 C406 238 378 278 340 292 Z" fill="#FFFFFF" strokeWidth={5.2} />
      <path d="M188 188 C142 128 358 128 312 188" strokeWidth={8} />
      {[226, 246, 266, 286, 306].map((y) => <line key={y} x1={172} y1={y} x2={235} y2={y} strokeWidth={2.2} opacity={0.78} />)}
      <path d="M398 258 L412 326 C414 334 476 334 478 326 L492 258 Z" fill="#FFFFFF" strokeWidth={5.5} />
      <ellipse cx={445} cy={258} rx={47} ry={9} fill="#FFFFFF" strokeWidth={4.8} />
      <path d="M120 332 Q310 342 510 332" strokeWidth={4} />
    </g>
  </svg>
);
