import { decodeAudio } from "./decode";
import { pitchShift } from "./dsp";
import { encodeWav } from "./wav";

export interface PitchProgress {
  message: string;
  fraction: number;
}

export interface PitchResult {
  wav: ArrayBuffer;
  fileName: string;
  sampleRate: number;
  duration: number;
}

export function clampSemitones(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(12, Math.max(-12, Math.round(value * 2) / 2));
}

export function pitchFileName(sourceName: string, semitones: number): string {
  const base =
    sourceName
      .replace(/\.[^/.]+$/, "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[-_.\s]+/g, "_")
      .replace(/[^a-zA-Z0-9_]/g, "")
      .replace(/_+/g, "_")
      .replace(/^_|_$/g, "")
      .toLowerCase() || "track";
  const shift = clampSemitones(semitones);
  const tag = shift > 0 ? `up_${String(shift).replace(".", "_")}` : shift < 0 ? `down_${String(Math.abs(shift)).replace(".", "_")}` : "same";
  return `${base}_pitch_${tag}.wav`;
}

export async function changePitch(request: {
  fileName: string;
  bytes: ArrayBuffer;
  semitones: number;
  signal?: AbortSignal;
  onProgress?: (progress: PitchProgress) => void;
}): Promise<PitchResult> {
  const semitones = clampSemitones(request.semitones);
  const report = (message: string, fraction: number) => request.onProgress?.({ message, fraction });
  throwIfAborted(request.signal);
  report("Decoding", 0.05);
  const decoded = await decodeAudio(request.bytes, request.fileName);
  const shifted: Float32Array[] = [];
  for (let channel = 0; channel < decoded.channels.length; channel += 1) {
    throwIfAborted(request.signal);
    report(`Shifting pitch · channel ${channel + 1}/${decoded.channels.length}`, 0.1 + (channel / decoded.channels.length) * 0.8);
    shifted.push(pitchShift(decoded.channels[channel], semitones));
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throwIfAborted(request.signal);
  report("Writing WAV", 0.95);
  const frames = shifted[0]?.length ?? 0;
  return {
    wav: encodeWav(shifted, decoded.sampleRate),
    fileName: pitchFileName(request.fileName, semitones),
    sampleRate: decoded.sampleRate,
    duration: decoded.sampleRate > 0 ? frames / decoded.sampleRate : 0,
  };
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
}
