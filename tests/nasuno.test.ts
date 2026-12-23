import { describe, expect, it } from "vitest";
import { clampHz, makeStatCurve, makeTextureCurve, nasunoStageLines } from "../src/audio/nasuno";
import {
  NASUNO_DEFAULTS,
  NASUNO_KNOBS,
  NASUNO_PRESETS,
  NASUNO_RAW_CONTROLS,
  clampNasunoParams,
  defaultNasunoSettings,
  nasunoSettingsFromPreset,
} from "../src/audio/nasuno-controls";

describe("nasuno studio export", () => {
  it("keeps the published default knob values", () => {
    expect(NASUNO_DEFAULTS.carrierErase).toBe(50);
    expect(NASUNO_DEFAULTS.strideRemove).toBe(35);
    expect(NASUNO_DEFAULTS.stegoStrip).toBe(45);
    expect(NASUNO_DEFAULTS.spectralBlend).toBe(40);
    expect(NASUNO_DEFAULTS.hashBreak).toBe(30);
    expect(NASUNO_DEFAULTS.bandwidthHeal).toBe(0.25);
    expect(NASUNO_DEFAULTS.qualityGate).toBe(3);
  });

  it("leaves a zero-amount stat curve near unity", () => {
    const curve = makeStatCurve(0);
    expect(curve[0]).toBeCloseTo(-1);
    expect(curve[1024]).toBeCloseTo(0, 2);
    expect(curve[2047]).toBeGreaterThan(0.99);
  });

  it("builds a bounded texture curve", () => {
    const curve = makeTextureCurve(0.35);
    expect(curve.length).toBe(2048);
    expect(Math.max(...curve)).toBeLessThanOrEqual(1);
    expect(Math.min(...curve)).toBeGreaterThanOrEqual(-1);
  });

  it("keeps filter frequencies under the Nyquist ceiling", () => {
    expect(clampHz(19500, 44100)).toBe(19500);
    expect(clampHz(19500, 32000)).toBeCloseTo(14400);
  });

  it("reports the ultrasonic notches and spectral blend cuts", () => {
    const lines = nasunoStageLines(defaultNasunoSettings(), 44100);
    expect(lines.some((line) => line.includes("19500 Hz"))).toBe(true);
    expect(lines.some((line) => line.includes("Spectral blend"))).toBe(true);
    expect(lines.some((line) => line.includes("NaSuno"))).toBe(false);
  });

  it("keeps every published studio knob and live raw control locally", () => {
    expect(NASUNO_KNOBS).toHaveLength(14);
    expect(NASUNO_RAW_CONTROLS).toHaveLength(15);
    expect(NASUNO_PRESETS.standardEvasion.params).toEqual(NASUNO_DEFAULTS);
    expect(nasunoSettingsFromPreset("off").bypass).toBe(true);
    expect(nasunoSettingsFromPreset("fullScrub").params.carrierErase).toBe(95);
  });

  it("clamps knob values to the published ranges", () => {
    const clamped = clampNasunoParams({ carrierErase: 140, bandwidthHeal: -20, outputGain: 20 });
    expect(clamped.carrierErase).toBe(100);
    expect(clamped.bandwidthHeal).toBe(-6);
    expect(clamped.outputGain).toBe(6);
  });
});
