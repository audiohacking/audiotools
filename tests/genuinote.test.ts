import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  cropStarts,
  genuinoteLines,
  genuinoteScore,
  genuinoteVerdict,
  GENUINOTE_CLIP,
  GENUINOTE_SHA256,
} from "../src/audio/genuinote";
import { inspectCompare, inspectSections, inspectStatus, type InspectResult } from "../src/audio/inspect";
import { listFileMarks } from "../src/audio/metadata";

describe("genuinote scoring", () => {
  it("spreads four clips across the middle of a long song", () => {
    const samples = GENUINOTE_CLIP * 8;
    const starts = cropStarts(samples);
    expect(starts).toHaveLength(4);
    expect(starts[0]).toBe(Math.trunc(0.1 * samples));
    expect(starts[3]).toBe(Math.trunc(0.9 * samples) - GENUINOTE_CLIP);
    expect(starts[1]).toBeGreaterThan(starts[0]);
    expect(starts[2]).toBeGreaterThan(starts[1]);
  });

  it("refuses audio shorter than one clip", () => {
    expect(cropStarts(GENUINOTE_CLIP - 1)).toEqual([]);
  });

  it("maps the published thresholds onto the 0-100 score", () => {
    expect(genuinoteScore(0.151611328125)).toBe(50);
    expect(genuinoteScore(1.744140625)).toBe(75);
    expect(genuinoteVerdict(1.744140625)).toBe("possible_ai");
    expect(genuinoteVerdict(1.744140626)).toBe("likely_ai");
    expect(genuinoteVerdict(0.151611328125)).toBe("likely_human");
  });

  it("ships the verified ONNX weights", () => {
    const model = readFileSync(new URL("../public/genuinote.onnx", import.meta.url));
    expect(model.byteLength).toBe(11731883);
    expect(createHash("sha256").update(model).digest("hex")).toBe(GENUINOTE_SHA256);
  });

  it("says when a file is too short", () => {
    const lines = genuinoteLines({
      verdict: "too_short",
      score: null,
      logit: null,
      clips: [],
      seconds: 7.9,
      sampleRate: 32000,
      flagged: false,
    });
    expect(lines[0]).toContain("10 seconds");
  });
});

describe("detection report", () => {
  const result = (score: number, tags: string[]): InspectResult => ({
    fakeprint: { probability: score / 100, threshold: 0.5, flagged: score >= 50, seconds: 12, sampleRate: 16000 },
    genuinote: {
      verdict: score >= 75 ? "likely_ai" : "likely_human",
      score,
      logit: score >= 75 ? 2 : -1,
      clips: [1, 1, 1, 1],
      seconds: 12,
      sampleRate: 32000,
      flagged: score >= 50,
    },
    marks: { tags, markers: [] },
  });

  it("lists both scores and the tags", () => {
    const sections = inspectSections(result(90, ["ID3 title: Hello"]));
    expect(sections.map((section) => section.title)).toEqual(["AI music", "Genuinote", "Tags", "File markers"]);
    expect(inspectStatus(result(90, []))).toContain("Genuinote 90");
  });

  it("pairs before and after scores and removed tags", () => {
    const sections = inspectCompare(result(90, ["ID3 title: Hello"]), result(41, []));
    const genuinote = sections.find((section) => section.title === "Genuinote");
    const tags = sections.find((section) => section.title === "Tags");
    const fakeprint = sections.find((section) => section.title === "AI music");
    expect(genuinote?.rows.some((row) => row.changed && row.before.includes("Genuinote score 90") && row.after.includes("Genuinote score 41"))).toBe(true);
    expect(tags?.rows.some((row) => row.changed && row.before === "ID3 title: Hello" && row.after === "No metadata tags found")).toBe(true);
    expect(fakeprint?.rows.some((row) => !row.changed && row.before.includes("Threshold 50%"))).toBe(true);
  });

  it("finds a Suno name marker without treating audio as Udio", () => {
    const bytes = new TextEncoder().encode("xxSuno track audioyy");
    const marks = listFileMarks(bytes.buffer, "clip.bin");
    expect(marks.markers).toEqual(["Suno name marker"]);
  });
});
