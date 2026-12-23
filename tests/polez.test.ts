import { describe, expect, it } from "vitest";
import { cleanNotes, detectNotes, type PolezDetectReport } from "../src/audio/polez";

const report: PolezDetectReport = {
  watermark: {
    detected: [
      {
        method: "spread_spectrum",
        confidence: 0.72,
        description: "Peak near 18 kHz",
        reliability: "heuristic",
      },
    ],
    method_results: {},
    overall_confidence: 0.72,
    watermark_count: 1,
  },
  ai: {
    detection_probability: 0.2,
    confidence: 0.4,
    verdict: "unlikely",
    validated: false,
    signals: {},
  },
  statistical: {
    ai_probability: 0.31,
    human_confidence: 0.69,
    anomalies: [{ description: "Low entropy" }],
    validated: false,
  },
  metadata: {
    tags: [{ tag_type: "Id3v2", key: "TIT2", value: "Hello", suspicious: false }],
    suspicious_chunks: [
      { description: "ID3 tag header", offset: 0 },
      { description: "ID3 tag header", offset: 40 },
    ],
    anomalies: [],
  },
};

describe("polez notes", () => {
  it("summarizes detections, experimental scores, and repeated markers", () => {
    const notes = detectNotes(report);
    expect(notes.some((line) => line.includes("72%"))).toBe(true);
    expect(notes.some((line) => line.includes("spread spectrum"))).toBe(true);
    expect(notes.some((line) => line.includes("experimental"))).toBe(true);
    expect(notes.some((line) => line.includes("ID3 tag header · 2 hits"))).toBe(true);
  });

  it("describes a clean pass", () => {
    const notes = cleanNotes({
      channels: 2,
      sample_rate: 44100,
      frames: 100,
      patterns_found: 3,
      patterns_suppressed: 3,
      quality_loss: 1.25,
      mode: "standard",
      paranoid: true,
    });
    expect(notes[0]).toContain("paranoid");
    expect(notes[1]).toContain("3");
    expect(notes[2]).toContain("1.25%");
  });
});
