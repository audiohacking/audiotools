import { describe, expect, it } from "vitest";
import { correlateChannels, localDevHost } from "../src/dev-api";

describe("local dev api", () => {
  it("enables the API only on loopback hosts", () => {
    expect(localDevHost("localhost")).toBe(true);
    expect(localDevHost("127.0.0.1")).toBe(true);
    expect(localDevHost("audiohacking.github.io")).toBe(false);
  });

  it("scores identical channels as fully correlated", () => {
    const samples = Float32Array.from([0.1, -0.4, 0.2, 0.8, -0.3]);
    const scored = correlateChannels(samples, samples.slice());
    expect(scored.corr).toBeCloseTo(1);
    expect(scored.maxAbs).toBe(0);
    expect(scored.frames).toBe(5);
  });
});
