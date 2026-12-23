import { downmixStereo } from "./dsp";
import { resampleOffline } from "./render";

export const DEMUCS_URL = "https://huggingface.co/StemSplitio/htdemucs-onnx/resolve/main/htdemucs.onnx";
export const DEMUCS_SHA256 = "68d0bf16428ef66e692cdff8a9ccf28f1ef3f69440d57e58605a4cc55fcc5e74";
export const DEMUCS_BYTES = 316446953;
export const DEMUCS_RATE = 44100;
export const DEMUCS_CHUNK = 343980;
export const DEMUCS_OVERLAP = Math.floor(DEMUCS_CHUNK / 4);
const CACHE_NAME = "onus-demucs-v3";

export type DemucsModel = "htdemucs" | "htdemucs_ft";

export interface DemucsFile {
  stem: StemName;
  url: string;
  sha256: string;
  bytes: number;
}

export const DEMUCS_FT_FILES: DemucsFile[] = [
  {
    stem: "drums",
    url: "https://huggingface.co/StemSplitio/htdemucs-ft-drums-onnx/resolve/main/htdemucs_ft_drums_fp16weights.onnx",
    sha256: "047764dff888cfb87da917013377d4ec7a134f7419cbe486d9c339aa17975ddd",
    bytes: 165612636,
  },
  {
    stem: "bass",
    url: "https://huggingface.co/StemSplitio/htdemucs-ft-bass-onnx/resolve/main/htdemucs_ft_bass_fp16weights.onnx",
    sha256: "b533037176b14b2df31c92a5d5b3d5660d0811b9b360d3db761964768b079961",
    bytes: 165612636,
  },
  {
    stem: "other",
    url: "https://huggingface.co/StemSplitio/htdemucs-ft-other-onnx/resolve/main/htdemucs_ft_other_fp16weights.onnx",
    sha256: "b739171a7057b3107bb0711c6222d4a619b41b13a8f04026431d30f32ad2bd71",
    bytes: 165612636,
  },
  {
    stem: "vocals",
    url: "https://huggingface.co/StemSplitio/htdemucs-ft-vocals-onnx/resolve/main/htdemucs_ft_vocals_fp16weights.onnx",
    sha256: "0cbe651f535415c9d26a7bb614f7d322dd5a080fa0298f2e50f478030a994dce",
    bytes: 165612636,
  },
];

export const DEMUCS_FT_BYTES = DEMUCS_FT_FILES.reduce((sum, file) => sum + file.bytes, 0);

export function parseDemucsModel(value: unknown): DemucsModel {
  return value === "htdemucs_ft" ? "htdemucs_ft" : "htdemucs";
}

export interface SeparateProgress {
  onModelProgress?: (loaded: number, total: number) => void;
  onChunkProgress?: (index: number, count: number) => void;
  yieldFrame?: () => Promise<void>;
  signal?: AbortSignal;
  needsVocals?: boolean;
  model?: DemucsModel;
}

export interface SeparatedStems {
  sampleRate: number;
  instrumental: Float32Array[];
  vocals: Float32Array[] | null;
}

export const STEM_ORDER = ["drums", "bass", "other", "vocals"] as const;
export type StemName = (typeof STEM_ORDER)[number];

export interface SeparatedSources {
  sampleRate: number;
  stems: Record<StemName, Float32Array[]>;
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
}

