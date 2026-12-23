import { muxFragmentedMp4 } from "./mp4-mux";
import { muxWebm } from "./webm-mux";

const KNOWN_INSTANCES = ["https://yt.chocolatemoo53.com"];
const INSTANCE_LIST_URL = "https://api.invidious.io/instances.json";
const CACHE_NAME = "onus-youtube-v1";
const MAX_AUDIO_BYTES = 250 * 1024 * 1024;
const MAX_VIDEO_BYTES = 1024 * 1024 * 1024;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const LIST_TIMEOUT_MS = 8000;
const LOOKUP_TIMEOUT_MS = 15000;
const AUDIO_START_TIMEOUT_MS = 20000;
const AUDIO_STALL_TIMEOUT_MS = 20000;
const MAX_EXTRA_INSTANCES = 5;

export type YoutubeKind = "audio" | "video";

export interface YoutubeProgress {
  message: string;
  fraction: number;
}

export interface YoutubeAudio {
  videoId: string;
  title: string;
  fileName: string;
  mimeType: string;
  bytes: ArrayBuffer;
  fromCache: boolean;
  instance: string;
  kind: YoutubeKind;
  quality: string;
}

export interface YoutubeOption {
  id: string;
  kind: YoutubeKind;
  label: string;
  bytes: number;
}

export interface YoutubeListing {
  videoId: string;
  title: string;
  audio: YoutubeOption[];
  video: YoutubeOption[];
  instance: string;
}

export interface AdaptiveFormat {
  itag?: string;
  url?: string;
  type?: string;
  bitrate?: string;
  container?: string;
  encoding?: string;
  clen?: string;
  quality?: string;
  qualityLabel?: string;
  resolution?: string;
  fps?: number;
  audioQuality?: string;
  audioSampleRate?: string | number;
}

interface VideoInfo {
  title?: string;
  videoId?: string;
  liveNow?: boolean;
  adaptiveFormats?: AdaptiveFormat[];
  formatStreams?: AdaptiveFormat[];
  error?: string;
}

