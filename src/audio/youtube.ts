const KNOWN_INSTANCES = ["https://yt.chocolatemoo53.com"];
const INSTANCE_LIST_URL = "https://api.invidious.io/instances.json";
const CACHE_NAME = "onus-youtube-v1";
const MAX_AUDIO_BYTES = 250 * 1024 * 1024;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const LIST_TIMEOUT_MS = 8000;
const LOOKUP_TIMEOUT_MS = 15000;
const AUDIO_START_TIMEOUT_MS = 20000;
const AUDIO_STALL_TIMEOUT_MS = 20000;
const MAX_EXTRA_INSTANCES = 5;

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
}

export interface AdaptiveFormat {
  itag?: string;
  url?: string;
  type?: string;
  bitrate?: string;
  container?: string;
  encoding?: string;
  clen?: string;
}

interface VideoInfo {
  title?: string;
  videoId?: string;
  liveNow?: boolean;
  adaptiveFormats?: AdaptiveFormat[];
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
  const extension = mimeType.includes("webm") ? "webm" : mimeType.includes("mpeg") ? "mp3" : "m4a";
  return `${base}.${extension}`;
}

export async function downloadYoutubeAudio(request: {
  input: string;
  signal?: AbortSignal;
  onProgress?: (progress: YoutubeProgress) => void;
}): Promise<YoutubeAudio> {
  const videoId = parseYoutubeId(request.input);
  if (!videoId) throw new Error("Paste a YouTube video link.");
  const report = (message: string, fraction: number) => request.onProgress?.({ message, fraction });
  throwIfAborted(request.signal);

  const cached = await readCache(videoId);
  if (cached) {
    report("Loaded from this browser’s cache", 1);
    return cached;
  }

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
      const format = pickAudioFormat(info.adaptiveFormats ?? []);
      if (!format?.url) throw new VideoUnavailableError();
      const title = (info.title ?? "").trim() || videoId;
      report(`Downloading audio · ${title}`, 0.25);
      const downloaded = await fetchAudio(format.url, request.signal, (loaded, total) => {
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
      };
      await writeCache(result);
      report("Audio ready", 1);
      return result;
    } catch (error) {
      throwIfAborted(request.signal);
      if (error instanceof Error && error.message === "Live streams are not supported.") throw error;
      failures.push({ reason: friendlyFailure(error), video: isVideoFailure(error) });
      return null;
    }
  };

  for (const instance of KNOWN_INSTANCES) {
    const audio = await attempt(instance);
    if (audio) return audio;
  }

  const extras = (await listInstances(request.signal)).filter((instance) => !tried.has(instance)).slice(0, MAX_EXTRA_INSTANCES);
  for (const instance of extras) {
    const audio = await attempt(instance);
    if (audio) return audio;
  }

  throw new Error(failureMessage(failures));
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

async function fetchAudio(
  url: string,
  signal: AbortSignal | undefined,
  onProgress: (loaded: number, total: number) => void,
): Promise<{ bytes: ArrayBuffer; mimeType: string }> {
  const response = await fetchWithTimeout(url, { credentials: "omit" }, AUDIO_START_TIMEOUT_MS, signal);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const total = Number(response.headers.get("content-length")) || 0;
  if (total > MAX_AUDIO_BYTES) throw new Error("That audio file is larger than 250 MB.");
  if (!response.body) {
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength === 0) throw new Error("The audio download was empty.");
    if (bytes.byteLength > MAX_AUDIO_BYTES) throw new Error("That audio file is larger than 250 MB.");
    return { bytes, mimeType: response.headers.get("content-type") || "audio/mp4" };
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
    if (loaded > MAX_AUDIO_BYTES) {
      await reader.cancel();
      throw new Error("That audio file is larger than 250 MB.");
    }
    chunks.push(value);
    onProgress(loaded, total);
  }
  if (loaded === 0) throw new Error("The audio download was empty.");
  const bytes = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes: bytes.buffer, mimeType: response.headers.get("content-type") || "audio/mp4" };
}

async function readCache(videoId: string): Promise<YoutubeAudio | null> {
  const cache = await openCache();
  if (!cache) return null;
  const hit = await cache.match(cacheKey(videoId));
  if (!hit) return null;
  const bytes = await hit.arrayBuffer();
  if (bytes.byteLength === 0) return null;
  const title = hit.headers.get("x-onus-title") || videoId;
  const mimeType = hit.headers.get("content-type") || "audio/mp4";
  return {
    videoId,
    title,
    fileName: hit.headers.get("x-onus-filename") || youtubeFileName(title, mimeType),
    mimeType,
    bytes,
    fromCache: true,
    instance: "cache",
  };
}

async function writeCache(result: YoutubeAudio): Promise<void> {
  const cache = await openCache();
  if (!cache) return;
  try {
    await cache.put(
      cacheKey(result.videoId),
      new Response(result.bytes, {
        headers: {
          "content-type": result.mimeType,
          "x-onus-title": result.title,
          "x-onus-filename": result.fileName,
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

function cacheKey(videoId: string): string {
  return `https://onus.local/youtube/${videoId}`;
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
  return /unavailable|private|removed|not found|no audio stream|HTTP 404/i.test(message);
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
