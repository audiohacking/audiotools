import { decodeAudio } from "./decode";
import { inspectAudio, inspectStatus } from "./inspect";
import { resolveNasunoSettings, type NasunoSettings } from "./nasuno-controls";
import { stripAudio } from "./strip";
import { encodeWav } from "./wav";
import { readZip, writeZip, type ZipEntry } from "./zip";

/** Shared strip default that cleared fakeprint on the full mix and on keyboard, vocals, and backing vocals. */
export const BATCH_SETTINGS: NasunoSettings = resolveNasunoSettings({
  preset: "standardEvasion",
  raw: { "hash_disrupt.base_cents": 2 },
});

export type StemStripType = "percussion" | "bass" | "drums" | "keyboard" | "vocals" | "backing" | "other";

export interface StemStripDefault {
  type: StemStripType;
  settings: NasunoSettings;
  noise: number | null;
}

/** Measured defaults. Every type uses Standard and Hash wow 2 cents. Percussion, bass, and drums also get a quiet noise floor. */
export const STEM_STRIP_DEFAULTS: Record<StemStripType, StemStripDefault> = {
  percussion: { type: "percussion", settings: BATCH_SETTINGS, noise: 0.0002 },
  bass: { type: "bass", settings: BATCH_SETTINGS, noise: 0.0005 },
  drums: { type: "drums", settings: BATCH_SETTINGS, noise: 0.0001 },
  keyboard: { type: "keyboard", settings: BATCH_SETTINGS, noise: null },
  vocals: { type: "vocals", settings: BATCH_SETTINGS, noise: null },
  backing: { type: "backing", settings: BATCH_SETTINGS, noise: null },
  other: { type: "other", settings: BATCH_SETTINGS, noise: null },
};

export interface BatchItem {
  source: string;
  output: string;
  before: string;
  after: string;
  error?: string;
}

export interface BatchTrack {
  name: string;
  bytes: ArrayBuffer;
}

export interface BatchResult {
  zip: ArrayBuffer;
  report: string;
  items: BatchItem[];
  tracks: BatchTrack[];
}

export function stemStripType(name: string): StemStripType {
  const label = name.toLowerCase();
  if (label.includes("percussion")) return "percussion";
  if (label.includes("bass")) return "bass";
  if (label.includes("drum")) return "drums";
  if (label.includes("backing")) return "backing";
  if (label.includes("vocal")) return "vocals";
  if (label.includes("keyboard") || label.includes("keys")) return "keyboard";
  return "other";
}

export function stemStripDefault(name: string): StemStripDefault {
  return STEM_STRIP_DEFAULTS[stemStripType(name)];
}

export function stemNoiseLevel(name: string): number | null {
  return stemStripDefault(name).noise;
}

const STEM_EXTENSIONS = new Set(["mp3", "wav"]);

export function batchStemEntries(entries: ZipEntry[]): ZipEntry[] {
  return entries.filter((entry) => isStemPath(entry.name));
}

export async function processBatch(
  zipBytes: ArrayBuffer,
  onProgress: (message: string) => void,
): Promise<BatchResult> {
  onProgress("Reading ZIP…");
  const stems = batchStemEntries(await readZip(zipBytes));
  if (stems.length === 0) throw new Error("This ZIP has no MP3 or WAV stems.");

  const output: ZipEntry[] = [];
  const items: BatchItem[] = [];
  const tracks: BatchTrack[] = [];
  const used = new Set<string>();

  for (let index = 0; index < stems.length; index += 1) {
    const stem = stems[index];
    const label = `${index + 1} of ${stems.length}`;
    const outputName = uniqueName(outputPath(stem.name), used);
    try {
      onProgress(`Detecting ${stem.name} · ${label}`);
      const source = copyBuffer(stem.bytes);
      const before = await inspectAudio(source.slice(0), fileName(stem.name));
      onProgress(`Stripping ${stem.name} · ${label}`);
      const profile = stemStripDefault(stem.name);
      const cleaned = await stripAudio(source.slice(0), fileName(stem.name), profile.settings);
      const finished = await finishStemAudio(cleaned.bytes, cleaned.fileName, profile.noise);
      onProgress(`Detecting stripped ${stem.name} · ${label}`);
      const after = await inspectAudio(finished.slice(0), cleaned.fileName);
      output.push({ name: outputName, bytes: new Uint8Array(finished) });
      tracks.push({ name: outputName, bytes: finished });
      items.push({
        source: stem.name,
        output: outputName,
        before: inspectStatus(before),
        after: inspectStatus(after),
      });
    } catch (error) {
      items.push({
        source: stem.name,
        output: outputName,
        before: "",
        after: "",
        error: error instanceof Error ? error.message : "Could not strip this stem.",
      });
    }
  }

  const report = batchReport(items);
  output.push({ name: "detection-report.txt", bytes: new TextEncoder().encode(report) });
  onProgress("Writing ZIP…");
  return { zip: await writeZip(output), report, items, tracks };
}

export function batchReport(items: BatchItem[]): string {
  const lines = [
    "ONUS Tools strip",
    "Settings: Standard, Hash wow 2 cents",
    "Percussion noise floor 0.0002. Bass noise floor 0.0005. Drums noise floor 0.0001.",
    "",
  ];
  for (const item of items) {
    lines.push(item.source);
    if (item.error) {
      lines.push(`Failed: ${item.error}`);
    } else {
      lines.push(`Output: ${item.output}`);
      lines.push(`Before: ${item.before}`);
      lines.push(`After: ${item.after}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

function isStemPath(name: string): boolean {
  const parts = name.split("/").filter(Boolean);
  if (parts.some((part) => part === ".." || part.startsWith("."))) return false;
  if (parts[0] === "__MACOSX") return false;
  const base = parts[parts.length - 1] ?? "";
  const extension = base.split(".").pop()?.toLowerCase() ?? "";
  return STEM_EXTENSIONS.has(extension);
}

function outputPath(name: string): string {
  return name.replace(/\.[^/.]+$/, "") + ".wav";
}

function uniqueName(name: string, used: Set<string>): string {
  if (!used.has(name)) {
    used.add(name);
    return name;
  }
  const stem = name.replace(/\.wav$/i, "");
  let index = 2;
  let next = `${stem}-${index}.wav`;
  while (used.has(next)) {
    index += 1;
    next = `${stem}-${index}.wav`;
  }
  used.add(next);
  return next;
}

function fileName(path: string): string {
  return path.split("/").pop() || path;
}

function copyBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer as ArrayBuffer;
}

export async function finishStemAudio(bytes: ArrayBuffer, fileName: string, level: number | null): Promise<ArrayBuffer> {
  if (level == null) return bytes;
  return addNoiseFloor(bytes, fileName, level);
}

async function addNoiseFloor(bytes: ArrayBuffer, fileName: string, level: number): Promise<ArrayBuffer> {
  const decoded = await decodeAudio(bytes.slice(0), fileName);
  const channels = decoded.channels.map((channel, channelIndex) => {
    const out = new Float32Array(channel.length);
    let seed = (0x9e3779b9 ^ (channelIndex + 1) * 0x85ebca6b) >>> 0;
    for (let index = 0; index < channel.length; index += 1) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      out[index] = channel[index] + ((seed / 0xffffffff) * 2 - 1) * level;
    }
    return out;
  });
  return encodeWav(channels, decoded.sampleRate);
}
