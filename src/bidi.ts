// Minimal helpers around Unicode bidirectionality.
// A full UAX #9 implementation is out of scope for v1; for rendering we rely
// on the browser's DOM bidi engine (dir="rtl"/"ltr" on line elements plus
// unicode-bidi: plaintext). These helpers exist for:
//   - determining base paragraph direction (P2/P3 of UAX #9)
//   - classifying characters as strong LTR / strong RTL / neutral, for
//     caret-movement heuristics through bidi runs.

export type CharDir = "L" | "R" | "N";

// Ranges below cover Hebrew, Arabic, Syriac, Thaana, N'Ko, Samaritan,
// Mandaic, and Arabic Presentation Forms — enough for real text.
export function charDirection(cp: number): CharDir {
  // Hebrew
  if (cp >= 0x0590 && cp <= 0x05ff) return "R";
  // Arabic, Syriac, Thaana, N'Ko, Samaritan, Mandaic
  if (cp >= 0x0600 && cp <= 0x08ff) return "R";
  // Hebrew presentation forms
  if (cp >= 0xfb1d && cp <= 0xfb4f) return "R";
  // Arabic presentation forms A + B
  if (cp >= 0xfb50 && cp <= 0xfdff) return "R";
  if (cp >= 0xfe70 && cp <= 0xfeff) return "R";
  // ASCII letters + Latin-1 letters + most BMP letters we care about
  if ((cp >= 0x0041 && cp <= 0x005a) || (cp >= 0x0061 && cp <= 0x007a)) return "L";
  if (cp >= 0x00c0 && cp <= 0x058f) return "L";
  return "N";
}

// UAX #9 rule P2/P3: base direction is that of the first strong character.
export function detectBaseDirection(text: string, fallback: "ltr" | "rtl" = "ltr"): "ltr" | "rtl" {
  for (let i = 0; i < text.length; i++) {
    const d = charDirection(text.charCodeAt(i));
    if (d === "L") return "ltr";
    if (d === "R") return "rtl";
  }
  return fallback;
}

export function isRtlChar(cp: number): boolean {
  return charDirection(cp) === "R";
}
