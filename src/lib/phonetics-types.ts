/** Shared types for the phonetic analysis JSON produced by the Python engine. */

export type FormantPoint = {
  f1?: number | null;
  f2?: number | null;
  f3?: number | null;
  f4?: number | null;
  b1?: number | null;
  b2?: number | null;
};

export type Phone = {
  ipa: string;
  rawUnit: string;
  start: number;
  end: number;
  durMs: number;
  conf: number;
  type: "vowel" | "consonant" | "other";
  lexicalSet?: string;
  manner?: string;
  place?: string;
  voiced?: boolean;
  formants?: { onset: FormantPoint; mid: FormantPoint; offset: FormantPoint };
  pitchHz?: number | null;
};

export type Word = {
  i: number;
  word: string;
  display: string;
  stress: number;
  start: number;
  end: number;
  durMs: number;
  conf: number;
  phones: Phone[];
  pitch: { mean?: number | null; min?: number | null; max?: number | null };
  intensityDb?: number | null;
  tracks: {
    t: number[];
    f1: (number | null)[];
    f2: (number | null)[];
    f3: (number | null)[];
    f4: (number | null)[];
    pitch: (number | null)[];
  };
};

export type PBRef = {
  kw: string;
  ipa: string;
  f1m: number;
  f2m: number;
  f1w: number;
  f2w: number;
};

export type SpecData = {
  t0: number;
  t1: number;
  fmax: number;
  nfreq: number;
  ntime: number;
  bins: string; // base64 uint8, row-major (nfreq x ntime)
};

export type Analysis = {
  id: string;
  createdAt: string;
  formantMax: number;
  durationSec: number;
  sampleRate: number;
  transcript: string;
  stats: {
    wordCount: number;
    vowelCount: number;
    speechSec: number;
    wordsPerMin: number;
    pitchMeanHz?: number | null;
    pitchMinHz?: number | null;
    pitchMaxHz?: number | null;
  };
  waveform: { bucketMs: number; max: number[] };
  words: Word[];
  warnings: string[];
  pb1952: PBRef[];
  overviewSpec?: SpecData & { durationSec: number };
};

export type AnalysisMeta = {
  id: string;
  filename: string;
  status: "queued" | "processing" | "done" | "error";
  stage?: string;
  progress?: number;
  detail?: string;
  error?: string | null;
  transcript?: string | null;
  wordCount?: number | null;
  durationSec?: number | null;
  createdAt: string;
};

export type WordPatch = {
  index: number;
  word: string;
  t0: number;
  t1: number;
  spec: SpecData;
  wav: { n: number; data: string }; // base64 int16
};

/** Spectrogram + waveform patch for an arbitrary interval (zoomed views). */
export type RangePatch = {
  t0: number;
  t1: number;
  spec: SpecData;
  wav: { n: number; data: string }; // base64 int16
};

/** One row of the Praat-style Formant listing (per analysis frame). */
export type FormantFrame = {
  t: number;
  f: (number | null)[]; // F1..F5, Hz (null = undefined in Praat)
  b: (number | null)[]; // B1..B5, Hz
};

/**
 * Praat-style Formant listing. Word mode (index >= 0) covers the window of
 * one word; interval mode (index = -1, word/wordStart/wordEnd null) covers a
 * highlighted time interval on the main or word window.
 */
export type FormantListing = {
  index: number;
  word: string | null;
  t0: number;
  t1: number;
  wordStart: number | null;
  wordEnd: number | null;
  formantMax: number;
  meta: { timeStep: number; window: number; preEmphasis: number; numFormants: number };
  frames: FormantFrame[];
};