export function parseYoutubeId(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  if (VIDEO_ID.test(text)) return text;
  let url: URL;
  try {
    url = new URL(text.includes("://") ? text : `https://${text}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\./, "").replace(/^m\./, "").replace(/^music\./, "");
  if (host === "youtu.be") {
    const id = url.pathname.split("/").filter(Boolean)[0] ?? "";
    return VIDEO_ID.test(id) ? id : null;
  }
  if (host !== "youtube.com" && host !== "youtube-nocookie.com") return null;
  const fromQuery = url.searchParams.get("v") ?? "";
  if (VIDEO_ID.test(fromQuery)) return fromQuery;
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length >= 2 && ["shorts", "embed", "live", "v"].includes(parts[0])) {
    return VIDEO_ID.test(parts[1]) ? parts[1] : null;
  }
  return null;
}

export function pickAudioFormat(formats: AdaptiveFormat[]): AdaptiveFormat | null {
  const audio = formats.filter((format) => (format.type ?? "").startsWith("audio/") && format.url);
  if (audio.length === 0) return null;
  const ranked = [...audio].sort((left, right) => scoreFormat(right) - scoreFormat(left));
  return ranked[0] ?? null;
}

export function listAudioOptions(formats: AdaptiveFormat[]): YoutubeOption[] {
  const best = new Map<string, AdaptiveFormat>();
  for (const format of formats) {
    if (!(format.type ?? "").startsWith("audio/") || !format.url || !format.itag) continue;
    const current = best.get(format.itag);
    if (!current || (Number(format.bitrate) || 0) > (Number(current.bitrate) || 0)) best.set(format.itag, format);
  }
  return [...best.values()]
    .sort((left, right) => scoreFormat(right) - scoreFormat(left))
    .map((format) => ({
      id: `audio:${format.itag}`,
      kind: "audio" as const,
      label: audioLabel(format),
      bytes: Number(format.clen) || 0,
    }));
}

export function listVideoOptions(formats: AdaptiveFormat[]): YoutubeOption[] {
  const best = new Map<string, AdaptiveFormat>();
  for (const format of formats) {
    if (!(format.type ?? "").startsWith("video/") || !format.url) continue;
    const label = videoLabel(format);
    if (!label) continue;
    const current = best.get(label);
    if (!current || scoreVideo(format) > scoreVideo(current)) best.set(label, format);
  }
  return [...best.entries()]
    .sort((left, right) => videoHeight(right[0]) - videoHeight(left[0]) || videoFps(right[0]) - videoFps(left[0]))
    .map(([label, format]) => ({
      id: `video:${label}`,
      kind: "video" as const,
      label,
      bytes: Number(format.clen) || 0,
    }));
}

export function youtubeFileName(title: string, mimeType: string): string {
  const base =
    title
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[-_.\s]+/g, "_")
      .replace(/[^a-zA-Z0-9_]/g, "")
      .replace(/_+/g, "_")
      .replace(/^_|_$/g, "")
      .toLowerCase() || "youtube_audio";
  const extension = mimeType.startsWith("video/")
    ? mimeType.includes("webm")
      ? "webm"
      : "mp4"
    : mimeType.includes("webm")
      ? "webm"
      : mimeType.includes("mpeg")
        ? "mp3"
        : "m4a";
  return `${base}.${extension}`;
}

export async function lookupYoutube(input: string, signal?: AbortSignal): Promise<YoutubeListing> {
  const found = await findVideo(input, signal);
  return {
    videoId: found.videoId,
    title: found.title,
    audio: listAudioOptions(found.info.adaptiveFormats ?? []),
    video: listVideoOptions(found.info.adaptiveFormats ?? []),
    instance: hostOf(found.instance),
  };
}

export async function downloadYoutubeAudio(request: {
  input: string;
  signal?: AbortSignal;
  onProgress?: (progress: YoutubeProgress) => void;
}): Promise<YoutubeAudio> {
  return downloadYoutube({ ...request, kind: "audio" });
}

export async function downloadYoutube(request: {
  input: string;
  kind?: YoutubeKind;
  quality?: string;
  signal?: AbortSignal;
  onProgress?: (progress: YoutubeProgress) => void;
}): Promise<YoutubeAudio> {
  const kind = request.kind ?? "audio";
  const videoId = parseYoutubeId(request.input);
  if (!videoId) throw new Error("Paste a YouTube video link.");
  const report = (message: string, fraction: number) => request.onProgress?.({ message, fraction });
  throwIfAborted(request.signal);

  report("Looking up a public fetch service", 0.05);
  const failures: Failure[] = [];
  const tried = new Set<string>();

  const attempt = async (instance: string): Promise<YoutubeAudio | null> => {
    if (tried.has(instance)) return null;
    tried.add(instance);
    throwIfAborted(request.signal);
    try {
      report(`Asking ${hostOf(instance)}`, 0.12);
      const info = await fetchVideo(instance, videoId, request.signal);
      if (info.liveNow) throw new Error("Live streams are not supported.");
      const title = (info.title ?? "").trim() || videoId;
      const formats = info.adaptiveFormats ?? [];
      if (kind === "audio") return await downloadAudioChoice(videoId, title, instance, formats, request, report);
      return await downloadVideoChoice(videoId, title, instance, formats, request, report);
    } catch (error) {
      throwIfAborted(request.signal);
      if (error instanceof Error && error.message === "Live streams are not supported.") throw error;
      if (error instanceof Error && /larger than/.test(error.message)) throw error;
      failures.push({ reason: friendlyFailure(error), video: isVideoFailure(error) });
      return null;
    }
  };

  for (const instance of KNOWN_INSTANCES) {
    const media = await attempt(instance);
    if (media) return media;
  }

  const extras = (await listInstances(request.signal)).filter((instance) => !tried.has(instance)).slice(0, MAX_EXTRA_INSTANCES);
  for (const instance of extras) {
    const media = await attempt(instance);
    if (media) return media;
  }

  throw new Error(failureMessage(failures));
}

async function downloadAudioChoice(
  videoId: string,
  title: string,
  instance: string,
  formats: AdaptiveFormat[],
  request: { quality?: string; signal?: AbortSignal },
  report: (message: string, fraction: number) => void,
): Promise<YoutubeAudio> {
  const options = listAudioOptions(formats);
  const chosen = pickOption(options, request.quality) ?? options[0];
  const format = formats.find((item) => `audio:${item.itag}` === chosen?.id && item.url);
  if (!chosen || !format?.url) throw new VideoUnavailableError();
  const cached = await readCache(videoId, "audio", chosen.id);
  if (cached) {
    report("Loaded from this browser’s cache", 1);
    return cached;
  }
  report(`Downloading audio · ${title}`, 0.25);
  const downloaded = await fetchMedia(format.url, request.signal, MAX_AUDIO_BYTES, "audio", (loaded, total) => {
    const fraction = total > 0 ? 0.25 + (loaded / total) * 0.7 : 0.55;
    report(`Downloading audio · ${formatBytes(loaded)}${total > 0 ? ` / ${formatBytes(total)}` : ""}`, fraction);
  });
  const mimeType = format.type?.split(";")[0] || downloaded.mimeType || "audio/mp4";
  const result: YoutubeAudio = {
    videoId,
    title,
    fileName: youtubeFileName(title, mimeType),
    mimeType,
    bytes: downloaded.bytes,
    fromCache: false,
    instance: hostOf(instance),
    kind: "audio",
    quality: chosen.label,
  };
  await writeCache(result, chosen.id);
  report("Audio ready", 1);
  return result;
}

async function downloadVideoChoice(
  videoId: string,
  title: string,
  instance: string,
  formats: AdaptiveFormat[],
  request: { quality?: string; signal?: AbortSignal },
  report: (message: string, fraction: number) => void,
): Promise<YoutubeAudio> {
  const options = listVideoOptions(formats);
  const chosen = pickOption(options, request.quality) ?? options[0];
  const videoFormat = pickVideoFormat(formats, chosen?.label ?? "");
  if (!chosen || !videoFormat?.url) throw new Error("This video has no downloadable picture stream.");
  const webm = (videoFormat.type ?? "").includes("webm") || (videoFormat.container ?? "") === "webm";
  const audioFormat = webm ? pickOpusFormat(formats) : pickAacFormat(formats);
  if (!audioFormat?.url) throw new Error("This video has no matching audio stream.");
  const cached = await readCache(videoId, "video", chosen.id);
  if (cached) {
    report("Loaded from this browser’s cache", 1);
    return cached;
  }
  const planned = (Number(videoFormat.clen) || 0) + (Number(audioFormat.clen) || 0);
  if (planned > MAX_VIDEO_BYTES) throw new Error("That video is larger than 1 GB.");
  report(`Downloading video · ${chosen.label}`, 0.2);
  const picture = await fetchMedia(videoFormat.url, request.signal, MAX_VIDEO_BYTES, "video", (loaded, total) => {
    const fraction = total > 0 ? 0.2 + (loaded / total) * 0.45 : 0.4;
    report(`Downloading video · ${formatBytes(loaded)}${total > 0 ? ` / ${formatBytes(total)}` : ""}`, fraction);
  });
  report("Downloading audio for the video", 0.68);
  const sound = await fetchMedia(audioFormat.url, request.signal, MAX_AUDIO_BYTES, "audio", (loaded, total) => {
    const fraction = total > 0 ? 0.68 + (loaded / total) * 0.22 : 0.78;
    report(`Downloading audio · ${formatBytes(loaded)}${total > 0 ? ` / ${formatBytes(total)}` : ""}`, fraction);
  });
  report("Combining video and audio", 0.94);
  const bytes = webm ? muxWebm(picture.bytes, sound.bytes) : muxFragmentedMp4(picture.bytes, sound.bytes);
  if (bytes.byteLength > MAX_VIDEO_BYTES) throw new Error("That video is larger than 1 GB.");
  const mimeType = webm ? "video/webm" : "video/mp4";
  const result: YoutubeAudio = {
    videoId,
    title,
    fileName: youtubeFileName(title, mimeType),
    mimeType,
    bytes,
    fromCache: false,
    instance: hostOf(instance),
    kind: "video",
    quality: chosen.label,
  };
  await writeCache(result, chosen.id);
  report("Video ready", 1);
  return result;
}

async function findVideo(input: string, signal?: AbortSignal): Promise<{ videoId: string; title: string; instance: string; info: VideoInfo }> {
  const videoId = parseYoutubeId(input);
  if (!videoId) throw new Error("Paste a YouTube video link.");
  const failures: Failure[] = [];
  const tried = new Set<string>();
  const attempt = async (instance: string) => {
    if (tried.has(instance)) return null;
    tried.add(instance);
    throwIfAborted(signal);
    try {
      const info = await fetchVideo(instance, videoId, signal);
      if (info.liveNow) throw new Error("Live streams are not supported.");
      return { videoId, title: (info.title ?? "").trim() || videoId, instance, info };
    } catch (error) {
      throwIfAborted(signal);
      if (error instanceof Error && error.message === "Live streams are not supported.") throw error;
      failures.push({ reason: friendlyFailure(error), video: isVideoFailure(error) });
      return null;
    }
  };
  for (const instance of KNOWN_INSTANCES) {
    const found = await attempt(instance);
    if (found) return found;
  }
  const extras = (await listInstances(signal)).filter((instance) => !tried.has(instance)).slice(0, MAX_EXTRA_INSTANCES);
  for (const instance of extras) {
    const found = await attempt(instance);
    if (found) return found;
  }
  throw new Error(failureMessage(failures));
}

function pickOption(options: YoutubeOption[], quality?: string): YoutubeOption | null {
  if (!quality) return null;
  return options.find((option) => option.id === quality || option.label === quality) ?? null;
}

function pickVideoFormat(formats: AdaptiveFormat[], label: string): AdaptiveFormat | null {
  const matches = formats.filter((format) => (format.type ?? "").startsWith("video/") && format.url && videoLabel(format) === label);
  matches.sort((left, right) => scoreVideo(right) - scoreVideo(left));
  return matches[0] ?? null;
}

function pickAacFormat(formats: AdaptiveFormat[]): AdaptiveFormat | null {
  const audio = formats.filter((format) => (format.type ?? "").startsWith("audio/") && format.url && ((format.encoding ?? "").includes("aac") || (format.type ?? "").includes("mp4")));
  audio.sort((left, right) => scoreFormat(right) - scoreFormat(left));
  return audio[0] ?? pickAudioFormat(formats);
}

function pickOpusFormat(formats: AdaptiveFormat[]): AdaptiveFormat | null {
  const audio = formats.filter((format) => (format.type ?? "").startsWith("audio/") && format.url && ((format.encoding ?? "").includes("opus") || (format.type ?? "").includes("webm")));
  audio.sort((left, right) => (Number(right.bitrate) || 0) - (Number(left.bitrate) || 0));
  return audio[0] ?? null;
}

function audioLabel(format: AdaptiveFormat): string {
  const codec = (format.encoding || (format.type ?? "").split(";")[0].replace("audio/", "") || "audio").toUpperCase();
  const kbps = Math.round((Number(format.bitrate) || 0) / 1000);
  const rate = Number(format.audioSampleRate) || 0;
  const rateText = rate ? ` · ${(rate / 1000).toFixed(rate % 1000 === 0 ? 0 : 1)} kHz` : "";
  return `${codec} · ${kbps} kbps${rateText}`;
}

function videoLabel(format: AdaptiveFormat): string {
  return (format.qualityLabel || format.resolution || format.quality || "").trim();
}

function videoHeight(label: string): number {
  return Number(label.match(/(\d+)p/)?.[1] || 0);
}

function videoFps(label: string): number {
  return label.includes("60") ? 60 : 30;
}

function scoreVideo(format: AdaptiveFormat): number {
  const type = format.type ?? "";
  const encoding = format.encoding ?? "";
  const h264 = encoding.includes("h264") || type.includes("avc1") ? 3_000_000 : 0;
  const vp9 = encoding.includes("vp9") || type.includes("vp9") ? 2_000_000 : 0;
  const mp4 = (format.container ?? type).includes("mp4") ? 100_000 : 0;
  return h264 + vp9 + mp4 + (Number(format.bitrate) || 0);
}

function scoreFormat(format: AdaptiveFormat): number {
  const bitrate = Number(format.bitrate) || 0;
  const aac = (format.encoding ?? "").includes("aac") || (format.type ?? "").includes("mp4a") ? 1_000_000 : 0;
  const preferred = format.itag === "140" ? 2_000_000 : 0;
  return preferred + aac + bitrate;
}

async function listInstances(signal?: AbortSignal): Promise<string[]> {
  const found: string[] = [];
  try {
    const response = await fetchWithTimeout(INSTANCE_LIST_URL, { credentials: "omit" }, LIST_TIMEOUT_MS, signal);
    if (!response.ok) return found;
    const rows = (await response.json()) as Array<[string, { api?: boolean; cors?: boolean; type?: string; uri?: string }]>;
    for (const [host, meta] of rows) {
      if (!meta?.api || !meta?.cors || meta.type !== "https") continue;
      const uri = (meta.uri || `https://${host}`).replace(/\/$/, "");
      if (!found.includes(uri) && !KNOWN_INSTANCES.includes(uri)) found.push(uri);
    }
  } catch (error) {
    throwIfAborted(signal);
  }
  return found;
}

