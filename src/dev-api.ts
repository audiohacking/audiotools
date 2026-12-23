import { demucsCapability } from "./capabilities";
import { anonymize } from "./audio/pipeline";
import { changePitch, clampSemitones } from "./audio/pitch";
import { decodeAudio } from "./audio/decode";
import { inspectAudio } from "./audio/inspect";
import { resampleOffline } from "./audio/render";
import { parseDemucsModel, type DemucsModel } from "./audio/demucs";
import { splitStems, type StemLayout } from "./audio/split";
import { resolveNasunoSettings, type NasunoPresetId, type NasunoRawOverrides, type NasunoSettings } from "./audio/nasuno-controls";
import type { NasunoParams } from "./audio/nasuno";
import { stripAudio } from "./audio/strip";
import { downloadYoutubeAudio } from "./audio/youtube";
import { presetSettings, type PresetId, type Settings } from "./presets";

export type AudioInput = string | Blob | ArrayBuffer | Uint8Array;

export interface AudioStats {
  fileName: string;
  sampleRate: number;
  channels: number;
  frames: number;
  duration: number;
  peak: number;
  rms: number;
}

export interface Correlation {
  corr: number;
  maxAbs: number;
  frames: number;
  sampleRate: number;
}

interface LoadedAudio {
  fileName: string;
  mimeType: string;
  bytes: ArrayBuffer;
}

const PRESETS = new Set<PresetId>(["subtle", "moderate", "aggressive", "instrumental", "speedup"]);
let loaded: LoadedAudio | null = null;
let active: AbortController | null = null;
const objectUrls: string[] = [];

export function localDevHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]";
}

