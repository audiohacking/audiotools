import { decodeAudio } from "./decode";
import { parseDemucsModel, separateSources, sumStemChannels, type DemucsModel, type StemName } from "./demucs";
import { encodeWav } from "./wav";

export type StemLayout = "four" | "pair";

export interface SplitProgress {
  message: string;
  fraction: number;
}

export interface SplitStem {
  id: string;
  label: string;
  fileName: string;
  wav: ArrayBuffer;
}

export interface SplitResult {
  stems: SplitStem[];
  note: string;
}

const STEM_LABELS: Record<StemName | "instrumental", string> = {
  drums: "Drums",
  bass: "Bass",
  other: "Other",
  vocals: "Vocals",
  instrumental: "Instrumental",
};

export function stemFileName(sourceName: string, stem: string): string {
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
  return `${base}_${stem}.wav`;
}

export async function splitStems(request: {
  fileName: string;
  bytes: ArrayBuffer;
  layout: StemLayout;
  model?: DemucsModel;
  signal?: AbortSignal;
  onProgress?: (progress: SplitProgress) => void;
}): Promise<SplitResult> {
  const report = (message: string, fraction: number) => request.onProgress?.({ message, fraction });
  throwIfAborted(request.signal);
  report("Decoding", 0.02);
  const decoded = await decodeAudio(request.bytes, request.fileName);
  throwIfAborted(request.signal);
  const separated = await separateSources(decoded.channels, decoded.sampleRate, {
    signal: request.signal,
    model: parseDemucsModel(request.model),
    yieldFrame: () => new Promise((resolve) => setTimeout(resolve, 0)),
    onModelProgress: (loaded, total) => {
      const sub = total > 0 ? loaded / total : 0;
      report(
        `Loading separation model · ${(loaded / 1048576).toFixed(0)}/${(total / 1048576).toFixed(0)} MiB`,
        0.05 + sub * 0.3,
      );
    },
    onChunkProgress: (chunk, count) => {
      report(`Separating stems · chunk ${chunk}/${count}`, 0.35 + (count > 0 ? chunk / count : 0) * 0.6);
    },
  });
  throwIfAborted(request.signal);
  report("Writing stems", 0.97);
  const stems =
    request.layout === "pair"
      ? [
          packStem(request.fileName, "vocals", separated.stems.vocals, separated.sampleRate),
          packStem(
            request.fileName,
            "instrumental",
            sumStemChannels([separated.stems.drums, separated.stems.bass, separated.stems.other]),
            separated.sampleRate,
          ),
        ]
      : (["drums", "bass", "other", "vocals"] as const).map((name) =>
          packStem(request.fileName, name, separated.stems[name], separated.sampleRate),
        );
  report("Stems ready", 1);
  return {
    stems,
    note: "Each stem is a 44.1 kHz stereo WAV with no metadata.",
  };
}

function packStem(fileName: string, id: StemName | "instrumental", channels: Float32Array[], sampleRate: number): SplitStem {
  return {
    id,
    label: STEM_LABELS[id],
    fileName: stemFileName(fileName, id),
    wav: encodeWav(channels, sampleRate),
  };
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
}
