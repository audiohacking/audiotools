import { decodeAudio } from "./decode";
import { resampleOffline } from "./render";
import type { DetectSection } from "./report";

export const FAKEPRINT_RATE = 16000;
export const FAKEPRINT_FFT = 8192;
export const FAKEPRINT_HOP = FAKEPRINT_FFT / 2;
export const FAKEPRINT_BINS = 3585;
export const FAKEPRINT_THRESHOLD = 0.5;
export const FAKEPRINT_MAX_SECONDS = 300;
export const FAKEPRINT_SHA256 = "af7a75c6ed457bc5b6941c8bc76aa06a66d48de40db944b761ed2bebfc0fbbd3";
export const FAKEPRINT_BYTES = 14795;

const FREQ_MIN = 1000;
const FREQ_MAX = 8000;
const HULL = 10;
const MAX_DB = 5;
const MIN_DB = -45;

export interface FakeprintResult {
  probability: number;
  threshold: number;
  flagged: boolean;
  seconds: number;
  sampleRate: number;
}

let sessionPromise: Promise<import("onnxruntime-web").InferenceSession> | null = null;

export function fakeprintLines(result: FakeprintResult): string[] {
  const score = percent(result.probability);
  return [
    result.flagged
      ? `AI music score ${score} · vocoder fakeprint flagged`
      : `AI music score ${score} · vocoder fakeprint not flagged`,
    `Threshold ${percent(result.threshold)}. This looks for regularly spaced peaks from about 1 to 8 kHz.`,
    `Analyzed ${result.seconds.toFixed(1)} s at ${result.sampleRate} Hz.`,
    "A high score is evidence of a neural vocoder, not proof of who made the track.",
  ];
}

export function fakeprintSection(result: FakeprintResult, title = "AI music"): DetectSection {
  return { title, lines: fakeprintLines(result) };
}

export function extractFakeprint(samples: Float32Array): Float32Array {
  if (samples.length < 2) throw new Error("Need more audio to compute a fakeprint.");
  const limit = Math.min(samples.length, FAKEPRINT_RATE * FAKEPRINT_MAX_SECONDS);
  const meanDb = meanSpectrumDb(samples.subarray(0, limit));
  const band = new Float64Array(FAKEPRINT_BINS);
  let cursor = 0;
  for (let bin = 0; bin < meanDb.length; bin += 1) {
    const hz = (bin * FAKEPRINT_RATE) / FAKEPRINT_FFT;
    if (hz >= FREQ_MIN && hz <= FREQ_MAX) band[cursor++] = meanDb[bin];
  }
  if (cursor !== FAKEPRINT_BINS) throw new Error(`Fakeprint band has ${cursor} bins.`);
  const hull = minimumFilter(band, HULL);
  const residue = new Float64Array(FAKEPRINT_BINS);
  let peak = 0;
  for (let i = 0; i < FAKEPRINT_BINS; i += 1) {
    const floor = Math.max(hull[i], MIN_DB);
    const value = Math.min(MAX_DB, Math.max(0, band[i] - floor));
    residue[i] = value;
    if (value > peak) peak = value;
  }
  const fakeprint = new Float32Array(FAKEPRINT_BINS);
  const scale = peak + 1e-6;
  for (let i = 0; i < FAKEPRINT_BINS; i += 1) fakeprint[i] = residue[i] / scale;
  return fakeprint;
}

export async function detectFakeprint(fileBytes: ArrayBuffer, fileName: string): Promise<FakeprintResult> {
  const decoded = await decodeAudio(fileBytes, fileName);
  const mono = downmix(decoded.channels);
  const resampled = await resampleOffline([mono], decoded.sampleRate, FAKEPRINT_RATE);
  const samples = resampled[0] ?? new Float32Array();
  const used = Math.min(samples.length, FAKEPRINT_RATE * FAKEPRINT_MAX_SECONDS);
  const fakeprint = extractFakeprint(samples);
  const probability = await scoreFakeprint(fakeprint);
  return {
    probability,
    threshold: FAKEPRINT_THRESHOLD,
    flagged: probability >= FAKEPRINT_THRESHOLD,
    seconds: used / FAKEPRINT_RATE,
    sampleRate: FAKEPRINT_RATE,
  };
}

export async function scoreFakeprint(fakeprint: Float32Array): Promise<number> {
  if (fakeprint.length !== FAKEPRINT_BINS) throw new Error("Fakeprint length is wrong.");
  const session = await loadSession();
  const ort = await import("onnxruntime-web");
  const input = new ort.Tensor("float32", fakeprint, [1, FAKEPRINT_BINS]);
  const output = await session.run({ fakeprint: input });
  const value = output.ai_probability?.data[0];
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("The AI music model returned no score.");
  return Math.max(0, Math.min(1, value));
}

