import { describe, expect, it } from "vitest";
import { failureMessage, parseYoutubeId, pickAudioFormat, youtubeFileName } from "../src/audio/youtube";

describe("youtube download helpers", () => {
  it("reads video ids from common YouTube links", () => {
    expect(parseYoutubeId("https://www.youtube.com/watch?v=jNQXAC9IVRw")).toBe("jNQXAC9IVRw");
    expect(parseYoutubeId("https://youtu.be/jNQXAC9IVRw")).toBe("jNQXAC9IVRw");
    expect(parseYoutubeId("https://www.youtube.com/shorts/jNQXAC9IVRw")).toBe("jNQXAC9IVRw");
    expect(parseYoutubeId("https://music.youtube.com/watch?v=jNQXAC9IVRw&si=abc")).toBe("jNQXAC9IVRw");
    expect(parseYoutubeId("jNQXAC9IVRw")).toBe("jNQXAC9IVRw");
    expect(parseYoutubeId("https://example.com/watch?v=jNQXAC9IVRw")).toBeNull();
    expect(parseYoutubeId("not a link")).toBeNull();
  });

  it("prefers the standard AAC audio stream", () => {
    const picked = pickAudioFormat([
      { itag: "249", type: "audio/webm; codecs=\"opus\"", bitrate: "50000", url: "https://example.test/opus" },
      { itag: "140", type: "audio/mp4; codecs=\"mp4a.40.2\"", bitrate: "130000", encoding: "aac", url: "https://example.test/aac" },
      { itag: "18", type: "video/mp4", bitrate: "500000", url: "https://example.test/video" },
    ]);
    expect(picked?.itag).toBe("140");
  });

  it("names the download from the video title", () => {
    expect(youtubeFileName("Me at the zoo", "audio/mp4")).toBe("me_at_the_zoo.m4a");
  });

  it("separates a missing video from a dead fetch service", () => {
    expect(failureMessage([{ video: true, reason: "This video could not be fetched. It may be private, removed, or unavailable." }])).toBe(
      "This video could not be fetched. It may be private, removed, or unavailable.",
    );
    expect(failureMessage([{ video: false, reason: "blocked or unreachable" }])).toBe(
      "The public YouTube fetch service is unavailable right now. Try again later.",
    );
  });
});
