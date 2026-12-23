import { decodeAudio } from "./decode";
import { encodeWav } from "./wav";
import init, { detect, last_sanitize_report, sanitize } from "../wasm/polez/polez.js";
import wasmUrl from "../wasm/polez/polez_bg.wasm?url";

export type CleanMode = "standard" | "preserving" | "aggressive";

export interface PolezDetectReport {
  watermark: {
    detected: Array<{ method: string; confidence: number; description: string; reliability: string }>;
    method_results: Record<string, { detected: boolean; confidence: number; details: string[]; reliability: string }>;
    overall_confidence: number;
    watermark_count: number;
  };
  ai: {
    detection_probability: number;
    confidence: number;
    verdict: string;
    validated: boolean;
    signals: Record<string, number>;
  };
  statistical: {
    ai_probability: number;
    human_confidence: number;
    anomalies: Array<{ anomaly_type?: string; description?: string; severity?: string }>;
    validated: boolean;
  };
  metadata: {
    tags: Array<{ tag_type: string; key: string; value: string; suspicious: boolean }>;
    suspicious_chunks: Array<{ description: string; offset: number }>;
    anomalies: string[];
  };
}

export interface PolezCleanReport {
  channels: number;
  sample_rate: number;
  frames: number;
  patterns_found: number;
  patterns_suppressed: number;
  quality_loss: number;
  mode: string;
  paranoid: boolean;
}

export interface PolezCleanResult {
  bytes: ArrayBuffer;
  fileName: string;
  report: PolezCleanReport;
}

let ready: Promise<void> | null = null;

export function loadPolez(): Promise<void> {
  ready ??= init({ module_or_path: wasmUrl }).then(() => undefined);
  return ready;
}

export async function decodeForPolez(fileBytes: ArrayBuffer, fileName: string) {
  const decoded = await decodeAudio(fileBytes, fileName);
  return {
    pcm: interleave(decoded.channels),
    channels: decoded.channels.length,
    sampleRate: decoded.sampleRate,
  };
}

export async function detectPcm(
  pcm: Float32Array,
  channels: number,
  sampleRate: number,
  fileBytes: ArrayBuffer,
): Promise<PolezDetectReport> {
  await loadPolez();
  const json = detect(pcm, channels, sampleRate, new Uint8Array(fileBytes));
  return JSON.parse(json) as PolezDetectReport;
}

export async function cleanPcm(
  pcm: Float32Array,
  channels: number,
  sampleRate: number,
  fileName: string,
  mode: CleanMode,
  paranoid: boolean,
): Promise<PolezCleanResult> {
  await loadPolez();
  const cleaned = sanitize(pcm, channels, sampleRate, mode, paranoid);
  const report = JSON.parse(last_sanitize_report()) as PolezCleanReport;
  return {
    bytes: encodeWav(splitChannels(cleaned, channels), sampleRate),
    fileName: cleanedName(fileName),
    report,
  };
}

export async function detectAudio(fileBytes: ArrayBuffer, fileName: string): Promise<PolezDetectReport> {
  const decoded = await decodeForPolez(fileBytes, fileName);
  return detectPcm(decoded.pcm, decoded.channels, decoded.sampleRate, fileBytes);
}

export async function cleanAudio(
  fileBytes: ArrayBuffer,
  fileName: string,
  mode: CleanMode,
  paranoid: boolean,
): Promise<PolezCleanResult> {
  const decoded = await decodeForPolez(fileBytes, fileName);
  return cleanPcm(decoded.pcm, decoded.channels, decoded.sampleRate, fileName, mode, paranoid);
}

export function detectNotes(report: PolezDetectReport): string[] {
  const notes: string[] = [];
  notes.push(
    `Watermark confidence ${percent(report.watermark.overall_confidence)} · ${report.watermark.watermark_count} method${report.watermark.watermark_count === 1 ? "" : "s"} flagged`,
  );
  for (const hit of report.watermark.detected) {
    const detail = hit.description || hit.method;
    notes.push(`${labelMethod(hit.method)}: ${detail} (${percent(hit.confidence)}, ${hit.reliability})`);
  }
  notes.push(`AI watermark heuristic: ${report.ai.verdict} (${percent(report.ai.detection_probability)}, experimental)`);
  notes.push(`Statistical AI heuristic: ${percent(report.statistical.ai_probability)} (experimental)`);
  for (const anomaly of report.statistical.anomalies.slice(0, 6)) {
    notes.push(anomaly.description || anomaly.anomaly_type || "Statistical anomaly");
  }
  const suspiciousTags = report.metadata.tags.filter((tag) => tag.suspicious);
  for (const tag of suspiciousTags.slice(0, 8)) {
    notes.push(`Suspicious tag ${tag.key}: ${trimValue(tag.value)}`);
  }
  const markers = summarizeMarkers(report.metadata.suspicious_chunks);
  for (const marker of markers) notes.push(marker);
  for (const anomaly of report.metadata.anomalies.slice(0, 4)) notes.push(anomaly);
  if (report.metadata.tags.length && suspiciousTags.length === 0) {
    notes.push(`${report.metadata.tags.length} metadata tag${report.metadata.tags.length === 1 ? "" : "s"} found`);
  }
  return notes;
}

export function cleanNotes(report: PolezCleanReport): string[] {
  return [
    `Mode ${report.mode}${report.paranoid ? " · paranoid" : ""}`,
    `Patterns found ${report.patterns_found}, suppressed ${report.patterns_suppressed}`,
    `Estimated quality change ${report.quality_loss.toFixed(2)}%`,
    "Saved as a metadata-free WAV after cleaning.",
  ];
}

function interleave(channels: Float32Array[]): Float32Array {
  const frames = channels[0]?.length ?? 0;
  const pcm = new Float32Array(frames * channels.length);
  for (let frame = 0; frame < frames; frame += 1) {
    for (let channel = 0; channel < channels.length; channel += 1) {
      pcm[frame * channels.length + channel] = channels[channel][frame] ?? 0;
    }
  }
  return pcm;
}

function splitChannels(pcm: Float32Array, channelCount: number): Float32Array[] {
  const frames = Math.floor(pcm.length / channelCount);
  return Array.from({ length: channelCount }, (_, channel) => {
    const data = new Float32Array(frames);
    for (let frame = 0; frame < frames; frame += 1) data[frame] = pcm[frame * channelCount + channel] ?? 0;
    return data;
  });
}

function cleanedName(fileName: string): string {
  const stem = fileName.replace(/\.[^/.]+$/, "").replace(/[\\/]/g, "") || "audio";
  return `${stem}_stripped.wav`;
}

function percent(value: number): string {
  return `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%`;
}

function labelMethod(method: string): string {
  return method.replace(/_/g, " ");
}

function trimValue(value: string): string {
  const compact = value.replace(/^"|"$/g, "").trim();
  return compact.length > 80 ? `${compact.slice(0, 77)}…` : compact;
}

function summarizeMarkers(chunks: Array<{ description: string; offset: number }>): string[] {
  const counts = new Map<string, number>();
  for (const chunk of chunks) counts.set(chunk.description, (counts.get(chunk.description) ?? 0) + 1);
  return [...counts.entries()].map(([description, count]) =>
    count === 1 ? description : `${description} · ${count} hits`,
  );
}
