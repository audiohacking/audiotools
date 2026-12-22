import { describe, expect, it } from "vitest";
import { clampSemitones, pitchFileName } from "../src/audio/pitch";

describe("pitch change", () => {
  it("clamps semitones to half steps within an octave", () => {
    expect(clampSemitones(-20)).toBe(-12);
    expect(clampSemitones(1.24)).toBe(1);
    expect(clampSemitones(1.26)).toBe(1.5);
    expect(clampSemitones(Number.NaN)).toBe(0);
  });

  it("names the download from the shift", () => {
    expect(pitchFileName("Night Drive.wav", -2)).toBe("night_drive_pitch_down_2.wav");
    expect(pitchFileName("Night Drive.wav", 1.5)).toBe("night_drive_pitch_up_1_5.wav");
  });
});
