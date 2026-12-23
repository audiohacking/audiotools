import { createHash } from "node:crypto";
import { cpSync, createReadStream, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vitest/config";

const require = createRequire(import.meta.url);
const root = dirname(fileURLToPath(import.meta.url));

const isolationHeaders = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

const ORT_FILES = [
  "ort-wasm-simd-threaded.wasm",
  "ort-wasm-simd-threaded.mjs",
  "ort-wasm-simd-threaded.jsep.wasm",
  "ort-wasm-simd-threaded.jsep.mjs",
];

const AUDIO_TYPES: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".webm": "audio/webm",
};

function localAudioFiles(): Plugin {
  const attach = (server: { middlewares: { use: (handler: (req: { url?: string }, res: { statusCode: number; setHeader: (name: string, value: string) => void; end: (body?: string) => void }, next: () => void) => void) => void } }) => {
    server.middlewares.use((req, res, next) => {
      const url = new URL(req.url ?? "", "http://localhost");
      if (url.pathname !== "/__onus/file") {
        next();
        return;
      }
      const filePath = url.searchParams.get("path") ?? "";
      const extension = extname(filePath).toLowerCase();
      const type = extension === ".zip" ? "application/zip" : AUDIO_TYPES[extension];
      const limit = extension === ".zip" ? 1024 * 1024 * 1024 : 250 * 1024 * 1024;
      if (!isAbsolute(filePath) || !type) {
        res.statusCode = 400;
        res.end("Pass an absolute audio or ZIP path.");
        return;
      }
      try {
        const info = statSync(filePath);
        if (!info.isFile() || info.size > limit) {
          res.statusCode = 400;
          res.end(extension === ".zip" ? "That path is not a readable ZIP under 1 GB." : "That path is not a readable audio file under 250 MB.");
          return;
        }
        res.setHeader("Content-Type", type);
        res.setHeader("Content-Length", String(info.size));
        res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
        createReadStream(filePath).pipe(res as unknown as NodeJS.WritableStream);
      } catch {
        res.statusCode = 404;
        res.end("Audio file not found.");
      }
    });
  };
  return {
    name: "local-audio-files",
    configureServer: attach,
    configurePreviewServer: attach,
  };
}

function listDistFiles(dir: string, base = dir): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listDistFiles(full, base));
    else files.push(relative(base, full).split("\\").join("/"));
  }
  return files.sort();
}

function offlineWorker(): Plugin {
  return {
    name: "offline-worker",
    apply: "build",
    closeBundle() {
      const dist = join(root, "dist");
      const files = listDistFiles(dist).filter((name) => name !== "sw.js" && !name.endsWith(".map"));
      const hash = createHash("sha256");
      for (const name of files) {
        hash.update(name);
        hash.update(readFileSync(join(dist, name)));
      }
      const cacheName = `audiotools-shell-${hash.digest("hex").slice(0, 12)}`;
      const precache = [...new Set(["./", "./index.html", ...files.map((name) => `./${name}`)])];
      const source = `const CACHE = ${JSON.stringify(cacheName)};
const PRECACHE = ${JSON.stringify(precache)};

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(PRECACHE);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith("audiotools-shell-") && key !== CACHE).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith("/sw.js")) return;
  if (url.pathname.endsWith("/manifest.webmanifest")) {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(request);
        if (fresh.ok) {
          const cache = await caches.open(CACHE);
          await cache.put(request, fresh.clone());
        }
        return fresh;
      } catch {
        return (await caches.match(request)) || Response.error();
      }
    })());
    return;
  }
  if (request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(request);
        const cache = await caches.open(CACHE);
        await cache.put("./index.html", fresh.clone());
        return fresh;
      } catch {
        return (await caches.match("./index.html")) || (await caches.match("./")) || Response.error();
      }
    })());
    return;
  }
  event.respondWith((async () => {
    const cached = await caches.match(request);
    if (cached) return cached;
    const fresh = await fetch(request);
    if (fresh.ok) {
      const cache = await caches.open(CACHE);
      await cache.put(request, fresh.clone());
    }
    return fresh;
  })());
});
`;
      writeFileSync(join(dist, "sw.js"), source);
    },
  };
}

function copyOrtAssets(): Plugin {
  const copy = () => {
    const source = dirname(require.resolve("onnxruntime-web"));
    const dest = join(root, "public/ort");
    mkdirSync(dest, { recursive: true });
    for (const name of ORT_FILES) cpSync(join(source, name), join(dest, name));
  };
  return {
    name: "copy-ort",
    configResolved: copy,
    buildStart: copy,
  };
}

export default defineConfig({
  // Project Pages live at /audiotools/. Local dev and preview stay at /.
  base: process.env.GITHUB_PAGES === "true" ? "/audiotools/" : "/",
  plugins: [copyOrtAssets(), offlineWorker(), ...(process.env.GITHUB_PAGES === "true" ? [] : [localAudioFiles()])],
  optimizeDeps: { exclude: ["onnxruntime-web"] },
  worker: { format: "es" },
  server: { headers: isolationHeaders },
  preview: { headers: isolationHeaders },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