async function fetchVideo(instance: string, videoId: string, signal?: AbortSignal): Promise<VideoInfo> {
  const response = await fetchWithTimeout(
    `${instance}/api/v1/videos/${videoId}?local=true`,
    { credentials: "omit" },
    LOOKUP_TIMEOUT_MS,
    signal,
  );
  if (response.status === 404) throw new VideoUnavailableError();
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const info = (await response.json()) as VideoInfo;
  if (info.error) {
    if (isVideoFailureMessage(info.error)) throw new VideoUnavailableError();
    throw new Error(info.error);
  }
  return info;
}

async function fetchMedia(
  url: string,
  signal: AbortSignal | undefined,
  maxBytes: number,
  kind: YoutubeKind,
  onProgress: (loaded: number, total: number) => void,
): Promise<{ bytes: ArrayBuffer; mimeType: string }> {
  const limit = kind === "video" ? "That video is larger than 1 GB." : "That audio file is larger than 250 MB.";
  const empty = kind === "video" ? "The video download was empty." : "The audio download was empty.";
  const response = await fetchWithTimeout(url, { credentials: "omit" }, AUDIO_START_TIMEOUT_MS, signal);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const total = Number(response.headers.get("content-length")) || 0;
  if (total > maxBytes) throw new Error(limit);
  if (!response.body) {
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength === 0) throw new Error(empty);
    if (bytes.byteLength > maxBytes) throw new Error(limit);
    return { bytes, mimeType: response.headers.get("content-type") || (kind === "video" ? "video/mp4" : "audio/mp4") };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  while (true) {
    throwIfAborted(signal);
    const { done, value } = await readWithStallTimeout(reader, signal);
    if (done) break;
    if (!value) continue;
    loaded += value.byteLength;
    if (loaded > maxBytes) {
      await reader.cancel();
      throw new Error(limit);
    }
    chunks.push(value);
    onProgress(loaded, total);
  }
  if (loaded === 0) throw new Error(empty);
  const bytes = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes: bytes.buffer, mimeType: response.headers.get("content-type") || (kind === "video" ? "video/mp4" : "audio/mp4") };
}

