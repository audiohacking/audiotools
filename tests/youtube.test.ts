import { describe, expect, it } from "vitest";
import { failureMessage, listAudioOptions, listVideoOptions, parseYoutubeId, pickAudioFormat, youtubeFileName } from "../src/audio/youtube";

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
    expect(youtubeFileName("Me at the zoo", "video/mp4")).toBe("me_at_the_zoo.mp4");
  });

  it("lists distinct audio rates and video resolutions", () => {
    const formats = [
      { itag: "139", type: "audio/mp4", encoding: "aac", bitrate: "50000", audioSampleRate: "22050", clen: "1000", url: "https://example.test/low" },
      { itag: "140", type: "audio/mp4", encoding: "aac", bitrate: "130000", audioSampleRate: "44100", clen: "2000", url: "https://example.test/aac" },
      { itag: "140", type: "audio/mp4", encoding: "aac", bitrate: "129000", audioSampleRate: "44100", clen: "1900", url: "https://example.test/aac-dup" },
      { itag: "160", type: "video/mp4", encoding: "h264", qualityLabel: "144p", bitrate: "80000", clen: "3000", url: "https://example.test/144" },
      { itag: "278", type: "video/webm", encoding: "vp9", qualityLabel: "144p", bitrate: "70000", clen: "2800", url: "https://example.test/144w" },
      { itag: "137", type: "video/mp4", encoding: "h264", qualityLabel: "1080p", bitrate: "2000000", clen: "9000", url: "https://example.test/1080" },
    ];
    expect(listAudioOptions(formats).map((option) => option.label)).toEqual(["AAC · 130 kbps · 44.1 kHz", "AAC · 50 kbps · 22.1 kHz"]);
    expect(listVideoOptions(formats).map((option) => option.id)).toEqual(["video:1080p", "video:144p"]);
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