async function loadSession(): Promise<import("onnxruntime-web").InferenceSession> {
  sessionPromise ??= createSession();
  return sessionPromise;
}

async function createSession(): Promise<import("onnxruntime-web").InferenceSession> {
  const ort = await import("onnxruntime-web");
  const base = new URL(import.meta.env.BASE_URL, location.origin);
  ort.env.wasm.wasmPaths = new URL("ort/", base).href;
  const response = await fetch(new URL("ai_music_detector.onnx", base));
  if (!response.ok) throw new Error("Could not load the AI music model.");
  const model = await response.arrayBuffer();
  if (model.byteLength !== FAKEPRINT_BYTES) throw new Error("The AI music model failed its size check.");
  const hash = await sha256(model);
  if (hash !== FAKEPRINT_SHA256) throw new Error("The AI music model failed its integrity check.");
  return ort.InferenceSession.create(model, { executionProviders: ["wasm"] });
}

function meanSpectrumDb(samples: Float32Array): Float64Array {
  const bins = FAKEPRINT_FFT / 2 + 1;
  const sum = new Float64Array(bins);
  const window = periodicHann(FAKEPRINT_FFT);
  const pad = FAKEPRINT_FFT / 2;
  const padded = reflectPad(samples, pad);
  const real = new Float64Array(FAKEPRINT_FFT);
  const imag = new Float64Array(FAKEPRINT_FFT);
  let frames = 0;
  for (let start = 0; start + FAKEPRINT_FFT <= padded.length; start += FAKEPRINT_HOP) {
    for (let i = 0; i < FAKEPRINT_FFT; i += 1) {
      real[i] = padded[start + i] * window[i];
      imag[i] = 0;
    }
    fft(real, imag);
    for (let bin = 0; bin < bins; bin += 1) {
      const power = real[bin] * real[bin] + imag[bin] * imag[bin];
      const clipped = Math.min(1e6, Math.max(1e-10, power));
      sum[bin] += 10 * Math.log10(clipped);
    }
    frames += 1;
  }
  if (!frames) throw new Error("Could not compute a spectrum for this audio.");
  for (let bin = 0; bin < bins; bin += 1) sum[bin] /= frames;
  return sum;
}

function minimumFilter(values: Float64Array, size: number): Float64Array {
  const left = Math.floor(size / 2);
  const right = size - left - 1;
  const out = new Float64Array(values.length);
  for (let i = 0; i < values.length; i += 1) {
    let min = values[i];
    for (let k = i - left; k <= i + right; k += 1) {
      const index = Math.min(values.length - 1, Math.max(0, k));
      if (values[index] < min) min = values[index];
    }
    out[i] = min;
  }
  return out;
}

function periodicHann(length: number): Float64Array {
  const window = new Float64Array(length);
  for (let i = 0; i < length; i += 1) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / length);
  return window;
}

function reflectPad(samples: Float32Array, pad: number): Float64Array {
  const out = new Float64Array(samples.length + pad * 2);
  for (let i = 0; i < pad; i += 1) out[i] = samples[pad - i] ?? samples[0];
  out.set(samples, pad);
  for (let i = 0; i < pad; i += 1) out[pad + samples.length + i] = samples[samples.length - 2 - i] ?? samples[samples.length - 1];
  return out;
}

function downmix(channels: Float32Array[]): Float32Array {
  const frames = channels[0]?.length ?? 0;
  const mono = new Float32Array(frames);
  if (!channels.length) return mono;
  for (let i = 0; i < frames; i += 1) {
    let sum = 0;
    for (const channel of channels) sum += channel[i] ?? 0;
    mono[i] = sum / channels.length;
  }
  return mono;
}

function fft(real: Float64Array, imag: Float64Array) {
  const n = real.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = real[i];
      real[i] = real[j];
      real[j] = tr;
      const ti = imag[i];
      imag[i] = imag[j];
      imag[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len;
    const stepRe = Math.cos(angle);
    const stepIm = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < len / 2; j += 1) {
        const even = i + j;
        const odd = even + len / 2;
        const vRe = real[odd] * wRe - imag[odd] * wIm;
        const vIm = real[odd] * wIm + imag[odd] * wRe;
        const uRe = real[even];
        const uIm = imag[even];
        real[even] = uRe + vRe;
        imag[even] = uIm + vIm;
        real[odd] = uRe - vRe;
        imag[odd] = uIm - vIm;
        const nextRe = wRe * stepRe - wIm * stepIm;
        wIm = wRe * stepIm + wIm * stepRe;
        wRe = nextRe;
      }
    }
  }
}

async function sha256(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function percent(value: number): string {
  return `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%`;
}
