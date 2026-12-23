import { decodeAudio } from "./decode";
import { listFileMarks } from "./metadata";
import { defaultNasunoSettings, resolveNasunoSettings, type NasunoSettings } from "./nasuno-controls";
import { nasunoStageLines, processNasuno } from "./nasuno";
import { encodeWav } from "./wav";

export interface StripAudioResult {
  bytes: ArrayBuffer;
  fileName: string;
  mime: string;
  removed: string[];
  rewritten: boolean;
  stages: string[];
  settings: NasunoSettings;
}

export async function stripAudio(
  fileBytes: ArrayBuffer,
  fileName: string,
  settings: NasunoSettings = defaultNasunoSettings(),
): Promise<StripAudioResult> {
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
    stages: nasunoStageLines(resolved, processed.sampleRate),
    settings: resolved,
  };
}