async function readCache(videoId: string, kind: YoutubeKind, quality: string): Promise<YoutubeAudio | null> {
  const cache = await openCache();
  if (!cache) return null;
  const hit = await cache.match(cacheKey(videoId, kind, quality));
  if (!hit) return null;
  const bytes = await hit.arrayBuffer();
  if (bytes.byteLength === 0) return null;
  const title = hit.headers.get("x-onus-title") || videoId;
  const mimeType = hit.headers.get("content-type") || (kind === "video" ? "video/mp4" : "audio/mp4");
  return {
    videoId,
    title,
    fileName: hit.headers.get("x-onus-filename") || youtubeFileName(title, mimeType),
    mimeType,
    bytes,
    fromCache: true,
    instance: "cache",
    kind,
    quality: hit.headers.get("x-onus-quality") || quality,
  };
}

async function writeCache(result: YoutubeAudio, qualityId: string): Promise<void> {
  const cache = await openCache();
  if (!cache) return;
  try {
    await cache.put(
      cacheKey(result.videoId, result.kind, qualityId),
      new Response(result.bytes, {
        headers: {
          "content-type": result.mimeType,
          "x-onus-title": result.title,
          "x-onus-filename": result.fileName,
          "x-onus-quality": result.quality,
        },
      }),
    );
  } catch {
    /* A full cache should not block the download. */
  }
}