export function correlateChannels(left: Float32Array, right: Float32Array): Correlation {
  const frames = Math.min(left.length, right.length);
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  let leftMean = 0;
  let rightMean = 0;
  let maxAbs = 0;
  for (let i = 0; i < frames; i += 1) {
    leftMean += left[i];
    rightMean += right[i];
    maxAbs = Math.max(maxAbs, Math.abs(left[i] - right[i]));
  }
  leftMean /= Math.max(1, frames);
  rightMean /= Math.max(1, frames);
  for (let i = 0; i < frames; i += 1) {
    const a = left[i] - leftMean;
    const b = right[i] - rightMean;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  const denom = Math.sqrt(leftNorm) * Math.sqrt(rightNorm);
  return { corr: denom > 0 ? dot / denom : 0, maxAbs, frames, sampleRate: 0 };
}

function rememberUrl(bytes: ArrayBuffer, mimeType: string): string {
  const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
  objectUrls.push(url);
  return url;
}

function fileNameFromUrl(input: string): string {
  try {
    const url = new URL(input, location.href);
    const named = url.searchParams.get("path") ?? url.pathname;
    return decodeURIComponent(named.split("/").filter(Boolean).pop() || "audio");
  } catch {
    return input.split("/").filter(Boolean).pop() || "audio";
  }
}

function looksLikeHtml(bytes: ArrayBuffer, mimeType: string): boolean {
  if (mimeType.includes("text/html")) return true;
  const head = new TextDecoder().decode(bytes.slice(0, 32)).trimStart().toLowerCase();
  return head.startsWith("<!doctype") || head.startsWith("<html");
}

async function fetchBytes(url: string): Promise<{ bytes: ArrayBuffer; mimeType: string }> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not read ${url} (HTTP ${response.status}).`);
  const bytes = await response.arrayBuffer();
  const mimeType = response.headers.get("content-type") || "";
  if (looksLikeHtml(bytes, mimeType)) throw new Error(`No audio at ${url}.`);
  return { bytes, mimeType };
}

async function readInput(input: AudioInput, fileName?: string): Promise<LoadedAudio> {
  if (typeof input === "string") {
    const name = fileName || fileNameFromUrl(input);
    if (/^(https?:|blob:)/.test(input)) {
      const fetched = await fetchBytes(input);
      return { fileName: name, mimeType: fetched.mimeType, bytes: fetched.bytes };
    }
    if (input.startsWith("/")) {
      try {
        const fetched = await fetchBytes(input);
        return { fileName: name, mimeType: fetched.mimeType, bytes: fetched.bytes };
      } catch {
        const fetched = await fetchBytes(`/__onus/file?path=${encodeURIComponent(input)}`);
        return { fileName: name, mimeType: fetched.mimeType || "application/octet-stream", bytes: fetched.bytes };
      }
    }
    const fetched = await fetchBytes(input);
    return { fileName: name, mimeType: fetched.mimeType, bytes: fetched.bytes };
  }
  if (input instanceof Blob) {
    return {
      fileName: fileName || (input instanceof File ? input.name : "audio"),
      mimeType: input.type,
      bytes: await input.arrayBuffer(),
    };
  }
  const bytes = input instanceof Uint8Array ? input.slice().buffer : input.slice(0);
  if (!fileName) throw new Error("Pass a file name when loading raw audio bytes.");
  return { fileName, mimeType: "application/octet-stream", bytes };
}

async function sourceBytes(input?: AudioInput, fileName?: string): Promise<LoadedAudio> {
  if (input !== undefined) return readInput(input, fileName);
  if (!loaded) throw new Error("Load audio first with onus.load(pathOrUrl).");
  return loaded;
}

function beginJob(): AbortSignal {
  active?.abort();
  active = new AbortController();
  return active.signal;
}

async function statsFor(audio: LoadedAudio): Promise<AudioStats> {
  const decoded = await decodeAudio(audio.bytes.slice(0), audio.fileName);
  let peak = 0;
  let sum = 0;
  let count = 0;
  for (const channel of decoded.channels) {
    for (let i = 0; i < channel.length; i += 1) {
      const value = channel[i];
      peak = Math.max(peak, Math.abs(value));
      sum += value * value;
      count += 1;
    }
  }
  const frames = decoded.channels[0]?.length ?? 0;
  return {
    fileName: audio.fileName,
    sampleRate: decoded.sampleRate,
    channels: decoded.channels.length,
    frames,
    duration: decoded.sampleRate > 0 ? frames / decoded.sampleRate : 0,
    peak,
    rms: count > 0 ? Math.sqrt(sum / count) : 0,
  };
}

async function monoAt(audio: LoadedAudio, sampleRate: number): Promise<Float32Array> {
  const decoded = await decodeAudio(audio.bytes.slice(0), audio.fileName);
  const frames = decoded.channels[0]?.length ?? 0;
  const mono = new Float32Array(frames);
  for (const channel of decoded.channels) {
    for (let i = 0; i < frames; i += 1) mono[i] += channel[i] / decoded.channels.length;
  }
  if (decoded.sampleRate === sampleRate) return mono;
  const resampled = await resampleOffline([mono], decoded.sampleRate, sampleRate);
  return resampled[0] ?? mono;
}

export interface OnusApi {
  help(): string;
  load(input: AudioInput, fileName?: string): Promise<AudioStats>;
  clear(): void;
  source(): { fileName: string; mimeType: string; bytes: number } | null;
  abort(): void;
  inspect(input?: AudioInput, fileName?: string): Promise<AudioStats>;
  correlate(left: AudioInput, right: AudioInput, names?: { left?: string; right?: string }): Promise<Correlation>;
  anonymize(options?: { input?: AudioInput; fileName?: string; preset?: PresetId; settings?: Partial<Settings>; model?: DemucsModel }): Promise<{
    fileName: string;
    wav: ArrayBuffer;
    url: string;
    notes: string[];
    log: string[];
    stats: AudioStats;
  }>;
  split(options?: { input?: AudioInput; fileName?: string; layout?: StemLayout; model?: DemucsModel }): Promise<{
    note: string;
    stems: Array<{ id: string; label: string; fileName: string; wav: ArrayBuffer; url: string; stats: AudioStats }>;
  }>;
  pitch(semitones: number, options?: { input?: AudioInput; fileName?: string }): Promise<{
    fileName: string;
    wav: ArrayBuffer;
    url: string;
    sampleRate: number;
    duration: number;
    stats: AudioStats;
  }>;
  strip(options?: {
    input?: AudioInput;
    fileName?: string;
    preset?: NasunoPresetId;
    bypass?: boolean;
    params?: Partial<NasunoParams>;
    raw?: NasunoRawOverrides;
  }): Promise<{
    fileName: string;
    mime: string;
    bytes: ArrayBuffer;
    url: string;
    removed: string[];
    rewritten: boolean;
    stages: string[];
    settings: NasunoSettings;
    stats: AudioStats;
  }>;
  detect(options?: { input?: AudioInput; fileName?: string }): Promise<Awaited<ReturnType<typeof inspectAudio>>>;
  youtube(url: string): Promise<AudioStats & { title: string; fromCache: boolean; instance: string }>;
}

export function installDevApi(): OnusApi {
  const api: OnusApi = {
    help() {
      return [
        "Local ONUS API. Audio stays in this browser.",
        "onus.load('/path/to/track.mp3')",
        "onus.inspect()",
        "onus.split()",
        "onus.anonymize({ preset: 'moderate' })",
        "onus.pitch(-2)",
        "onus.strip({ preset: 'deepClean' })",
        "onus.detect()",
        "onus.youtube('https://www.youtube.com/watch?v=jNQXAC9IVRw')",
        "onus.correlate(left, right)",
        "onus.clear()",
      ].join("\n");
    },
    async load(input, fileName) {
      loaded = await readInput(input, fileName);
      return statsFor(loaded);
    },
    clear() {
      loaded = null;
      active?.abort();
      active = null;
      for (const url of objectUrls) URL.revokeObjectURL(url);
      objectUrls.length = 0;
    },
    source() {
      return loaded ? { fileName: loaded.fileName, mimeType: loaded.mimeType, bytes: loaded.bytes.byteLength } : null;
    },
    abort() {
      active?.abort();
      active = null;
    },
    async inspect(input, fileName) {
      return statsFor(await sourceBytes(input, fileName));
    },
    async correlate(left, right, names) {
      const leftAudio = await readInput(left, names?.left);
      const rightAudio = await readInput(right, names?.right);
      const leftDecoded = await decodeAudio(leftAudio.bytes.slice(0), leftAudio.fileName);
      const leftMono = await monoAt(leftAudio, leftDecoded.sampleRate);
      const rightMono = await monoAt(rightAudio, leftDecoded.sampleRate);
      const scored = correlateChannels(leftMono, rightMono);
      return { ...scored, sampleRate: leftDecoded.sampleRate };
    },
    async anonymize(options = {}) {
      const audio = await sourceBytes(options.input, options.fileName);
      const preset = options.preset && PRESETS.has(options.preset) ? options.preset : "moderate";
      const settings = { ...presetSettings(preset), ...options.settings };
      const result = await anonymize({
        fileName: audio.fileName,
        bytes: audio.bytes.slice(0),
        presetId: preset,
        settings,
        model: parseDemucsModel(options.model),
        signal: beginJob(),
        demucs: demucsCapability(),
      });
      return {
        fileName: result.fileName,
        wav: result.wav,
        url: rememberUrl(result.wav, "audio/wav"),
        notes: result.notes,
        log: result.log,
        stats: await statsFor({ fileName: result.fileName, mimeType: "audio/wav", bytes: result.wav }),
      };
    },
    async split(options = {}) {
      const audio = await sourceBytes(options.input, options.fileName);
      const result = await splitStems({
        fileName: audio.fileName,
        bytes: audio.bytes.slice(0),
        layout: options.layout === "pair" ? "pair" : "four",
        model: parseDemucsModel(options.model),
        signal: beginJob(),
      });
      const stems = [];
      for (const stem of result.stems) {
        stems.push({
          id: stem.id,
          label: stem.label,
          fileName: stem.fileName,
          wav: stem.wav,
          url: rememberUrl(stem.wav, "audio/wav"),
          stats: await statsFor({ fileName: stem.fileName, mimeType: "audio/wav", bytes: stem.wav }),
        });
      }
      return { note: result.note, stems };
    },
    async pitch(semitones, options = {}) {
      const audio = await sourceBytes(options.input, options.fileName);
      const result = await changePitch({
        fileName: audio.fileName,
        bytes: audio.bytes.slice(0),
        semitones: clampSemitones(semitones),
        signal: beginJob(),
      });
      return {
        ...result,
        url: rememberUrl(result.wav, "audio/wav"),
        stats: await statsFor({ fileName: result.fileName, mimeType: "audio/wav", bytes: result.wav }),
      };
    },
    async strip(options = {}) {
      const audio = await sourceBytes(options.input, options.fileName);
      const settings = resolveNasunoSettings({
        preset: options.preset,
        bypass: options.bypass,
        params: options.params,
        raw: options.raw,
      });
      const result = await stripAudio(audio.bytes.slice(0), audio.fileName, settings);
      return {
        fileName: result.fileName,
        mime: result.mime,
        bytes: result.bytes,
        url: rememberUrl(result.bytes, result.mime),
        removed: result.removed,
        rewritten: result.rewritten,
        stages: result.stages,
        settings: result.settings,
        stats: await statsFor({ fileName: result.fileName, mimeType: result.mime, bytes: result.bytes }),
      };
    },
    async detect(options = {}) {
      const audio = await sourceBytes(options.input, options.fileName);
      return inspectAudio(audio.bytes.slice(0), audio.fileName);
    },
    async youtube(url) {
      const audio = await downloadYoutubeAudio({ input: url, signal: beginJob() });
      loaded = {
        fileName: audio.fileName,
        mimeType: audio.mimeType || "audio/mp4",
        bytes: audio.bytes,
      };
      const stats = await statsFor(loaded);
      return { ...stats, title: audio.title, fromCache: audio.fromCache, instance: audio.instance };
    },
  };

  (globalThis as typeof globalThis & { onus: OnusApi }).onus = api;
  console.info("ONUS local API ready. Run onus.help().");
  return api;
}
