/** English (RP) vowel and consonant inventories for the phoneme filter. */

export const VOWELS: { ipa: string; set: string }[] = [
  { ipa: "iː", set: "FLEECE" },
  { ipa: "ɪ", set: "KIT" },
  { ipa: "e", set: "DRESS" },
  { ipa: "æ", set: "TRAP" },
  { ipa: "ɑː", set: "PALM" },
  { ipa: "ɒ", set: "LOT" },
  { ipa: "ɔː", set: "THOUGHT" },
  { ipa: "ʊ", set: "FOOT" },
  { ipa: "uː", set: "GOOSE" },
  { ipa: "ʌ", set: "STRUT" },
  { ipa: "ɜː", set: "NURSE" },
  { ipa: "ə", set: "commA" },
  { ipa: "eɪ", set: "FACE" },
  { ipa: "aɪ", set: "PRICE" },
  { ipa: "ɔɪ", set: "CHOICE" },
  { ipa: "əʊ", set: "GOAT" },
  { ipa: "aʊ", set: "MOUTH" },
  { ipa: "ɪə", set: "NEAR" },
  { ipa: "eə", set: "SQUARE" },
  { ipa: "ʊə", set: "CURE" },
];

export const CONSONANTS: string[] = [
  "p", "b", "t", "d", "k", "ɡ", "tʃ", "dʒ",
  "f", "v", "θ", "ð", "s", "z", "ʃ", "ʒ", "h",
  "m", "n", "ŋ", "l", "r", "j", "w",
];

/** Two-element vowels — reported as onset→offset glide targets. */
export const DIPHTHONGS: Set<string> = new Set([
  "eɪ", "aɪ", "ɔɪ", "əʊ", "aʊ", "ɪə", "eə", "ʊə",
]);

export const FORMANT_COLORS = ["#dc2626", "#ea580c", "#16a34a", "#7c3aed"];
export const FORMANT_NAMES = ["F1", "F2", "F3", "F4"];
export const PITCH_COLOR = "#0d9488";

/** Base64 -> Uint8Array */
export function b64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}

/** Base64 -> Int16Array */
export function b64ToInt16(b64: string): Int16Array {
  const u8 = b64ToUint8(b64);
  return new Int16Array(u8.buffer, u8.byteOffset, Math.floor(u8.byteLength / 2));
}

export function fmtHz(v?: number | null): string {
  if (v == null || Number.isNaN(v)) return "—";
  return `${Math.round(v)} Hz`;
}

export function fmtMs(v?: number | null): string {
  if (v == null || Number.isNaN(v)) return "—";
  return `${Math.round(v)} ms`;
}
