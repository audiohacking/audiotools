import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractFakeprint, fakeprintLines, FAKEPRINT_BINS, FAKEPRINT_SHA256 } from "../src/audio/fakeprint";

describe("vocoder fakeprint", () => {
  it("matches the reference spectrum residue on a fixed 16 kHz signal", () => {
    const bytes = readFileSync(new URL("./fixtures/fakeprint-16k.f32", import.meta.url));
    const samples = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    const fakeprint = extractFakeprint(samples);
    const sum = fakeprint.reduce((total, value) => total + value, 0);
    expect(fakeprint).toHaveLength(FAKEPRINT_BINS);
    expect(sum).toBeCloseTo(96.2961654663086, 3);
    expect(fakeprint[100]).toBeGreaterThanOrEqual(0);
    expect(Math.max(...fakeprint)).toBeCloseTo(1, 5);
  });

  it("ships the verified ONNX weights", () => {
    const model = readFileSync(new URL("../public/ai_music_detector.onnx", import.meta.url));
    expect(model.byteLength).toBe(14795);
    expect(createHash("sha256").update(model).digest("hex")).toBe(FAKEPRINT_SHA256);
  });

  it("describes a flagged score in plain language", () => {
    const lines = fakeprintLines({
      probability: 0.998,
      threshold: 0.5,
      flagged: true,
      seconds: 12,
      sampleRate: 16000,
    });
    expect(lines[0]).toContain("100%");
    expect(lines[0]).toContain("flagged");
    expect(lines.some((line) => line.includes("not proof"))).toBe(true);
  });
});
