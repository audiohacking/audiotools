import { decodeAudio } from "./decode";
import { listFileMarks, stripMetadata, type StripResult } from "./metadata";
import { defaultNasunoSettings, resolveNasunoSettings, type NasunoSettings } from "./nasuno-controls";
import { nasunoStageLines, processNasuno } from "./nasuno";
import { encodeWav } from "./wav";

export type StripMode = "tags" | "signals";

export interface StripAudioResult extends StripResult {
  mode: StripMode;
  stages: string[];
  settings: NasunoSettings | null;
}

export async function stripAudio(
  fileBytes: ArrayBuffer,
  fileName: string,
  mode: StripMode = "signals",
  settings: NasunoSettings = defaultNasunoSettings(),
): Promise<StripAudioResult> {
  if (mode === "tags") {
    const cleaned = await stripMetadata(fileBytes.slice(0), fileName);
    return { ...cleaned, mode, stages: [], settings: null };
  }

  const resolved = resolveNasunoSettings(settings);
  const marks = listFileMarks(fileBytes, fileName);
  const decoded = await decodeAudio(fileBytes.slice(0), fileName);
  const processed = await processNasuno(decoded.channels, decoded.sampleRate, resolved);
  const stem = fileName.replace(/\.[^/.]+$/, "").replace(/[\\/]/g, "") || "audio";
  return {
    bytes: encodeWav(processed.channels, processed.sampleRate),
    fileName: `${stem}_clean.wav`,
    mime: "audio/wav",
    removed: marks.tags,
    rewritten: true,
    mode,
    stages: nasunoStageLines(resolved, processed.sampleRate),
    settings: resolved,
  };
}
