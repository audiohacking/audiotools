import { describe, expect, it } from "vitest";
import {
  DEMUCS_CHUNK,
  DEMUCS_FT_BYTES,
  DEMUCS_FT_FILES,
  DEMUCS_OVERLAP,
  parseDemucsModel,
  sumStemChannels,
  transitionWindow,
} from "../src/audio/demucs";
import { stemFileName } from "../src/audio/split";

describe("stem split", () => {
  it("names each stem from the source file", () => {
    expect(stemFileName("Night Drive.mp3", "vocals")).toBe("night_drive_vocals.wav");
    expect(stemFileName("???.wav", "drums")).toBe("track_drums.wav");
  });

  it("keeps the standard model unless fine-tuned is requested", () => {
    expect(parseDemucsModel(undefined)).toBe("htdemucs");
    expect(parseDemucsModel("htdemucs_ft")).toBe("htdemucs_ft");
    expect(DEMUCS_FT_FILES).toHaveLength(4);
    expect(DEMUCS_FT_BYTES).toBe(662450544);
  });

  it("uses a quarter-chunk triangular overlap for Demucs", () => {
    expect(DEMUCS_OVERLAP).toBe(Math.floor(DEMUCS_CHUNK / 4));
    const window = transitionWindow(8, 3);
    expect(Array.from(window)).toEqual([0, 0.5, 1, 1, 1, 1, 0.5, 0]);
  });

  it("adds the non-vocal stems back into one instrumental", () => {
    const drums = [Float32Array.from([0.1, -0.2]), Float32Array.from([0.3, 0.4])];
    const bass = [Float32Array.from([0.05, 0.05]), Float32Array.from([-0.1, 0])];
    const other = [Float32Array.from([0.2, 0.1]), Float32Array.from([0, -0.2])];
    const mixed = sumStemChannels([drums, bass, other]);
    expect(mixed[0][0]).toBeCloseTo(0.35);
    expect(mixed[0][1]).toBeCloseTo(-0.05);
    expect(mixed[1][0]).toBeCloseTo(0.2);
    expect(mixed[1][1]).toBeCloseTo(0.2);
  });
});