async function openCache(): Promise<Cache | null> {
  try {
    return await caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}

function cacheKey(videoId: string, kind: YoutubeKind, quality: string): string {
  return `https://onus.local/youtube/${videoId}/${kind}/${encodeURIComponent(quality)}`;
}

function hostOf(instance: string): string {
  try {
    return new URL(instance).host;
  } catch {
    return instance;
  }
}

interface Failure {
  reason: string;
  video: boolean;
}

class VideoUnavailableError extends Error {
  constructor() {
    super("This video could not be fetched. It may be private, removed, or unavailable.");
    this.name = "VideoUnavailableError";
  }
}

function friendlyFailure(error: unknown): string {
  if (error instanceof DOMException && error.name === "AbortError") return "aborted";
  if (error instanceof TypeError) return "blocked or unreachable";
  if (error instanceof Error && error.message) return error.message;
  return "failed";
}

export function failureMessage(failures: Array<{ video: boolean; reason: string }>): string {
  const videoMiss = failures.some((failure) => failure.video);
  const onlyVideoOrDeadHosts = failures.every(
    (failure) => failure.video || failure.reason === "blocked or unreachable" || failure.reason === "timed out",
  );
  if (videoMiss && onlyVideoOrDeadHosts) {
    return "This video could not be fetched. It may be private, removed, or unavailable.";
  }
  return "The public YouTube fetch service is unavailable right now. Try again later.";
}

function isVideoFailure(error: unknown): boolean {
  if (error instanceof VideoUnavailableError) return true;
  return error instanceof Error && isVideoFailureMessage(error.message);
}

function isVideoFailureMessage(message: string): boolean {
  return /unavailable|private|removed|not found|no audio stream|no downloadable picture|no matching audio|HTTP 404/i.test(message);
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    throwIfAborted(signal);
    if (controller.signal.aborted) throw new Error("timed out");
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

async function readWithStallTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal?: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          void reader.cancel();
          reject(new Error("timed out"));
        }, AUDIO_STALL_TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    throwIfAborted(signal);
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
}
