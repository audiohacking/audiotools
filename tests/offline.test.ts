import { describe, expect, it } from "vitest";
import { offlineWorkerUrl } from "../src/offline";

describe("offlineWorkerUrl", () => {
  it("keeps the worker under the Pages base", () => {
    expect(offlineWorkerUrl("/audiotools/", "https://audiohacking.github.io")).toBe(
      "https://audiohacking.github.io/audiotools/sw.js",
    );
  });

  it("keeps the worker at the local root", () => {
    expect(offlineWorkerUrl("/", "http://127.0.0.1:4173")).toBe("http://127.0.0.1:4173/sw.js");
  });
});