async function sha256(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function verifyModel(buffer: ArrayBuffer, bytes: number, expectedHash: string): Promise<ArrayBuffer> {
  if (buffer.byteLength !== bytes) {
    throw new Error(`model_integrity_failed: expected ${bytes} bytes, received ${buffer.byteLength}`);
  }
  const hash = await sha256(buffer);
  if (hash !== expectedHash) throw new Error(`model_integrity_failed: SHA-256 mismatch; expected ${expectedHash}, received ${hash}`);
  return buffer;
}

async function readBody(
  response: Response,
  signal: AbortSignal | undefined,
  expectedBytes: number,
  onProgress?: (loaded: number, total: number) => void,
) {
  const reader = response.body?.getReader();
  if (!reader) {
    const buffer = await response.arrayBuffer();
    onProgress?.(buffer.byteLength, expectedBytes);
    return buffer;
  }
  const chunks: Uint8Array[] = [];
  let received = 0;
  onProgress?.(0, expectedBytes);
  try {
    for (;;) {
      throwIfAborted(signal);
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      chunks.push(value);
      received += value.byteLength;
      onProgress?.(received, expectedBytes);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
  const out = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer;
}

async function openCache(): Promise<Cache | null> {
  try {
    return await caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}

interface ModelSpec {
  url: string;
  sha256: string;
  bytes: number;
}

const STANDARD_MODEL: ModelSpec = { url: DEMUCS_URL, sha256: DEMUCS_SHA256, bytes: DEMUCS_BYTES };

let memory: ArrayBuffer | null = null;
let loading: Promise<ArrayBuffer> | null = null;
const fileLoads = new Map<string, Promise<ArrayBuffer>>();

async function downloadModel(
  spec: ModelSpec,
  signal?: AbortSignal,
  onProgress?: (loaded: number, total: number) => void,
): Promise<ArrayBuffer> {
  const delays = [500, 1000];
  let last: unknown;
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      throwIfAborted(signal);
      const response = await fetch(spec.url, { method: "GET", cache: "no-store", credentials: "omit", signal });
      if (!response.ok) {
        const error = new Error(`The model download was interrupted (HTTP ${response.status}).`);
        if (response.status === 408 || response.status === 429 || response.status >= 500) throw error;
        throw error;
      }
      const buffer = await readBody(response, signal, spec.bytes, onProgress);
      return verifyModel(buffer, spec.bytes, spec.sha256);
    } catch (error) {
      throwIfAborted(signal);
      last = error;
      if (attempt === delays.length) break;
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
  const message = last instanceof Error ? last.message : String(last);
  if (message.startsWith("model_integrity_failed")) throw last;
  throw new Error(`The model download was interrupted. ${message}`);
}

async function loadModelFile(
  spec: ModelSpec,
  signal?: AbortSignal,
  onProgress?: (loaded: number, total: number) => void,
): Promise<ArrayBuffer> {
  const cacheKey = `${spec.url}?integrity=sha256-${spec.sha256}`;
  const cache = await openCache();
  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      try {
        const buffer = await verifyModel(await cached.arrayBuffer(), spec.bytes, spec.sha256);
        onProgress?.(buffer.byteLength, buffer.byteLength);
        return buffer;
      } catch {
        await cache.delete(cacheKey).catch(() => {});
      }
    }
  }
  const buffer = await downloadModel(spec, signal, onProgress);
  const store = await openCache();
  if (store) {
    try {
      await store.put(cacheKey, new Response(buffer));
    } catch {
      /* The verified bytes are already in memory for this run. */
    }
  }
  return buffer;
}

export async function loadDemucsModel(signal?: AbortSignal, onProgress?: (loaded: number, total: number) => void): Promise<ArrayBuffer> {
  if (memory) {
    onProgress?.(memory.byteLength, memory.byteLength);
    return memory;
  }
  if (!loading) {
    loading = loadModelFile(STANDARD_MODEL, signal, onProgress)
      .then((buffer) => {
        memory = buffer;
        return buffer;
      })
      .finally(() => {
        loading = null;
      });
  }
  return loading;
}

async function loadFtFile(
  spec: DemucsFile,
  signal: AbortSignal | undefined,
  onProgress: ((loaded: number, total: number) => void) | undefined,
  loadedBefore: number,
  totalBytes: number,
): Promise<ArrayBuffer> {
  const pending = fileLoads.get(spec.url);
  if (pending) {
    const buffer = await pending;
    onProgress?.(loadedBefore + buffer.byteLength, totalBytes);
    return buffer;
  }
  const task = loadModelFile(spec, signal, (loaded) => {
    onProgress?.(loadedBefore + loaded, totalBytes);
  }).finally(() => {
    fileLoads.delete(spec.url);
  });
  fileLoads.set(spec.url, task);
  return task;
}

function threadCount(): number {
  const cores = navigator.hardwareConcurrency || 4;
  if (!crossOriginIsolated) return 1;
  return Math.min(8, Math.max(1, Math.ceil(cores / 2)));
}

async function loadOrt() {
  const ort = await import("onnxruntime-web");
  const base = new URL(import.meta.env.BASE_URL, location.origin);
  ort.env.wasm.wasmPaths = new URL("ort/", base).href;
  ort.env.wasm.numThreads = threadCount();
  return ort;
}

interface ParsedOutput {
  sources: Float32Array[][];
}

function parseOutput(data: Float32Array, dims: readonly number[]): ParsedOutput {
  let sources: number;
  let channels: number;
  let samples: number;
  if (dims.length === 4) {
    sources = dims[1];
    channels = dims[2];
    samples = dims[3];
  } else if (dims.length === 3) {
    const [a, b, c] = dims;
    if (a === 4 || a === 2) {
      sources = a;
      channels = b;
      samples = c;
    } else if (a === 1 && (b === 4 || b === 8)) {
      sources = b === 8 ? 4 : b;
      channels = b === 8 ? 2 : 1;
      samples = c;
    } else {
      throw new Error(`Unsupported Demucs output shape: [${dims.join(",")}]`);
    }
  } else {
    throw new Error(`Unsupported Demucs output rank: [${dims.join(",")}]`);
  }
  if (sources < 4 || channels < 1 || samples < 1) {
    throw new Error(`Unsupported Demucs output shape: [${dims.join(",")}]`);
  }
  const needed = sources * channels * samples;
  if (data.length < needed) throw new Error(`Demucs output was truncated: expected ${needed} values, received ${data.length}`);
  const parsed: Float32Array[][] = [];
  for (let source = 0; source < sources; source += 1) {
    const planes: Float32Array[] = [];
    for (let channel = 0; channel < channels; channel += 1) {
      const offset = source * channels * samples + channel * samples;
      planes.push(data.subarray(offset, offset + samples).slice());
    }
    parsed.push(planes);
  }
  return { sources: parsed };
}

function packChunk(channels: Float32Array[], offset: number, length: number): Float32Array {
  const packed = new Float32Array(2 * length);
  for (let channel = 0; channel < 2; channel += 1) {
    const source = channels[channel];
    const count = Math.max(0, Math.min(length, source.length - offset));
    if (count > 0) packed.set(source.subarray(offset, offset + count), channel * length);
  }
  return packed;
}

export function transitionWindow(length: number, overlap: number): Float32Array {
  const window = new Float32Array(length);
  window.fill(1);
  const fade = Math.max(0, Math.min(overlap, length));
  for (let i = 0; i < fade; i += 1) {
    const gain = fade <= 1 ? 1 : i / (fade - 1);
    window[i] = gain;
    window[length - 1 - i] = gain;
  }
  return window;
}

function addWeighted(
  dest: Float32Array[],
  source: Float32Array[],
  offset: number,
  count: number,
  window: Float32Array,
) {
  const channelCount = Math.min(dest.length, source.length);
  for (let channel = 0; channel < channelCount; channel += 1) {
    const target = dest[channel];
    const input = source[channel];
    const available = Math.max(0, Math.min(count, input.length, target.length - offset, window.length));
    for (let i = 0; i < available; i += 1) target[offset + i] += input[i] * window[i];
  }
}

function asStereo(planes: Float32Array[]): Float32Array[] {
  if (planes.length >= 2) return [planes[0], planes[1]];
  return [planes[0] ?? new Float32Array(), (planes[0] ?? new Float32Array()).slice()];
}

export async function separate(channels: Float32Array[], sampleRate: number, progress: SeparateProgress = {}): Promise<SeparatedStems> {
  const sources = await separateSources(channels, sampleRate, progress);
  const instrumental = sumStemChannels([sources.stems.drums, sources.stems.bass, sources.stems.other]);
  return {
    sampleRate: sources.sampleRate,
    instrumental,
    vocals: progress.needsVocals === false ? null : sources.stems.vocals,
  };
}

export function sumStemChannels(parts: Float32Array[][]): Float32Array[] {
  const frames = parts[0]?.[0]?.length ?? 0;
  const mixed = [new Float32Array(frames), new Float32Array(frames)];
  for (const part of parts) {
    for (let channel = 0; channel < 2; channel += 1) {
      const source = part[channel] ?? part[0];
      if (!source) continue;
      const target = mixed[channel];
      const count = Math.min(target.length, source.length);
      for (let index = 0; index < count; index += 1) target[index] += source[index];
    }
  }
  return mixed;
}

async function runSession(
  ort: typeof import("onnxruntime-web"),
  model: ArrayBuffer,
  resampled: Float32Array[],
  signal: AbortSignal | undefined,
  yieldFrame: () => Promise<void>,
  onChunk: ((index: number, count: number) => void) | undefined,
  takeStem: (parsed: ParsedOutput, stems: Record<StemName, Float32Array[]>, offset: number, count: number, window: Float32Array) => void,
): Promise<Record<StemName, Float32Array[]>> {
  // This HT-Demucs graph exceeds the WASM heap when ORT applies full graph
  // optimization, which surfaces as std::bad_alloc. The unoptimized WASM
  // session matches the verified StemSplit CPU outputs.
  const session = await ort.InferenceSession.create(model, {
    executionProviders: ["wasm"],
    graphOptimizationLevel: "disabled",
  });
  memory = null;
  try {
    const frames = resampled[0]?.length ?? 0;
    const stride = DEMUCS_CHUNK - DEMUCS_OVERLAP;
    if (stride <= 0) throw new RangeError("Demucs overlap must be smaller than its chunk.");
    const chunkCount = Math.max(1, Math.ceil(frames / stride));
    const window = transitionWindow(DEMUCS_CHUNK, DEMUCS_OVERLAP);
    const weight = new Float32Array(frames);
    const stems = Object.fromEntries(
      STEM_ORDER.map((name) => [name, [new Float32Array(frames), new Float32Array(frames)]]),
    ) as Record<StemName, Float32Array[]>;
    const inputName = session.inputNames?.[0] ?? "mix";
    for (let index = 0; index < chunkCount; index += 1) {
      throwIfAborted(signal);
      const offset = index * stride;
      if (offset >= frames) break;
      const tensor = new ort.Tensor("float32", packChunk(resampled, offset, DEMUCS_CHUNK), [1, 2, DEMUCS_CHUNK]);
      let outputs: Record<string, import("onnxruntime-web").Tensor> | undefined;
      try {
        outputs = await session.run({ [inputName]: tensor });
        throwIfAborted(signal);
        const chosen = outputs.stems ?? Object.values(outputs).find((item) => (item.dims?.length ?? 0) >= 3) ?? Object.values(outputs)[0];
        if (!chosen) throw new Error("Demucs returned no outputs.");
        const raw = chosen.data instanceof Float32Array ? chosen.data : new Float32Array(chosen.data as ArrayLike<number>);
        const parsed = parseOutput(raw, chosen.dims);
        const count = Math.min(DEMUCS_CHUNK, frames - offset);
        takeStem(parsed, stems, offset, count, window);
        for (let i = 0; i < count; i += 1) weight[offset + i] += window[i];
      } finally {
        tensor.dispose();
        if (outputs) Object.values(outputs).forEach((item) => item.dispose());
      }
      onChunk?.(index + 1, chunkCount);
      await yieldFrame();
      throwIfAborted(signal);
    }
    for (const name of STEM_ORDER) {
      for (const channel of stems[name]) {
        for (let i = 0; i < frames; i += 1) channel[i] /= Math.max(weight[i], 1e-8);
      }
    }
    return stems;
  } finally {
    await session.release();
  }
}

export async function separateSources(channels: Float32Array[], sampleRate: number, progress: SeparateProgress = {}): Promise<SeparatedSources> {
  const { onModelProgress, onChunkProgress, yieldFrame = async () => {}, signal } = progress;
  throwIfAborted(signal);
  const ort = await loadOrt();
  const stereo = downmixStereo(channels);
  const resampled = await resampleOffline(stereo, sampleRate, DEMUCS_RATE);
  throwIfAborted(signal);
  if (parseDemucsModel(progress.model) === "htdemucs_ft") {
    const wanted = DEMUCS_FT_FILES.filter((file) => progress.needsVocals !== false || file.stem !== "vocals");
    const totalBytes = wanted.reduce((sum, file) => sum + file.bytes, 0);
    const stems = Object.fromEntries(
      STEM_ORDER.map((name) => [name, [new Float32Array(resampled[0]?.length ?? 0), new Float32Array(resampled[0]?.length ?? 0)]]),
    ) as Record<StemName, Float32Array[]>;
    let loadedBefore = 0;
    let chunksDone = 0;
    const frames = resampled[0]?.length ?? 0;
    const stride = DEMUCS_CHUNK - DEMUCS_OVERLAP;
    const chunkCount = Math.max(1, Math.ceil(frames / Math.max(1, stride)));
    for (const file of wanted) {
      throwIfAborted(signal);
      const model = await loadFtFile(file, signal, onModelProgress, loadedBefore, totalBytes);
      loadedBefore += file.bytes;
      const sourceIndex = STEM_ORDER.indexOf(file.stem);
      const separated = await runSession(
        ort,
        model,
        resampled,
        signal,
        yieldFrame,
        (chunk) => {
          onChunkProgress?.(chunksDone + chunk, chunkCount * wanted.length);
        },
        (parsed, dest, offset, count, window) => {
          const source = parsed.sources[sourceIndex];
          if (source) addWeighted(dest[file.stem], asStereo(source), offset, count, window);
        },
      );
      stems[file.stem] = separated[file.stem];
      chunksDone += chunkCount;
    }
    return { sampleRate: DEMUCS_RATE, stems };
  }
  const model = await loadDemucsModel(signal, onModelProgress);
  throwIfAborted(signal);
  const stems = await runSession(
    ort,
    model,
    resampled,
    signal,
    yieldFrame,
    onChunkProgress,
    (parsed, dest, offset, count, window) => {
      STEM_ORDER.forEach((name, source) => {
        if (parsed.sources[source]) addWeighted(dest[name], asStereo(parsed.sources[source]), offset, count, window);
      });
    },
  );
  return { sampleRate: DEMUCS_RATE, stems };
}
