import { decodeAudio } from "./decode";
import { resampleOffline } from "./render";
import type { DetectSection } from "./report";

export const GENUINOTE_RATE = 32000;
export const GENUINOTE_CLIP = 320000;
export const GENUINOTE_CROPS = 4;
export const GENUINOTE_SPAN: [number, number] = [0.1, 0.9];
export const GENUINOTE_LIKELY = 1.744140625;
export const GENUINOTE_POSSIBLE = 0.151611328125;
export const GENUINOTE_SHA256 = "431f1ff3774f2f87a4ad1d7faadd8020a2109052b835086b00f4bc4b9ba5b6c0";
export const GENUINOTE_BYTES = 11731883;

export type GenuinoteVerdict = "likely_ai" | "possible_ai" | "likely_human" | "too_short";

export interface GenuinoteResult {
  verdict: GenuinoteVerdict;
  score: number | null;
  logit: number | null;
  clips: number[];
  seconds: number;
  sampleRate: number;
  flagged: boolean;
}

let sessionPromise: Promise<import("onnxruntime-web").InferenceSession> | null = null;

export function cropStarts(
  sampleCount: number,
  clip = GENUINOTE_CLIP,
  crops = GENUINOTE_CROPS,
  span: [number, number] = GENUINOTE_SPAN,
): number[] {
  if (sampleCount < clip) return [];
  const lo = Math.trunc(span[0] * sampleCount);
  const hi = Math.trunc(span[1] * sampleCount) - clip;
  if (hi < lo) {
    const fit = Math.floor(sampleCount / clip);
    return Array.from({ length: Math.min(crops, fit) }, (_, index) => index * clip);
  }
  if (crops === 1) return [Math.trunc((lo + hi) / 2)];
  return Array.from({ length: crops }, (_, index) => lo + Math.trunc(((hi - lo) * index) / (crops - 1)));
}

export function genuinoteVerdict(logit: number): Exclude<GenuinoteVerdict, "too_short"> {
  if (logit > GENUINOTE_LIKELY) return "likely_ai";
  if (logit > GENUINOTE_POSSIBLE) return "possible_ai";
  return "likely_human";
}

export function genuinoteScore(logit: number): number {
  const width = Math.max(GENUINOTE_LIKELY - GENUINOTE_POSSIBLE, 1e-3);
  return Math.round(100 * sigmoid(((logit - GENUINOTE_POSSIBLE) * Math.log(3)) / width));
}

export function genuinoteLines(result: GenuinoteResult): string[] {
  if (result.verdict === "too_short" || result.score == null || result.logit == null) {
    return [
      "Genuinote needs at least 10 seconds of audio.",
      `This file is ${result.seconds.toFixed(1)} s after resampling to ${result.sampleRate} Hz.`,
    ];
  }
  return [
    `Genuinote score ${result.score} · ${labelVerdict(result.verdict)}`,
    `Clip logits ${result.clips.map((value) => value.toFixed(3)).join(", ")}. Song logit ${result.logit.toFixed(3)}.`,
    "Likely AI is set so about 0.5% of the validation human songs cross it. Possibly AI allows about 2%.",
    "This score is a statistical guess from the sound, not proof of who made the track.",
  ];
}

export function genuinoteSection(result: GenuinoteResult, title = "Genuinote"): DetectSection {
  return { title, lines: genuinoteLines(result) };
}

export async function detectGenuinote(fileBytes: ArrayBuffer, fileName: string): Promise<GenuinoteResult> {
  const decoded = await decodeAudio(fileBytes, fileName);
  const mono = downmix(decoded.channels);
  const resampled = await resampleOffline([mono], decoded.sampleRate, GENUINOTE_RATE);
  const samples = resampled[0] ?? new Float32Array();
  const seconds = samples.length / GENUINOTE_RATE;
  const starts = cropStarts(samples.length);
  if (!starts.length) {
    return {
      verdict: "too_short",
      score: null,
      logit: null,
      clips: [],
      seconds,
      sampleRate: GENUINOTE_RATE,
      flagged: false,
    };
  }
  const batch = new Float32Array(starts.length * GENUINOTE_CLIP);
  for (let index = 0; index < starts.length; index += 1) {
    batch.set(samples.subarray(starts[index], starts[index] + GENUINOTE_CLIP), index * GENUINOTE_CLIP);
  }
  const clips = await scoreClips(batch, starts.length);
  const logit = clips.reduce((sum, value) => sum + value, 0) / clips.length;
  const verdict = genuinoteVerdict(logit);
  return {
    verdict,
    score: genuinoteScore(logit),
    logit,
    clips,
    seconds,
    sampleRate: GENUINOTE_RATE,
    flagged: verdict === "likely_ai" || verdict === "possible_ai",
  };
}

async function scoreClips(batch: Float32Array, count: number): Promise<number[]> {
  const session = await loadSession();
  const ort = await import("onnxruntime-web");
  const input = new ort.Tensor("float32", batch, [count, GENUINOTE_CLIP]);
  const output = await session.run({ audio: input });
  const data = output.logit?.data;
  if (!data || data.length !== count) throw new Error("Genuinote returned no clip scores.");
  const clips: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const value = data[index];
    if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("Genuinote returned an invalid clip score.");
    clips.push(value);
  }
  return clips;
}

async function loadSession(): Promise<import("onnxruntime-web").InferenceSession> {
  sessionPromise ??= createSession();
  return sessionPromise;
}

async function createSession(): Promise<import("onnxruntime-web").InferenceSession> {
  const ort = await import("onnxruntime-web");
  const base = new URL(import.meta.env.BASE_URL, location.origin);
  ort.env.wasm.wasmPaths = new URL("ort/", base).href;
  const response = await fetch(new URL("genuinote.onnx", base));
  if (!response.ok) throw new Error("Could not load the Genuinote model.");
  const model = await response.arrayBuffer();
  if (model.byteLength !== GENUINOTE_BYTES) throw new Error("The Genuinote model failed its size check.");
  const hash = await sha256(model);
  if (hash !== GENUINOTE_SHA256) throw new Error("The Genuinote model failed its integrity check.");
  return ort.InferenceSession.create(model, { executionProviders: ["wasm"] });
}

function downmix(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0] ?? new Float32Array();
  const frames = channels[0]?.length ?? 0;
  const mono = new Float32Array(frames);
  for (let frame = 0; frame < frames; frame += 1) {
    let sum = 0;
    for (const channel of channels) sum += channel[frame] ?? 0;
    mono[frame] = sum / channels.length;
  }
  return mono;
}

function labelVerdict(verdict: GenuinoteVerdict): string {
  if (verdict === "likely_ai") return "likely AI";
  if (verdict === "possible_ai") return "possibly AI";
  if (verdict === "likely_human") return "likely human";
  return "too short";
}

function sigmoid(value: number): number {
  if (value >= 0) return 1 / (1 + Math.exp(-value));
  const exp = Math.exp(value);
  return exp / (1 + exp);
}

async function sha256(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
