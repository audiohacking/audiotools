import { demucsCapability } from "./capabilities";
import {
  ACCEPTED_EXTENSIONS,
  CONTROL_GROUPS,
  MAX_FILE_BYTES,
  PRESET_COPY,
  SPEED_UP_DEFAULT,
  SPEED_UP_PERCENTS,
  WARN_FILE_BYTES,
  presetSettings,
  type Control,
  type NumberControl,
  type PresetId,
  type Settings,
} from "./presets";
import { inspectAudio, inspectCompare, inspectSections, inspectStatus } from "./audio/inspect";
import { listFileMarks } from "./audio/metadata";
import { BATCH_SETTINGS, finishStemAudio, processBatch, stemStripDefault } from "./audio/batch";
import { stripAudio } from "./audio/strip";
import {
  NASUNO_KNOBS,
  NASUNO_PRESETS,
  NASUNO_RAW_CONTROLS,
  nasunoSettingsFromPreset,
  type NasunoPresetId,
  type NasunoRawKey,
  type NasunoSettings,
} from "./audio/nasuno-controls";
import { paintCompare, type CompareSection, type DetectSection } from "./audio/report";
import { anonymize, type ProgressUpdate } from "./audio/pipeline";
import { changePitch, clampSemitones } from "./audio/pitch";
import { parseDemucsModel, type DemucsModel } from "./audio/demucs";
import { splitStems, type SplitStem, type StemLayout } from "./audio/split";
import { downloadYoutube, downloadYoutubeAudio, lookupYoutube, parseYoutubeId, type YoutubeKind, type YoutubeListing } from "./audio/youtube";
import { installDevApi, localDevHost } from "./dev-api";
import { bindInstallButton, registerOfflineApp } from "./offline";
import { linkComparePlayers, mountWavePlayer, toggleVisiblePlayback } from "./audio/wave-player";
import "./style.css";

const PRIMARY_KEYS = new Set(["pitchSemitones", "speedFactor"]);
const PRESETS: PresetId[] = ["subtle", "moderate", "aggressive", "instrumental", "speedup"];
const PRESET_LABELS: Record<PresetId, string> = {
  subtle: "Subtle",
  moderate: "Moderate",
  aggressive: "Aggressive",
  instrumental: "Instrumental",
  speedup: "Speed up",
};

interface CompleteMessage {
  id: number;
  type: "complete";
  name: string;
  wav: ArrayBuffer;
  notes: string[];
  log: string[];
}

interface ProgressMessage {
  id: number;
  type: "progress";
  progress: ProgressUpdate;
}

interface ErrorMessage {
  id: number;
  type: "error";
  error: { message: string };
}

interface AbortedMessage {
  id: number;
  type: "aborted";
}

interface FallbackMessage {
  id: number;
  type: "fallback-main";
}

type WorkerMessage = CompleteMessage | ProgressMessage | ErrorMessage | AbortedMessage | FallbackMessage;

const app = document.querySelector("#app");
if (!app) throw new Error("Missing app root.");

const capability = demucsCapability();
let selected: PresetId | "custom" = "moderate";
let speedPercent: number = SPEED_UP_DEFAULT;
let file: File | null = null;
let worker: Worker | null = null;
let mainAbort: AbortController | null = null;
let jobId = 0;
let lastPhase = "";
let objectUrl: string | null = null;
let stripFile: File | null = null;
let stripUrl: string | null = null;
const logLines: string[] = [];

app.innerHTML = `
  <header class="top">
    <div>
      <h1>AudioTools</h1>
      <p class="lede">WASM Audio tools for AI Audio Hackers</p>
      <button type="button" id="install-app" class="install" hidden>Install app</button>
    </div>
    <div class="tabs" role="tablist" aria-label="Tools">
      <button type="button" role="tab" id="tab-detect" aria-controls="panel-detect" aria-selected="true">Detect</button>
      <button type="button" role="tab" id="tab-strip" aria-controls="panel-strip" aria-selected="false">Strip</button>
      <button type="button" role="tab" id="tab-anonymize" aria-controls="panel-anonymize" aria-selected="false">Anonymize</button>
      <button type="button" role="tab" id="tab-split" aria-controls="panel-split" aria-selected="false">Split</button>
      <button type="button" role="tab" id="tab-pitch" aria-controls="panel-pitch" aria-selected="false">Pitch</button>
      <button type="button" role="tab" id="tab-download" aria-controls="panel-download" aria-selected="false">YT</button>
    </div>
  </header>
  <div id="panel-anonymize" role="tabpanel" aria-labelledby="tab-anonymize" hidden>
    <div class="workspace">
      <div class="stage">
        <div id="controls">
          <div class="drop" id="drop" tabindex="0" role="button" aria-label="Choose an audio file">
            <div>
              <strong id="drop-title">Drop a file here</strong>
              <span class="muted" id="drop-hint">or click to browse · MP3, WAV, FLAC, M4A, and more · 250 MB</span>
            </div>
            <span class="drop-actions">
              <button class="drop-action" id="drop-download" type="button" hidden>Download</button>
              <button class="drop-action" id="drop-action" type="button">Browse</button>
            </span>
          </div>
          <input id="file" type="file" accept=".mp3,.wav,.ogg,.flac,.m4a,.aac,.webm,audio/*" hidden />
          ${youtubeSource("anonymize")}
          <p class="file-meta" id="file-meta"></p>
          <div class="presets" id="presets" role="radiogroup" aria-label="Preset"></div>
          <p class="copy" id="preset-copy"></p>
          <p class="note" id="capability" hidden></p>
          <div class="choices" id="anonymize-model" role="group" aria-label="Separation model">
            <button type="button" data-model="htdemucs" aria-pressed="true">Standard</button>
            <button type="button" data-model="htdemucs_ft" aria-pressed="false">Fine-tuned</button>
          </div>
          <p class="hint" id="anonymize-model-hint"></p>
          <div class="panel" id="speed-panel" hidden>
            <div class="levels" id="levels" role="group" aria-label="Speed-up level"></div>
            <div class="bpm">
              <label>Original BPM
                <input id="bpm" type="number" min="1" max="400" step="0.01" placeholder="optional" />
              </label>
              <p class="hint" id="bpm-out"></p>
            </div>
          </div>
          <div class="essentials" id="essentials"></div>
          <div class="actions">
            <button class="primary" id="run" type="button" disabled>Anonymize it!</button>
            <button class="ghost" id="abort" type="button" hidden>Abort processing</button>
          </div>
          <details id="advanced" class="advanced">
            <summary>Advanced settings</summary>
            <div id="groups"></div>
          </details>
        </div>
        <div id="player" class="wave-player" hidden></div>
        <div class="track" id="track" hidden><div id="bar"></div></div>
        <p class="status" id="status" aria-live="polite"></p>
        <pre class="log" id="log" hidden></pre>
        <section class="result" id="result" hidden>
          <h2>Anonymization complete</h2>
          <p>Your anonymized track is ready!</p>
          <p><a id="download" download>Download now</a></p>
          <ul class="notes" id="notes"></ul>
        </section>
      </div>
    </div>
  </div>
  <div id="panel-detect" role="tabpanel" aria-labelledby="tab-detect">
    <div class="workspace">
      <div class="stage">
        <div class="drop" id="detect-drop" tabindex="0" role="button" aria-label="Choose an audio file to inspect">
          <div>
            <strong id="detect-title">Drop a file here</strong>
            <span class="muted" id="detect-hint">or click to browse · MP3, WAV, FLAC, M4A, and more · 250 MB</span>
          </div>
          <span class="drop-actions">
            <button class="drop-action" id="detect-source-download" type="button" hidden>Download</button>
            <button class="drop-action" id="detect-action" type="button">Browse</button>
          </span>
        </div>
        <input id="detect-file" type="file" accept=".mp3,.wav,.ogg,.flac,.m4a,.aac,.webm,audio/*" hidden />
        ${youtubeSource("detect")}
        <p class="file-meta" id="detect-meta"></p>
        <section class="report file-tags" id="detect-tags" hidden></section>
        <div class="actions">
          <button class="primary" id="detect-run" type="button" disabled>Detect</button>
        </div>
        <p class="status" id="detect-status" aria-live="polite"></p>
        <section class="report" id="detect-report" hidden></section>
      </div>
    </div>
  </div>
  <div id="panel-strip" role="tabpanel" aria-labelledby="tab-strip" hidden>
    <div class="workspace">
      <div class="stage">
        <div class="drop" id="strip-drop" tabindex="0" role="button" aria-label="Choose audio or a ZIP of stems to strip">
          <div>
            <strong id="strip-title">Drop a file here</strong>
            <span class="muted" id="strip-hint">or click to browse · audio, or a ZIP of MP3/WAV stems</span>
          </div>
          <span class="drop-actions">
            <button class="drop-action" id="strip-source-download" type="button" hidden>Download</button>
            <button class="drop-action" id="strip-action" type="button">Browse</button>
          </span>
        </div>
        <input id="strip-file" type="file" accept=".mp3,.wav,.ogg,.flac,.m4a,.aac,.webm,.zip,audio/*,application/zip" hidden />
        ${youtubeSource("strip")}
        <p class="file-meta" id="strip-meta"></p>
        <section class="report file-tags" id="strip-tags" hidden></section>
        <div class="choices" id="nasuno-presets" role="group" aria-label="Strip preset"></div>
        <details id="strip-advanced" class="advanced">
          <summary>Advanced settings</summary>
          <div id="nasuno-panel">
            <label class="check">
              <input id="nasuno-bypass" type="checkbox" />
              <span>Bypass the signal chain</span>
            </label>
            <div class="nasuno-knobs" id="nasuno-knobs"></div>
            <p class="hint">Raw controls override one stage. Leave a field blank to keep the knob value.</p>
            <div class="nasuno-knobs" id="nasuno-raw"></div>
          </div>
        </details>
        <label class="check">
          <input id="strip-compare" type="checkbox" checked />
          <span>Detect before and after</span>
        </label>
        <div class="actions">
          <button class="primary" id="strip-run" type="button" disabled>Strip</button>
        </div>
        <section class="stems" id="strip-stems" hidden></section>
        <div id="strip-players" class="compare-players" hidden>
          <div class="compare-track">
            <span class="compare-track-label">Before</span>
            <div id="strip-before-player"></div>
          </div>
          <div class="compare-track">
            <span class="compare-track-label">After</span>
            <div id="strip-after-player"></div>
          </div>
        </div>
        <section class="report" id="strip-report" hidden></section>
        <p class="status" id="strip-status" aria-live="polite"></p>
        <section class="result" id="strip-result" hidden>
          <h2 id="strip-result-title">Stripped</h2>
          <p id="strip-summary"></p>
          <ul class="notes" id="strip-removed"></ul>
          <p class="result-actions">
            <a id="strip-download" download>Download now</a>
            <button class="ghost" id="strip-reuse" type="button">Use this file</button>
          </p>
        </section>
      </div>
    </div>
  </div>
  <div id="panel-split" role="tabpanel" aria-labelledby="tab-split" hidden>
    <div class="workspace">
      <div class="stage">
        <div class="drop" id="split-drop" tabindex="0" role="button" aria-label="Choose an audio file to split">
          <div>
            <strong id="split-title">Drop a file here</strong>
            <span class="muted" id="split-hint">or click to browse · MP3, WAV, FLAC, M4A, and more · 250 MB</span>
          </div>
          <span class="drop-actions">
            <button class="drop-action" id="split-source-download" type="button" hidden>Download</button>
            <button class="drop-action" id="split-action" type="button">Browse</button>
          </span>
        </div>
        <input id="split-file" type="file" accept=".mp3,.wav,.ogg,.flac,.m4a,.aac,.webm,audio/*" hidden />
        ${youtubeSource("split")}
        <p class="file-meta" id="split-meta"></p>
        <div class="choices" id="split-layout" role="group" aria-label="Stem layout">
          <button type="button" data-layout="four" aria-pressed="true">Four stems</button>
          <button type="button" data-layout="pair" aria-pressed="false">Vocals and instrumental</button>
        </div>
        <p class="hint" id="split-layout-hint">Drums, bass, other, and vocals, each as its own file.</p>
        <div class="choices" id="split-model" role="group" aria-label="Separation model">
          <button type="button" data-model="htdemucs" aria-pressed="true">Standard</button>
          <button type="button" data-model="htdemucs_ft" aria-pressed="false">Fine-tuned</button>
        </div>
        <p class="hint" id="split-model-hint"></p>
        <p class="note" id="split-capability" hidden></p>
        <div class="actions">
          <button class="primary" id="split-run" type="button" disabled>Split stems</button>
          <button class="ghost" id="split-abort" type="button" hidden>Abort processing</button>
        </div>
        <div class="track" id="split-track" hidden><div id="split-bar"></div></div>
        <p class="status" id="split-status" aria-live="polite"></p>
        <section class="stems" id="split-stems" hidden></section>
        <p class="fine">Stems are 44.1 kHz WAV files.</p>
      </div>
    </div>
  </div>
  <div id="panel-pitch" role="tabpanel" aria-labelledby="tab-pitch" hidden>
    <div class="workspace">
      <div class="stage">
        <div class="drop" id="pitch-drop" tabindex="0" role="button" aria-label="Choose an audio file to pitch-shift">
          <div>
            <strong id="pitch-title">Drop a file here</strong>
            <span class="muted" id="pitch-hint">or click to browse · MP3, WAV, FLAC, M4A, and more · 250 MB</span>
          </div>
          <span class="drop-actions">
            <button class="drop-action" id="pitch-source-download" type="button" hidden>Download</button>
            <button class="drop-action" id="pitch-action" type="button">Browse</button>
          </span>
        </div>
        <input id="pitch-file" type="file" accept=".mp3,.wav,.ogg,.flac,.m4a,.aac,.webm,audio/*" hidden />
        ${youtubeSource("pitch")}
        <p class="file-meta" id="pitch-meta"></p>
        <div class="choices" id="pitch-steps" role="group" aria-label="Semitone shortcuts"></div>
        <label class="control pitch-amount">Semitones
          <input id="pitch-semitones" type="number" min="-12" max="12" step="0.5" value="-2" />
        </label>
        <p class="hint">Negative lowers the pitch. The range is −12 to +12.</p>
        <div class="actions">
          <button class="primary" id="pitch-run" type="button" disabled>Shift pitch</button>
          <button class="ghost" id="pitch-abort" type="button" hidden>Abort processing</button>
        </div>
        <div id="pitch-player" class="wave-player" hidden></div>
        <div class="track" id="pitch-track" hidden><div id="pitch-bar"></div></div>
        <p class="status" id="pitch-status" aria-live="polite"></p>
        <section class="result" id="pitch-result" hidden>
          <h2>Pitch shifted</h2>
          <p id="pitch-summary"></p>
          <p><a id="pitch-download" download>Download now</a></p>
        </section>
      </div>
    </div>
  </div>
  <div id="panel-download" role="tabpanel" aria-labelledby="tab-download" hidden>
    <div class="workspace">
      <div class="stage">
        <label class="control url-field">YouTube link
          <input id="download-url" type="url" inputmode="url" placeholder="https://www.youtube.com/watch?v=…" autocomplete="off" />
        </label>
        <div class="choices" id="download-kind" role="group" aria-label="Download type">
          <button type="button" data-kind="audio" aria-pressed="true">Audio</button>
          <button type="button" data-kind="video" aria-pressed="false">Video</button>
        </div>
        <label class="control url-field">Quality
          <select id="download-quality" disabled></select>
        </label>
        <div class="actions">
          <button class="primary" id="download-run" type="button">Fetch audio</button>
          <button class="ghost" id="download-abort" type="button" hidden>Abort processing</button>
        </div>
        <div id="download-player" class="wave-player" hidden></div>
        <video id="download-video" class="yt-video" controls playsinline hidden></video>
        <div class="track" id="download-track" hidden><div id="download-bar"></div></div>
        <p class="status" id="download-status" aria-live="polite"></p>
        <section class="result" id="download-result" hidden>
          <h2 id="download-result-title">Audio ready</h2>
          <p id="download-summary"></p>
          <p><a id="download-file" download>Download now</a></p>
        </section>
        <p class="fine">If this fails, try again later.</p>
      </div>
    </div>
  </div>
`;

document.body.insertAdjacentHTML("beforeend", `
  <footer class="site-footer">
    <p>No Cloud. Your files never leave this device. Processing is 100% local WASM/JS</p>
  </footer>
`);

const MODEL_KEY = "audiotools-demucs";
let demucsModel: DemucsModel = "htdemucs";
try {
  demucsModel = parseDemucsModel(localStorage.getItem(MODEL_KEY));
} catch {
  demucsModel = "htdemucs";
}

function modelHint(model: DemucsModel): string {
  return model === "htdemucs_ft"
    ? "First use downloads the fine-tuned fp16 Demucs models, about 660 MB."
    : "First use downloads the Demucs model, about 302 MiB.";
}

function paintDemucsModel() {
  for (const id of ["anonymize-model", "split-model"]) {
    const row = byId(id);
    for (const button of row.querySelectorAll<HTMLButtonElement>("button")) {
      button.setAttribute("aria-pressed", button.dataset.model === demucsModel ? "true" : "false");
    }
    byId(`${id}-hint`).textContent = modelHint(demucsModel);
  }
}

function bindDemucsModel() {
  paintDemucsModel();
  for (const id of ["anonymize-model", "split-model"]) {
    byId(id).addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof HTMLButtonElement) || target.disabled) return;
      if (target.dataset.model !== "htdemucs" && target.dataset.model !== "htdemucs_ft") return;
      demucsModel = target.dataset.model;
      try {
        localStorage.setItem(MODEL_KEY, demucsModel);
      } catch {
        /* The choice still applies for this page. */
      }
      paintDemucsModel();
    });
  }
}

const controls = byId("controls");
const drop = byId("drop");
const dropTitle = byId("drop-title");
const dropHint = byId("drop-hint");
const dropAction = byId("drop-action") as HTMLButtonElement;
const dropDownload = byId("drop-download") as HTMLButtonElement;
const fileInput = byId("file") as HTMLInputElement;
const fileMeta = byId("file-meta");
let sourceFile: File | null = null;
let sourceUrl: string | null = null;
const sourceViews: Array<(next: File | null) => void> = [];
const essentials = byId("essentials");
const capabilityNote = byId("capability");
const track = byId("track");
const presetRow = byId("presets");
const presetCopy = byId("preset-copy");
const speedPanel = byId("speed-panel");
const levelRow = byId("levels");
const bpmInput = byId("bpm") as HTMLInputElement;
const bpmOut = byId("bpm-out");
const groups = byId("groups");
const runButton = byId("run") as HTMLButtonElement;
const abortButton = byId("abort") as HTMLButtonElement;
const bar = byId("bar") as HTMLDivElement;
const status = byId("status");
const logNode = byId("log");
const result = byId("result");
const player = mountWavePlayer(byId("player"));
const download = byId("download") as HTMLAnchorElement;
const notes = byId("notes");

for (const id of PRESETS) {
  const button = document.createElement("button");
  button.type = "button";
  button.role = "radio";
  button.dataset.preset = id;
  button.textContent = PRESET_LABELS[id];
  button.addEventListener("click", () => applyPreset(id));
  presetRow.append(button);
}

for (const percent of SPEED_UP_PERCENTS) {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.speed = String(percent);
  button.textContent = `${percent}%`;
  button.addEventListener("click", () => {
    speedPercent = percent;
    applyPreset("speedup");
  });
  levelRow.append(button);
}

for (const group of CONTROL_GROUPS) {
  const primary = group.controls.filter((control) => control.kind === "number" && PRIMARY_KEYS.has(control.key));
  const rest = group.controls.filter((control) => !(control.kind === "number" && PRIMARY_KEYS.has(control.key)));
  for (const control of primary) essentials.append(renderControl(control));
  if (rest.length === 0) continue;
  const section = document.createElement("details");
  section.className = "group";
  const title = document.createElement("summary");
  title.textContent = group.title;
  const body = document.createElement("div");
  body.className = "group-body";
  for (const control of rest) body.append(renderControl(control));
  section.append(title, body);
  groups.append(section);
}

if (!capability.allowed && capability.reason) {
  capabilityNote.hidden = false;
  capabilityNote.textContent = `${capability.reason} Lyric bypass is skipped, and Hard falls back to Light.`;
  const hard = groups.querySelector<HTMLButtonElement>('[data-key="instrumentalMode"][data-value="hard"]');
  const lyric = groups.querySelector<HTMLInputElement>('[data-key="lyricBypass"]');
  if (hard) {
    hard.disabled = true;
    hard.title = capability.reason;
  }
  if (lyric) {
    lyric.disabled = true;
    lyric.title = capability.reason;
  }
}

drop.addEventListener("click", (event) => {
  if (event.target instanceof HTMLElement && event.target.closest(".drop-action")) return;
  fileInput.click();
});
drop.addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    fileInput.click();
  }
});
drop.addEventListener("dragover", (event) => {
  event.preventDefault();
  drop.classList.add("hot");
});
drop.addEventListener("dragleave", () => drop.classList.remove("hot"));
drop.addEventListener("drop", (event) => {
  event.preventDefault();
  drop.classList.remove("hot");
  const next = event.dataTransfer?.files?.[0];
  if (next) chooseFile(next);
});
fileInput.addEventListener("change", () => {
  const next = fileInput.files?.[0];
  if (next) chooseFile(next);
});
bpmInput.addEventListener("input", updateBpm);
runButton.addEventListener("click", start);
abortButton.addEventListener("click", abort);
controls.addEventListener("input", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement) || !target.dataset.key) return;
  if (selected !== "custom") markCustom();
});
controls.addEventListener("click", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLButtonElement) || target.dataset.key !== "instrumentalMode") return;
  for (const button of groups.querySelectorAll<HTMLButtonElement>('[data-key="instrumentalMode"]')) {
    button.setAttribute("aria-pressed", button === target ? "true" : "false");
  }
  markCustom();
});

applyPreset("moderate");
bindYoutubeSource("anonymize", chooseFile);
bindDetect();
bindStrip();
bindDemucsModel();
bindSplit();
bindPitch();
bindDownload();

window.addEventListener("keydown", (event) => {
  if (event.code !== "Space" || event.repeat) return;
  const target = event.target;
  if (target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable='true']")) return;
  if (!toggleVisiblePlayback()) return;
  event.preventDefault();
}, true);

function byId(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node;
}

function renderControl(control: Control): HTMLElement {
  if (control.kind === "segmented") {
    const wrap = document.createElement("div");
    wrap.className = "control";
    const label = document.createElement("span");
    label.textContent = control.label;
    const row = document.createElement("div");
    row.className = "segmented";
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", control.label);
    for (const option of control.options) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.key = control.key;
      button.dataset.value = option.value;
      button.textContent = option.label;
      button.setAttribute("aria-pressed", "false");
      row.append(button);
    }
    wrap.append(label, row, hint(control.hint));
    return wrap;
  }
  if (control.kind === "checkbox") {
    const label = document.createElement("label");
    label.className = "check";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.dataset.key = control.key;
    const text = document.createElement("span");
    text.textContent = control.label;
    label.append(input, text);
    const wrap = document.createElement("div");
    wrap.className = "control";
    wrap.append(label);
    if (control.hint) wrap.append(hint(control.hint));
    return wrap;
  }
  return renderNumber(control);
}

function renderNumber(control: NumberControl): HTMLElement {
  const label = document.createElement("label");
  label.className = "control";
  const text = document.createElement("span");
  text.textContent = control.label;
  const input = document.createElement("input");
  input.type = "number";
  input.min = String(control.min);
  input.max = String(control.max);
  input.step = String(control.step);
  input.dataset.key = control.key;
  if (control.scale) input.dataset.scale = String(control.scale);
  if (control.nullable) input.dataset.nullable = "true";
  if (control.placeholder) input.placeholder = control.placeholder;
  label.append(text, input);
  if (control.hint) label.append(hint(control.hint));
  return label;
}

function hint(text: string | undefined): HTMLElement {
  const node = document.createElement("p");
  node.className = "hint";
  node.textContent = text ?? "";
  if (!text) node.hidden = true;
  return node;
}

function applyPreset(id: PresetId) {
  selected = id;
  if (id === "speedup") speedPercent = SPEED_UP_PERCENTS.includes(speedPercent as (typeof SPEED_UP_PERCENTS)[number]) ? speedPercent : SPEED_UP_DEFAULT;
  writeSettings(presetSettings(id, speedPercent));
  paintPresets();
  updateBpm();
}

function writeSettings(settings: Settings) {
  for (const input of controls.querySelectorAll<HTMLInputElement>("input[data-key]")) {
    const key = input.dataset.key as keyof Settings;
    const value = settings[key];
    if (input.type === "checkbox") {
      input.checked = Boolean(value);
      continue;
    }
    const scale = Number(input.dataset.scale ?? 1);
    if (value == null) input.value = "";
    else input.value = formatNumber(Number(value), scale);
  }
  for (const button of groups.querySelectorAll<HTMLButtonElement>('[data-key="instrumentalMode"]')) {
    button.setAttribute("aria-pressed", button.dataset.value === settings.instrumentalMode ? "true" : "false");
  }
}

function formatNumber(value: number, scale: number): string {
  const shown = Math.round(value * scale * 1000) / 1000;
  return String(shown);
}

function readSettings(): Settings {
  const raw: Partial<Settings> = {};
  for (const input of controls.querySelectorAll<HTMLInputElement>("input[data-key]")) {
    const key = input.dataset.key as keyof Settings;
    if (input.type === "checkbox") {
      (raw as Record<string, boolean>)[key] = input.checked;
      continue;
    }
    const scale = Number(input.dataset.scale ?? 1);
    if (input.dataset.nullable === "true" && input.value.trim() === "") {
      (raw as Record<string, null>)[key] = null;
      continue;
    }
    (raw as Record<string, number>)[key] = Number(input.value) / scale;
  }
  const pressed = controls.querySelector<HTMLButtonElement>('[data-key="instrumentalMode"][aria-pressed="true"]');
  raw.instrumentalMode = (pressed?.dataset.value as Settings["instrumentalMode"]) ?? "off";
  return raw as Settings;
}

function paintPresets() {
  for (const button of presetRow.querySelectorAll<HTMLButtonElement>("button")) {
    const on = button.dataset.preset === selected;
    button.setAttribute("aria-checked", on ? "true" : "false");
  }
  for (const button of levelRow.querySelectorAll<HTMLButtonElement>("button")) {
    button.setAttribute("aria-pressed", Number(button.dataset.speed) === speedPercent && selected === "speedup" ? "true" : "false");
  }
  speedPanel.hidden = selected !== "speedup";
  presetCopy.textContent = selected === "custom" ? "Custom settings. Choosing a preset resets every control." : PRESET_COPY[selected];
}

function markCustom() {
  selected = "custom";
  paintPresets();
}

function updateBpm() {
  const bpm = Number(bpmInput.value);
  const speed = Number((controls.querySelector<HTMLInputElement>('[data-key="speedFactor"]')?.value ?? "100")) / 100;
  bpmOut.textContent = Number.isFinite(bpm) && bpm > 0 ? `After this speed-up the tempo is ${(bpm * speed).toFixed(2)} BPM. Set it back in Suno Studio.` : "";
}

function watchSource(view: (next: File | null) => void) {
  sourceViews.push(view);
  view(sourceFile);
}

function setSourceFile(next: File | null) {
  sourceFile = next;
  if (sourceUrl) URL.revokeObjectURL(sourceUrl);
  sourceUrl = next ? URL.createObjectURL(next) : null;
  if (!next) {
    for (const input of document.querySelectorAll<HTMLInputElement>('input[type="file"]')) input.value = "";
  }
  for (const view of sourceViews) view(next);
}

function downloadSourceFile() {
  if (!sourceFile || !sourceUrl) return;
  const link = document.createElement("a");
  link.href = sourceUrl;
  link.download = sourceFile.name;
  link.click();
}

function bindDropActions(downloadButton: HTMLButtonElement, actionButton: HTMLButtonElement, openPicker: () => void) {
  downloadButton.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    downloadSourceFile();
  });
  actionButton.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (sourceFile) setSourceFile(null);
    else openPicker();
  });
}

function paintDropActions(downloadButton: HTMLButtonElement, actionButton: HTMLButtonElement, loaded: boolean) {
  downloadButton.hidden = !loaded;
  actionButton.textContent = loaded ? "Clear" : "Browse";
}

function sourceWarning(next: File): string {
  return next.size > WARN_FILE_BYTES ? "Above 80 MB, processing may be slow or run out of memory." : "";
}

bindDropActions(dropDownload, dropAction, () => fileInput.click());

function chooseFile(next: File) {
  const problem = fileProblem(next);
  if (problem) {
    fileMeta.textContent = problem;
    fileMeta.className = "file-meta error";
    return;
  }
  setSourceFile(next);
}

watchSource((next) => {
  file = next;
  runButton.disabled = !next;
  if (!next) {
    drop.classList.remove("ready");
    dropTitle.textContent = "Drop a file here";
    dropHint.textContent = "or click to browse · MP3, WAV, FLAC, M4A, and more · 250 MB";
    fileMeta.textContent = "";
    fileMeta.className = "file-meta";
    paintDropActions(dropDownload, dropAction, false);
    return;
  }
  drop.classList.add("ready");
  dropTitle.textContent = next.name;
  dropHint.textContent = `${(next.size / (1024 * 1024)).toFixed(1)} MB`;
  const warning = sourceWarning(next);
  fileMeta.textContent = warning;
  fileMeta.className = warning ? "file-meta warn" : "file-meta";
  paintDropActions(dropDownload, dropAction, true);
});

function setBusy(busy: boolean) {
  runButton.disabled = busy || !file;
  abortButton.hidden = !busy;
  track.hidden = !busy;
  for (const node of controls.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button")) {
    if (node.id === "run" || node.id === "abort") continue;
    const locked = !capability.allowed && (node.dataset.value === "hard" || node.dataset.key === "lyricBypass");
    node.disabled = busy || locked;
  }
  for (const button of presetRow.querySelectorAll("button")) (button as HTMLButtonElement).disabled = busy;
  for (const button of levelRow.querySelectorAll("button")) (button as HTMLButtonElement).disabled = busy;
}

function pushLog(line: string) {
  logLines.push(line);
  logNode.hidden = false;
  logNode.textContent = logLines.join("\n");
  logNode.scrollTop = logNode.scrollHeight;
}

function start() {
  if (!file) return;
  result.hidden = true;
  player.host.hidden = true;
  player.pause();
  logLines.length = 0;
  lastPhase = "";
  logNode.hidden = true;
  logNode.textContent = "";
  notes.replaceChildren();
  bar.style.width = "0%";
  status.textContent = "Input";
  status.className = "status";
  setBusy(true);
  mainAbort = new AbortController();
  jobId += 1;
  const id = jobId;
  const current = file;
  void current.arrayBuffer().then((buffer) => {
    if (id !== jobId) return;
    worker ??= new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<WorkerMessage>) => onWorker(event.data);
    const copy = buffer.slice(0);
    worker.postMessage(
      {
        id,
        task: "anonymize",
        fileName: current.name,
        fileBuffer: copy,
        presetId: selected,
        settings: readSettings(),
        model: demucsModel,
      },
      [copy],
    );
  });
}

function abort() {
  mainAbort?.abort();
  worker?.postMessage({ id: jobId, command: "abort" });
  jobId += 1;
  setBusy(false);
  status.textContent = "Processing aborted.";
  pushLog("Processing aborted.");
}

function applyProgress(progress: ProgressUpdate) {
  bar.style.width = `${Math.round(progress.fraction * 100)}%`;
  status.textContent = progress.message;
  if (progress.phase !== lastPhase) {
    lastPhase = progress.phase;
    pushLog(progress.message);
  }
}

async function runLocally(id: number) {
  if (!file || id !== jobId) return;
  const signal = mainAbort?.signal;
  const current = file;
  try {
    const bytes = await current.arrayBuffer();
    if (id !== jobId || signal?.aborted) return;
    const result = await anonymize({
      fileName: current.name,
      bytes,
      presetId: selected,
      settings: readSettings(),
      model: demucsModel,
      signal,
      demucs: capability,
      onProgress: (progress) => {
        if (id === jobId) applyProgress(progress);
      },
    });
    if (id !== jobId || signal?.aborted) return;
    showReady({
      name: result.fileName,
      wav: result.wav,
      notes: result.notes,
      log: result.log,
    });
  } catch (error) {
    if (id !== jobId || signal?.aborted) return;
    const message = error instanceof Error ? error.message : String(error);
    setBusy(false);
    status.textContent = message;
    status.className = "status error";
    pushLog(message);
  }
}

function showReady(message: { name: string; wav: ArrayBuffer; notes: string[]; log: string[] }) {
  setBusy(false);
  bar.style.width = "100%";
  status.textContent = "Anonymization complete";
  for (const line of message.log) {
    if (!logLines.includes(line)) pushLog(line);
  }
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  const blob = new Blob([message.wav], { type: "audio/wav" });
  objectUrl = URL.createObjectURL(blob);
  download.href = objectUrl;
  download.download = message.name;
  download.textContent = `Download now · ${message.name}`;
  notes.replaceChildren();
  for (const note of message.notes) {
    const item = document.createElement("li");
    item.textContent = note;
    notes.append(item);
  }
  result.hidden = false;
  player.host.hidden = false;
  void player.load(objectUrl).catch(() => {});
}

async function showFileTags(target: HTMLElement, file: File, current: () => boolean) {
  const bytes = await file.arrayBuffer();
  if (!current()) return;
  const marks = listFileMarks(bytes, file.name);
  target.replaceChildren();
  if (marks.tags.length === 0) {
    target.hidden = true;
    return;
  }
  const list = document.createElement("ul");
  list.className = "tag-list";
  for (const tag of marks.tags) {
    const item = document.createElement("li");
    item.textContent = tag;
    list.append(item);
  }
  target.append(list);
  target.hidden = false;
}

function renderStripReport(target: HTMLElement, compare: CompareSection[], sections: DetectSection[]) {
  target.replaceChildren();
  if (compare.length) paintCompare(target, compare);
  for (const section of sections) target.append(reportSection(section));
  target.hidden = compare.length === 0 && sections.length === 0;
}

function renderReport(target: HTMLElement, sections: DetectSection[]) {
  target.replaceChildren();
  for (const section of sections) target.append(reportSection(section));
  target.hidden = sections.length === 0;
}

function reportSection(section: DetectSection): HTMLElement {
  const block = document.createElement("section");
  const heading = document.createElement("h3");
  heading.textContent = section.title;
  const list = document.createElement("ul");
  for (const line of section.lines) {
    const item = document.createElement("li");
    item.textContent = line;
    list.append(item);
  }
  block.append(heading, list);
  return block;
}

function fileFromBytes(bytes: ArrayBuffer, fileName: string, mime: string): File {
  return new File([bytes], fileName, { type: mime });
}

function bindDetect() {
  const detectDrop = byId("detect-drop");
  const detectTitle = byId("detect-title");
  const detectHint = byId("detect-hint");
  const detectAction = byId("detect-action") as HTMLButtonElement;
  const detectDownloadSource = byId("detect-source-download") as HTMLButtonElement;
  const detectInput = byId("detect-file") as HTMLInputElement;
  const detectMeta = byId("detect-meta");
  const detectTags = byId("detect-tags");
  let detectTagJob = 0;
  const detectButton = byId("detect-run") as HTMLButtonElement;
  const detectStatus = byId("detect-status");
  const detectReport = byId("detect-report");
  let detectFile: File | null = null;

  const setDetectBusy = (busy: boolean) => {
    detectButton.disabled = busy || !detectFile;
  };

  const choose = (next: File) => {
    const problem = fileProblem(next);
    if (problem) {
      detectMeta.textContent = problem;
      detectMeta.className = "file-meta error";
      return;
    }
    setSourceFile(next);
  };

  watchSource((next) => {
    detectFile = next;
    setDetectBusy(false);
    detectReport.hidden = true;
    detectReport.replaceChildren();
    detectStatus.textContent = "";
    if (!next) {
      detectDrop.classList.remove("ready");
      detectTitle.textContent = "Drop a file here";
      detectHint.textContent = "or click to browse · MP3, WAV, FLAC, M4A, and more · 250 MB";
      detectMeta.textContent = "";
      detectMeta.className = "file-meta";
      detectTags.hidden = true;
      detectTags.replaceChildren();
      paintDropActions(detectDownloadSource, detectAction, false);
      return;
    }
    detectDrop.classList.add("ready");
    detectTitle.textContent = next.name;
    detectHint.textContent = `${(next.size / (1024 * 1024)).toFixed(1)} MB`;
    const warning = sourceWarning(next);
    detectMeta.textContent = warning;
    detectMeta.className = warning ? "file-meta warn" : "file-meta";
    paintDropActions(detectDownloadSource, detectAction, true);
    const tagJob = ++detectTagJob;
    void showFileTags(detectTags, next, () => tagJob === detectTagJob);
  });
  bindDropActions(detectDownloadSource, detectAction, () => detectInput.click());

  detectDrop.addEventListener("click", (event) => {
    if (event.target instanceof HTMLElement && event.target.closest(".drop-action")) return;
    detectInput.click();
  });
  detectDrop.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      detectInput.click();
    }
  });
  detectDrop.addEventListener("dragover", (event) => {
    event.preventDefault();
    detectDrop.classList.add("hot");
  });
  detectDrop.addEventListener("dragleave", () => detectDrop.classList.remove("hot"));
  detectDrop.addEventListener("drop", (event) => {
    event.preventDefault();
    detectDrop.classList.remove("hot");
    const next = event.dataTransfer?.files?.[0];
    if (next) choose(next);
  });
  detectInput.addEventListener("change", () => {
    const next = detectInput.files?.[0];
    if (next) choose(next);
  });
  bindYoutubeSource("detect", choose);

  detectButton.addEventListener("click", () => {
    if (!detectFile) return;
    const current = detectFile;
    setDetectBusy(true);
    detectReport.hidden = true;
    detectStatus.className = "status";
    detectStatus.textContent = "Checking the audio…";
    void (async () => {
      const bytes = await current.arrayBuffer();
      const result = await inspectAudio(bytes, current.name);
      renderReport(detectReport, inspectSections(result));
      detectStatus.textContent = inspectStatus(result);
    })()
      .catch((error) => {
        detectReport.hidden = true;
        detectStatus.className = "status error";
        detectStatus.textContent = error instanceof Error ? error.message : "Could not detect this file.";
      })
      .finally(() => setDetectBusy(false));
  });
}

function bindStrip() {
  const tabAnonymize = byId("tab-anonymize");
  const tabDetect = byId("tab-detect");
  const tabStrip = byId("tab-strip");
  const tabSplit = byId("tab-split");
  const tabPitch = byId("tab-pitch");
  const tabDownload = byId("tab-download");
  const panelAnonymize = byId("panel-anonymize");
  const panelDetect = byId("panel-detect");
  const panelStrip = byId("panel-strip");
  const panelSplit = byId("panel-split");
  const panelPitch = byId("panel-pitch");
  const panelDownload = byId("panel-download");
  const stripDrop = byId("strip-drop");
  const stripTitle = byId("strip-title");
  const stripHint = byId("strip-hint");
  const stripAction = byId("strip-action") as HTMLButtonElement;
  const stripDownloadSource = byId("strip-source-download") as HTMLButtonElement;
  const stripInput = byId("strip-file") as HTMLInputElement;
  const stripMeta = byId("strip-meta");
  const stripTags = byId("strip-tags");
  let stripTagJob = 0;
  const stripButton = byId("strip-run") as HTMLButtonElement;
  const stripStatus = byId("strip-status");
  const stripResult = byId("strip-result");
  const stripSummary = byId("strip-summary");
  const stripRemoved = byId("strip-removed");
  const stripPlayers = byId("strip-players");
  const stripStemsNode = byId("strip-stems");
  const stripBeforePlayer = mountWavePlayer(byId("strip-before-player"));
  const stripAfterPlayer = mountWavePlayer(byId("strip-after-player"));
  const stripStemUrls: string[] = [];
  const stripStemPlayers: ReturnType<typeof mountWavePlayer>[] = [];
  linkComparePlayers(stripBeforePlayer, stripAfterPlayer);
  let stripBeforeUrl: string | null = null;
  const stripDownload = byId("strip-download") as HTMLAnchorElement;
  const stripResultTitle = byId("strip-result-title");
  const stripCompare = byId("strip-compare") as HTMLInputElement;
  const stripReport = byId("strip-report");
  const nasunoPanel = byId("nasuno-panel");
  const nasunoPresets = byId("nasuno-presets");
  const nasunoBypass = byId("nasuno-bypass") as HTMLInputElement;
  const nasunoKnobs = byId("nasuno-knobs");
  const nasunoRaw = byId("nasuno-raw");
  const stripAdvanced = byId("strip-advanced") as HTMLDetailsElement;
  stripAdvanced.open = false;
  const stripReuse = byId("strip-reuse") as HTMLButtonElement;
  let stripOutput: File | null = null;
  let stripZip: File | null = null;
  let stripZipUrl: string | null = null;
  let nasunoSettings = BATCH_SETTINGS;
  const stripCompareLabel = stripCompare.closest("label");

  const hideStripPlayers = () => {
    stripBeforePlayer.pause();
    stripAfterPlayer.pause();
    stripPlayers.hidden = true;
  };

  const clearStripStems = () => {
    for (const player of stripStemPlayers) player.destroy();
    stripStemPlayers.length = 0;
    for (const url of stripStemUrls) URL.revokeObjectURL(url);
    stripStemUrls.length = 0;
    stripStemsNode.replaceChildren();
    stripStemsNode.hidden = true;
  };

  const paintNasuno = () => {
    for (const button of nasunoPresets.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", button.dataset.preset === nasunoSettings.preset ? "true" : "false");
    }
    nasunoBypass.checked = nasunoSettings.bypass;
    for (const knob of NASUNO_KNOBS) {
      const input = nasunoKnobs.querySelector<HTMLInputElement>(`[data-knob="${knob.key}"]`);
      if (input) input.value = String(nasunoSettings.params[knob.key]);
    }
    for (const control of NASUNO_RAW_CONTROLS) {
      const input = nasunoRaw.querySelector<HTMLInputElement>(`[data-raw="${control.key}"]`);
      if (!input) continue;
      const value = nasunoSettings.raw[control.key];
      input.value = value == null ? "" : String(value);
    }
  };

  for (const preset of Object.keys(NASUNO_PRESETS) as Array<Exclude<NasunoPresetId, "custom">>) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.preset = preset;
    button.textContent = NASUNO_PRESETS[preset].name;
    nasunoPresets.append(button);
  }
  for (const knob of NASUNO_KNOBS) {
    const label = document.createElement("label");
    label.textContent = `${knob.label}${knob.unit ? ` (${knob.unit})` : ""}`;
    const input = document.createElement("input");
    input.type = "number";
    input.min = String(knob.min);
    input.max = String(knob.max);
    input.step = String(knob.step);
    input.dataset.knob = knob.key;
    input.addEventListener("input", () => {
      const value = Number(input.value);
      if (!Number.isFinite(value)) return;
      nasunoSettings = {
        ...nasunoSettings,
        preset: "custom",
        params: { ...nasunoSettings.params, [knob.key]: value },
      };
      paintNasuno();
    });
    label.append(input);
    nasunoKnobs.append(label);
  }
  for (const control of NASUNO_RAW_CONTROLS) {
    const label = document.createElement("label");
    label.textContent = `${control.label}${control.unit ? ` (${control.unit})` : ""}`;
    const input = document.createElement("input");
    input.type = "number";
    input.min = String(control.min);
    input.max = String(control.max);
    input.step = String(control.step);
    input.placeholder = "knob";
    input.dataset.raw = control.key;
    input.addEventListener("input", () => {
      const raw = { ...nasunoSettings.raw };
      if (input.value.trim() === "") delete raw[control.key as NasunoRawKey];
      else {
        const value = Number(input.value);
        if (!Number.isFinite(value)) return;
        raw[control.key] = value;
      }
      nasunoSettings = { ...nasunoSettings, preset: "custom", raw };
      paintNasuno();
    });
    label.append(input);
    nasunoRaw.append(label);
  }
  nasunoPresets.addEventListener("click", (event) => {
    const button = event.target instanceof HTMLElement ? event.target.closest("button") : null;
    const preset = button?.dataset.preset;
    if (!preset || !(preset in NASUNO_PRESETS)) return;
    nasunoSettings = nasunoSettingsFromPreset(preset as Exclude<NasunoPresetId, "custom">);
    paintNasuno();
  });
  nasunoBypass.addEventListener("change", () => {
    nasunoSettings = { ...nasunoSettings, preset: "custom", bypass: nasunoBypass.checked };
    paintNasuno();
  });
  paintNasuno();

  const setStripBusy = (busy: boolean) => {
    stripButton.disabled = busy || (!stripFile && !stripZip);
    stripAction.disabled = busy;
    stripCompare.disabled = busy;
    nasunoBypass.disabled = busy;
    for (const button of nasunoPresets.querySelectorAll("button")) button.disabled = busy;
    for (const input of nasunoPanel.querySelectorAll("input")) input.disabled = busy;
  };

  const paintZipMode = (zip: boolean) => {
    nasunoPresets.hidden = zip;
    stripAdvanced.hidden = zip;
    if (stripCompareLabel) stripCompareLabel.hidden = zip;
  };

  const showTab = (name: "anonymize" | "detect" | "strip" | "split" | "pitch" | "download") => {
    panelAnonymize.hidden = name !== "anonymize";
    panelDetect.hidden = name !== "detect";
    panelStrip.hidden = name !== "strip";
    panelSplit.hidden = name !== "split";
    panelPitch.hidden = name !== "pitch";
    panelDownload.hidden = name !== "download";
    tabAnonymize.setAttribute("aria-selected", name === "anonymize" ? "true" : "false");
    tabDetect.setAttribute("aria-selected", name === "detect" ? "true" : "false");
    tabStrip.setAttribute("aria-selected", name === "strip" ? "true" : "false");
    tabSplit.setAttribute("aria-selected", name === "split" ? "true" : "false");
    tabPitch.setAttribute("aria-selected", name === "pitch" ? "true" : "false");
    tabDownload.setAttribute("aria-selected", name === "download" ? "true" : "false");
  };
  tabAnonymize.addEventListener("click", () => showTab("anonymize"));
  tabDetect.addEventListener("click", () => showTab("detect"));
  tabStrip.addEventListener("click", () => showTab("strip"));
  tabSplit.addEventListener("click", () => showTab("split"));
  tabPitch.addEventListener("click", () => showTab("pitch"));
  tabDownload.addEventListener("click", () => showTab("download"));
  showTab("detect");

  const resetStripResult = () => {
    stripResult.hidden = true;
    hideStripPlayers();
    clearStripStems();
    stripStatus.textContent = "";
    stripReport.hidden = true;
    stripReport.replaceChildren();
    stripReuse.hidden = false;
  };

  const paintAudio = (next: File | null) => {
    stripFile = next;
    paintZipMode(false);
    setStripBusy(false);
    if (next !== stripOutput) resetStripResult();
    if (!next) {
      stripDrop.classList.remove("ready");
      stripTitle.textContent = "Drop a file here";
      stripHint.textContent = "or click to browse · audio, or a ZIP of MP3/WAV stems";
      stripMeta.textContent = "";
      stripMeta.className = "file-meta";
      stripTags.hidden = true;
      stripTags.replaceChildren();
      paintDropActions(stripDownloadSource, stripAction, false);
      return;
    }
    stripDrop.classList.add("ready");
    stripTitle.textContent = next.name;
    stripHint.textContent = `${(next.size / (1024 * 1024)).toFixed(1)} MB`;
    const warning = sourceWarning(next);
    stripMeta.textContent = warning;
    stripMeta.className = warning ? "file-meta warn" : "file-meta";
    paintDropActions(stripDownloadSource, stripAction, true);
    const tagJob = ++stripTagJob;
    void showFileTags(stripTags, next, () => tagJob === stripTagJob);
  };

  const clearZip = () => {
    stripZip = null;
    if (stripZipUrl) URL.revokeObjectURL(stripZipUrl);
    stripZipUrl = null;
    stripInput.value = "";
    paintAudio(sourceFile);
  };

  const chooseZip = (next: File) => {
    if (next.size > 1024 * 1024 * 1024) {
      stripMeta.textContent = "ZIP too large. Files above 1 GB are refused.";
      stripMeta.className = "file-meta error";
      return;
    }
    stripFile = null;
    stripZip = next;
    if (stripZipUrl) URL.revokeObjectURL(stripZipUrl);
    stripZipUrl = URL.createObjectURL(next);
    stripTagJob += 1;
    stripTags.hidden = true;
    stripTags.replaceChildren();
    paintZipMode(true);
    resetStripResult();
    stripDrop.classList.add("ready");
    stripTitle.textContent = next.name;
    stripHint.textContent = `${(next.size / (1024 * 1024)).toFixed(1)} MB`;
    stripMeta.textContent = "Stems are stripped one at a time.";
    stripMeta.className = next.size > WARN_FILE_BYTES ? "file-meta warn" : "file-meta";
    if (next.size > WARN_FILE_BYTES) {
      stripMeta.textContent = "Stems are stripped one at a time. Above 80 MB, processing may be slow or run out of memory.";
    }
    paintDropActions(stripDownloadSource, stripAction, true);
    setStripBusy(false);
  };

  const choose = (next: File) => {
    if (isZipFile(next)) {
      chooseZip(next);
      return;
    }
    const problem = fileProblem(next);
    if (problem) {
      stripMeta.textContent = problem;
      stripMeta.className = "file-meta error";
      return;
    }
    if (stripZip) {
      stripZip = null;
      if (stripZipUrl) URL.revokeObjectURL(stripZipUrl);
      stripZipUrl = null;
    }
    setSourceFile(next);
  };

  watchSource((next) => {
    if (stripZip) return;
    paintAudio(next);
  });

  stripDownloadSource.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (stripZip && stripZipUrl) {
      const link = document.createElement("a");
      link.href = stripZipUrl;
      link.download = stripZip.name;
      link.click();
      return;
    }
    downloadSourceFile();
  });
  stripAction.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (stripZip) clearZip();
    else if (sourceFile) setSourceFile(null);
    else stripInput.click();
  });

  stripDrop.addEventListener("click", (event) => {
    if (event.target instanceof HTMLElement && event.target.closest(".drop-action")) return;
    stripInput.click();
  });
  stripDrop.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      stripInput.click();
    }
  });
  stripDrop.addEventListener("dragover", (event) => {
    event.preventDefault();
    stripDrop.classList.add("hot");
  });
  stripDrop.addEventListener("dragleave", () => stripDrop.classList.remove("hot"));
  stripDrop.addEventListener("drop", (event) => {
    event.preventDefault();
    stripDrop.classList.remove("hot");
    const next = event.dataTransfer?.files?.[0];
    if (next) choose(next);
  });
  stripInput.addEventListener("change", () => {
    const next = stripInput.files?.[0];
    if (next) choose(next);
  });
  bindYoutubeSource("strip", choose);

  const showStripNotes = (title: string, summary: string, lines: string[]) => {
    stripResultTitle.textContent = title;
    stripSummary.textContent = summary;
    stripRemoved.replaceChildren();
    for (const line of lines) {
      const item = document.createElement("li");
      item.textContent = line;
      stripRemoved.append(item);
    }
    stripRemoved.hidden = lines.length === 0;
    stripResult.hidden = false;
  };

  const showStripStems = (tracks: { name: string; bytes: ArrayBuffer }[], items: { source: string; output: string; before: string; after: string; error?: string }[]) => {
    clearStripStems();
    const byName = new Map(items.map((item) => [item.output, item]));
    for (const track of tracks) {
      const url = URL.createObjectURL(new Blob([track.bytes], { type: "audio/wav" }));
      stripStemUrls.push(url);
      const card = document.createElement("article");
      card.className = "stem";
      const title = document.createElement("h3");
      title.textContent = track.name;
      const host = document.createElement("div");
      const player = mountWavePlayer(host);
      stripStemPlayers.push(player);
      void player.load(url);
      const link = document.createElement("a");
      link.href = url;
      link.download = track.name;
      link.textContent = `Download ${track.name}`;
      card.append(title, host, link);
      const item = byName.get(track.name);
      if (item && !item.error) {
        const detail = document.createElement("p");
        detail.className = "hint";
        detail.textContent = `Before: ${item.before} After: ${item.after}`;
        card.append(detail);
      }
      stripStemsNode.append(card);
    }
    stripStemsNode.hidden = tracks.length === 0;
  };

  const showStripAudio = (original: File, bytes: ArrayBuffer, mime: string, fileName: string) => {
    clearStripStems();
    if (stripBeforeUrl) URL.revokeObjectURL(stripBeforeUrl);
    if (stripUrl) URL.revokeObjectURL(stripUrl);
    stripBeforeUrl = URL.createObjectURL(original);
    stripUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
    stripDownload.href = stripUrl;
    stripDownload.download = fileName;
    stripDownload.hidden = false;
    stripDownload.textContent = `Download now · ${fileName}`;
    stripReuse.hidden = false;
    stripOutput = fileFromBytes(bytes, fileName, mime);
    stripPlayers.hidden = false;
    void Promise.all([
      stripBeforePlayer.load(stripBeforeUrl),
      stripAfterPlayer.load(stripUrl),
    ]).catch(() => {});
  };

  stripReuse.addEventListener("click", () => {
    if (!stripOutput) return;
    setSourceFile(stripOutput);
    stripStatus.className = "status";
    stripStatus.textContent = "The stripped file is loaded for the next pass.";
  });

  stripButton.addEventListener("click", () => {
    if (stripZip) {
      const current = stripZip;
      setStripBusy(true);
      stripResult.hidden = true;
      hideStripPlayers();
      clearStripStems();
      stripReport.hidden = true;
      stripStatus.className = "status";
      void (async () => {
        try {
          const result = await processBatch(await current.arrayBuffer(), (message) => {
            stripStatus.textContent = message;
          });
          if (stripUrl) URL.revokeObjectURL(stripUrl);
          const zipName = current.name.replace(/\.zip$/i, "") + "_stripped.zip";
          stripUrl = URL.createObjectURL(new Blob([result.zip], { type: "application/zip" }));
          stripDownload.href = stripUrl;
          stripDownload.download = zipName;
          stripDownload.hidden = false;
          stripDownload.textContent = `Download ZIP · ${zipName}`;
          stripOutput = null;
          stripReuse.hidden = true;
          const failed = result.items.filter((item) => item.error).length;
          const done = result.items.length - failed;
          const summary = failed
            ? `${done} stripped, ${failed} failed. The detection report is inside the ZIP.`
            : `${done} stem${done === 1 ? "" : "s"} stripped. The detection report is inside the ZIP.`;
          showStripStems(result.tracks, result.items);
          const failedItems = result.items.filter((item) => item.error);
          if (failedItems.length) {
            stripReport.replaceChildren();
            for (const item of failedItems) {
              const block = document.createElement("section");
              const heading = document.createElement("h3");
              heading.textContent = item.source;
              const list = document.createElement("ul");
              const row = document.createElement("li");
              row.textContent = `Failed: ${item.error}`;
              list.append(row);
              block.append(heading, list);
              stripReport.append(block);
            }
            stripReport.hidden = false;
          }
          showStripNotes("Stems stripped", summary, []);
          stripRemoved.hidden = true;
          stripStatus.textContent = failed ? "Finished with errors." : "Stems stripped.";
        } catch (error) {
          stripResult.hidden = true;
          hideStripPlayers();
          clearStripStems();
          stripReport.hidden = true;
          stripStatus.className = "status error";
          stripStatus.textContent = error instanceof Error ? error.message : "Could not strip this ZIP.";
        } finally {
          setStripBusy(false);
        }
      })();
      return;
    }
    if (!stripFile) return;
    const current = stripFile;
    const compare = stripCompare.checked;
    setStripBusy(true);
    stripResult.hidden = true;
    hideStripPlayers();
    clearStripStems();
    stripReport.hidden = true;
    stripStatus.className = "status";
    void (async () => {
      try {
        let before = null as Awaited<ReturnType<typeof inspectAudio>> | null;
        if (compare) {
          stripStatus.textContent = "Detecting before strip…";
          const beforeBytes = await current.arrayBuffer();
          before = await inspectAudio(beforeBytes, current.name);
        }
        stripStatus.textContent = "Stripping watermarks and tags…";
        const sections: DetectSection[] = [];

        const buffer = await current.arrayBuffer();
        const cleaned = await stripAudio(buffer, current.name, nasunoSettings);
        const finished = await finishStemAudio(cleaned.bytes, cleaned.fileName, stemStripDefault(current.name).noise);
        const output = fileFromBytes(finished, cleaned.fileName, cleaned.mime);
        const removed = signalStripLines(cleaned.removed, buffer.byteLength, finished.byteLength);
        const summary = "Watermarks and tags stripped.";
        sections.push({ title: "Stripped", lines: removed });
        if (cleaned.stages.length) sections.push({ title: "Signal chain", lines: cleaned.stages });
        let comparison: CompareSection[] = [];
        if (compare) {
          stripStatus.textContent = "Detecting after strip…";
          const afterBytes = await output.arrayBuffer();
          const after = await inspectAudio(afterBytes, output.name);
          if (before) comparison = inspectCompare(before, after);
        }
        renderStripReport(stripReport, comparison, sections);
        showStripNotes("Watermarks and tags stripped", summary, removed);
        showStripAudio(current, finished, cleaned.mime, cleaned.fileName);
        stripStatus.textContent = "Watermarks and tags stripped.";
      } catch (error) {
        stripResult.hidden = true;
        hideStripPlayers();
        stripReport.hidden = true;
        stripStatus.className = "status error";
        stripStatus.textContent = error instanceof Error ? error.message : "Could not strip this file.";
      } finally {
        setStripBusy(false);
      }
    })();
  });
}

function bindSplit() {
  const splitDrop = byId("split-drop");
  const splitTitle = byId("split-title");
  const splitHint = byId("split-hint");
  const splitAction = byId("split-action") as HTMLButtonElement;
  const splitDownloadSource = byId("split-source-download") as HTMLButtonElement;
  const splitInput = byId("split-file") as HTMLInputElement;
  const splitMeta = byId("split-meta");
  const layoutRow = byId("split-layout");
  const layoutHint = byId("split-layout-hint");
  const splitCapability = byId("split-capability");
  const splitButton = byId("split-run") as HTMLButtonElement;
  const splitAbort = byId("split-abort") as HTMLButtonElement;
  const splitStemsNode = byId("split-stems");
  const splitTrack = byId("split-track");
  const splitBar = byId("split-bar");
  const splitStatus = byId("split-status");

  let splitFile: File | null = null;
  let layout: StemLayout = "four";
  let splitWorker: Worker | null = null;
  let splitAbortController: AbortController | null = null;
  let splitJob = 0;
  const stemUrls: string[] = [];
  const stemPlayers: ReturnType<typeof mountWavePlayer>[] = [];

  const blockReason = !capability.allowed
    ? capability.reason?.includes("desktop")
      ? "Stem splitting needs a desktop browser."
      : capability.reason
    : null;
  if (blockReason) {
    splitCapability.hidden = false;
    splitCapability.textContent = blockReason;
  }

  const paintLayout = () => {
    for (const button of layoutRow.querySelectorAll<HTMLButtonElement>("button")) {
      button.setAttribute("aria-pressed", button.dataset.layout === layout ? "true" : "false");
    }
    layoutHint.textContent =
      layout === "pair"
        ? "Vocals on one file, and drums, bass, and other mixed back together on the other."
        : "Drums, bass, other, and vocals, each as its own file.";
  };

  const setSplitBusy = (busy: boolean) => {
    splitButton.disabled = busy || !splitFile || Boolean(blockReason);
    splitAbort.hidden = !busy;
    splitTrack.hidden = !busy;
    for (const button of layoutRow.querySelectorAll("button")) (button as HTMLButtonElement).disabled = busy;
    for (const button of byId("split-model").querySelectorAll("button")) (button as HTMLButtonElement).disabled = busy;
  };

  const clearStems = () => {
    for (const stemPlayer of stemPlayers) stemPlayer.destroy();
    stemPlayers.length = 0;
    for (const url of stemUrls) URL.revokeObjectURL(url);
    stemUrls.length = 0;
    splitStemsNode.replaceChildren();
    splitStemsNode.hidden = true;
  };

  const choose = (next: File) => {
    const problem = fileProblem(next);
    if (problem) {
      splitMeta.textContent = problem;
      splitMeta.className = "file-meta error";
      return;
    }
    setSourceFile(next);
  };

  watchSource((next) => {
    splitFile = next;
    setSplitBusy(false);
    if (!next) {
      splitDrop.classList.remove("ready");
      splitTitle.textContent = "Drop a file here";
      splitHint.textContent = "or click to browse · MP3, WAV, FLAC, M4A, and more · 250 MB";
      splitMeta.textContent = "";
      splitMeta.className = "file-meta";
      paintDropActions(splitDownloadSource, splitAction, false);
      return;
    }
    splitDrop.classList.add("ready");
    splitTitle.textContent = next.name;
    splitHint.textContent = `${(next.size / (1024 * 1024)).toFixed(1)} MB`;
    const warning = sourceWarning(next);
    splitMeta.textContent = warning;
    splitMeta.className = warning ? "file-meta warn" : "file-meta";
    paintDropActions(splitDownloadSource, splitAction, true);
  });
  bindDropActions(splitDownloadSource, splitAction, () => splitInput.click());

  const showStems = (stems: SplitStem[], note: string) => {
    clearStems();
    for (const stem of stems) {
      const url = URL.createObjectURL(new Blob([stem.wav], { type: "audio/wav" }));
      stemUrls.push(url);
      const card = document.createElement("article");
      card.className = "stem";
      const title = document.createElement("h3");
      title.textContent = stem.label;
      const host = document.createElement("div");
      const stemPlayer = mountWavePlayer(host);
      stemPlayers.push(stemPlayer);
      void stemPlayer.load(url);
      const link = document.createElement("a");
      link.href = url;
      link.download = stem.fileName;
      link.textContent = `Download ${stem.fileName}`;
      card.append(title, host, link);
      splitStemsNode.append(card);
    }
    const noteNode = document.createElement("p");
    noteNode.className = "hint";
    noteNode.textContent = note;
    splitStemsNode.append(noteNode);
    splitStemsNode.hidden = false;
    splitStatus.className = "status";
    splitStatus.textContent = "Stems ready.";
    splitBar.style.width = "100%";
    setSplitBusy(false);
  };

  const fail = (message: string) => {
    setSplitBusy(false);
    splitStatus.className = "status error";
    splitStatus.textContent = message;
  };

  const runOnMain = async (id: number) => {
    if (!splitFile || id !== splitJob) return;
    const signal = splitAbortController?.signal;
    try {
      const result = await splitStems({
        fileName: splitFile.name,
        bytes: await splitFile.arrayBuffer(),
        layout,
        model: demucsModel,
        signal,
        onProgress: (progress) => {
          if (id !== splitJob) return;
          splitBar.style.width = `${Math.round(progress.fraction * 100)}%`;
          splitStatus.textContent = progress.message;
        },
      });
      if (id !== splitJob || signal?.aborted) return;
      showStems(result.stems, result.note);
    } catch (error) {
      if (id !== splitJob || signal?.aborted) return;
      fail(error instanceof Error ? error.message : "Could not split this file.");
    }
  };

  splitDrop.addEventListener("click", (event) => {
    if (event.target instanceof HTMLElement && event.target.closest(".drop-action")) return;
    splitInput.click();
  });
  splitDrop.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      splitInput.click();
    }
  });
  splitDrop.addEventListener("dragover", (event) => {
    event.preventDefault();
    splitDrop.classList.add("hot");
  });
  splitDrop.addEventListener("dragleave", () => splitDrop.classList.remove("hot"));
  splitDrop.addEventListener("drop", (event) => {
    event.preventDefault();
    splitDrop.classList.remove("hot");
    const next = event.dataTransfer?.files?.[0];
    if (next) choose(next);
  });
  splitInput.addEventListener("change", () => {
    const next = splitInput.files?.[0];
    if (next) choose(next);
  });
  bindYoutubeSource("split", choose);
  layoutRow.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLButtonElement) || (target.dataset.layout !== "four" && target.dataset.layout !== "pair")) return;
    layout = target.dataset.layout;
    paintLayout();
  });

  splitButton.addEventListener("click", () => {
    if (!splitFile || blockReason) return;
    const current = splitFile;
    const currentLayout = layout;
    clearStems();
    splitStatus.className = "status";
    splitStatus.textContent = "Decoding";
    splitBar.style.width = "0%";
    setSplitBusy(true);
    splitAbortController = new AbortController();
    splitJob += 1;
    const id = splitJob;
    void current.arrayBuffer().then((buffer) => {
      if (id !== splitJob) return;
      splitWorker ??= new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
      splitWorker.onmessage = (event: MessageEvent) => {
        const message = event.data as {
          id: number;
          type: string;
          progress?: { message: string; fraction: number };
          stems?: SplitStem[];
          note?: string;
          error?: { message: string };
        };
        if (message.id !== id) return;
        if (message.type === "fallback-main") {
          void runOnMain(id);
          return;
        }
        if (message.type === "progress" && message.progress) {
          splitBar.style.width = `${Math.round(message.progress.fraction * 100)}%`;
          splitStatus.textContent = message.progress.message;
          return;
        }
        if (message.type === "aborted") {
          setSplitBusy(false);
          splitStatus.textContent = "Processing aborted.";
          return;
        }
        if (message.type === "error") {
          fail(message.error?.message ?? "Could not split this file.");
          return;
        }
        if (message.type === "split-complete" && message.stems) {
          showStems(message.stems, message.note ?? "");
        }
      };
      const copy = buffer.slice(0);
      splitWorker.postMessage(
        { id, task: "split", fileName: current.name, fileBuffer: copy, layout: currentLayout, model: demucsModel },
        [copy],
      );
    });
  });

  splitAbort.addEventListener("click", () => {
    splitAbortController?.abort();
    splitWorker?.postMessage({ id: splitJob, command: "abort" });
    splitJob += 1;
    setSplitBusy(false);
    splitStatus.textContent = "Processing aborted.";
  });

  paintLayout();
  setSplitBusy(false);
}

function bindPitch() {
  const pitchDrop = byId("pitch-drop");
  const pitchTitle = byId("pitch-title");
  const pitchHint = byId("pitch-hint");
  const pitchAction = byId("pitch-action") as HTMLButtonElement;
  const pitchDownloadSource = byId("pitch-source-download") as HTMLButtonElement;
  const pitchInput = byId("pitch-file") as HTMLInputElement;
  const pitchMeta = byId("pitch-meta");
  const stepRow = byId("pitch-steps");
  const semitoneInput = byId("pitch-semitones") as HTMLInputElement;
  const pitchButton = byId("pitch-run") as HTMLButtonElement;
  const pitchAbort = byId("pitch-abort") as HTMLButtonElement;
  const pitchTrack = byId("pitch-track");
  const pitchBar = byId("pitch-bar");
  const pitchStatus = byId("pitch-status");
  const pitchResult = byId("pitch-result");
  const pitchSummary = byId("pitch-summary");
  const pitchPlayer = mountWavePlayer(byId("pitch-player"));
  const pitchDownload = byId("pitch-download") as HTMLAnchorElement;

  const steps = [-4, -2, -1, 1, 2, 4];
  let pitchFile: File | null = null;
  let pitchWorker: Worker | null = null;
  let pitchAbortController: AbortController | null = null;
  let pitchJob = 0;
  let pitchUrl: string | null = null;

  const paintSteps = () => {
    const current = clampSemitones(Number(semitoneInput.value));
    for (const button of stepRow.querySelectorAll<HTMLButtonElement>("button")) {
      button.setAttribute("aria-pressed", Number(button.dataset.step) === current ? "true" : "false");
    }
  };

  for (const step of steps) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.step = String(step);
    button.textContent = step > 0 ? `+${step}` : String(step);
    button.addEventListener("click", () => {
      semitoneInput.value = String(step);
      paintSteps();
    });
    stepRow.append(button);
  }

  const setPitchBusy = (busy: boolean) => {
    pitchButton.disabled = busy || !pitchFile;
    pitchAbort.hidden = !busy;
    pitchTrack.hidden = !busy;
    semitoneInput.disabled = busy;
    for (const button of stepRow.querySelectorAll("button")) (button as HTMLButtonElement).disabled = busy;
  };

  const choose = (next: File) => {
    const problem = fileProblem(next);
    if (problem) {
      pitchMeta.textContent = problem;
      pitchMeta.className = "file-meta error";
      return;
    }
    setSourceFile(next);
  };

  watchSource((next) => {
    pitchFile = next;
    setPitchBusy(false);
    if (!next) {
      pitchDrop.classList.remove("ready");
      pitchTitle.textContent = "Drop a file here";
      pitchHint.textContent = "or click to browse · MP3, WAV, FLAC, M4A, and more · 250 MB";
      pitchMeta.textContent = "";
      pitchMeta.className = "file-meta";
      paintDropActions(pitchDownloadSource, pitchAction, false);
      return;
    }
    pitchDrop.classList.add("ready");
    pitchTitle.textContent = next.name;
    pitchHint.textContent = `${(next.size / (1024 * 1024)).toFixed(1)} MB`;
    const warning = sourceWarning(next);
    pitchMeta.textContent = warning;
    pitchMeta.className = warning ? "file-meta warn" : "file-meta";
    paintDropActions(pitchDownloadSource, pitchAction, true);
  });
  bindDropActions(pitchDownloadSource, pitchAction, () => pitchInput.click());

  const showPitch = (result: { name: string; wav: ArrayBuffer; duration: number; sampleRate: number }) => {
    if (pitchUrl) URL.revokeObjectURL(pitchUrl);
    pitchUrl = URL.createObjectURL(new Blob([result.wav], { type: "audio/wav" }));
    pitchDownload.href = pitchUrl;
    pitchDownload.download = result.name;
    pitchDownload.textContent = `Download now · ${result.name}`;
    const semitones = clampSemitones(Number(semitoneInput.value));
    const direction = semitones === 0 ? "unchanged" : `${semitones > 0 ? "+" : ""}${semitones} semitones`;
    pitchSummary.textContent = `${direction}. ${result.duration.toFixed(2)} s at ${result.sampleRate} Hz.`;
    pitchResult.hidden = false;
    pitchPlayer.host.hidden = false;
    pitchStatus.className = "status";
    pitchStatus.textContent = "Pitch shifted.";
    pitchBar.style.width = "100%";
    setPitchBusy(false);
    void pitchPlayer.load(pitchUrl).catch(() => {});
  };

  const fail = (message: string) => {
    setPitchBusy(false);
    pitchStatus.className = "status error";
    pitchStatus.textContent = message;
  };

  const runOnMain = async (id: number) => {
    if (!pitchFile || id !== pitchJob) return;
    const signal = pitchAbortController?.signal;
    try {
      const result = await changePitch({
        fileName: pitchFile.name,
        bytes: await pitchFile.arrayBuffer(),
        semitones: clampSemitones(Number(semitoneInput.value)),
        signal,
        onProgress: (progress) => {
          if (id !== pitchJob) return;
          pitchBar.style.width = `${Math.round(progress.fraction * 100)}%`;
          pitchStatus.textContent = progress.message;
        },
      });
      if (id !== pitchJob || signal?.aborted) return;
      showPitch({ name: result.fileName, wav: result.wav, duration: result.duration, sampleRate: result.sampleRate });
    } catch (error) {
      if (id !== pitchJob || signal?.aborted) return;
      fail(error instanceof Error ? error.message : "Could not shift this file.");
    }
  };

  pitchDrop.addEventListener("click", (event) => {
    if (event.target instanceof HTMLElement && event.target.closest(".drop-action")) return;
    pitchInput.click();
  });
  pitchDrop.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      pitchInput.click();
    }
  });
  pitchDrop.addEventListener("dragover", (event) => {
    event.preventDefault();
    pitchDrop.classList.add("hot");
  });
  pitchDrop.addEventListener("dragleave", () => pitchDrop.classList.remove("hot"));
  pitchDrop.addEventListener("drop", (event) => {
    event.preventDefault();
    pitchDrop.classList.remove("hot");
    const next = event.dataTransfer?.files?.[0];
    if (next) choose(next);
  });
  pitchInput.addEventListener("change", () => {
    const next = pitchInput.files?.[0];
    if (next) choose(next);
  });
  bindYoutubeSource("pitch", choose);
  semitoneInput.addEventListener("input", paintSteps);
  semitoneInput.addEventListener("change", () => {
    semitoneInput.value = String(clampSemitones(Number(semitoneInput.value)));
    paintSteps();
  });

  pitchButton.addEventListener("click", () => {
    if (!pitchFile) return;
    const current = pitchFile;
    const semitones = clampSemitones(Number(semitoneInput.value));
    semitoneInput.value = String(semitones);
    pitchResult.hidden = true;
    pitchPlayer.host.hidden = true;
    pitchPlayer.pause();
    pitchStatus.className = "status";
    pitchStatus.textContent = "Decoding";
    pitchBar.style.width = "0%";
    setPitchBusy(true);
    pitchAbortController = new AbortController();
    pitchJob += 1;
    const id = pitchJob;
    void current.arrayBuffer().then((buffer) => {
      if (id !== pitchJob) return;
      pitchWorker ??= new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
      pitchWorker.onmessage = (event: MessageEvent) => {
        const message = event.data as {
          id: number;
          type: string;
          progress?: { message: string; fraction: number };
          name?: string;
          wav?: ArrayBuffer;
          duration?: number;
          sampleRate?: number;
          error?: { message: string };
        };
        if (message.id !== id) return;
        if (message.type === "fallback-main") {
          void runOnMain(id);
          return;
        }
        if (message.type === "progress" && message.progress) {
          pitchBar.style.width = `${Math.round(message.progress.fraction * 100)}%`;
          pitchStatus.textContent = message.progress.message;
          return;
        }
        if (message.type === "aborted") {
          setPitchBusy(false);
          pitchStatus.textContent = "Processing aborted.";
          return;
        }
        if (message.type === "error") {
          fail(message.error?.message ?? "Could not shift this file.");
          return;
        }
        if (message.type === "pitch-complete" && message.wav && message.name) {
          showPitch({
            name: message.name,
            wav: message.wav,
            duration: message.duration ?? 0,
            sampleRate: message.sampleRate ?? 0,
          });
        }
      };
      const copy = buffer.slice(0);
      pitchWorker.postMessage({ id, task: "pitch", fileName: current.name, fileBuffer: copy, semitones }, [copy]);
    });
  });

  pitchAbort.addEventListener("click", () => {
    pitchAbortController?.abort();
    pitchWorker?.postMessage({ id: pitchJob, command: "abort" });
    pitchJob += 1;
    setPitchBusy(false);
    pitchStatus.textContent = "Processing aborted.";
  });

  paintSteps();
}

function youtubeSource(prefix: string): string {
  return `<div class="yt-source">
          <p class="hint">Or paste a YouTube link</p>
          <div class="yt-row">
            <input id="${prefix}-yt-url" type="url" inputmode="url" placeholder="https://www.youtube.com/watch?v=…" autocomplete="off" />
            <button class="ghost" id="${prefix}-yt-run" type="button">Fetch audio</button>
            <button class="ghost" id="${prefix}-yt-abort" type="button" hidden>Abort</button>
          </div>
          <p class="status" id="${prefix}-yt-status" aria-live="polite"></p>
        </div>`;
}

function bindYoutubeSource(prefix: string, onFile: (file: File) => void) {
  const urlInput = byId(`${prefix}-yt-url`) as HTMLInputElement;
  const runButton = byId(`${prefix}-yt-run`) as HTMLButtonElement;
  const abortButton = byId(`${prefix}-yt-abort`) as HTMLButtonElement;
  const status = byId(`${prefix}-yt-status`);

  let job = 0;
  let abortController: AbortController | null = null;

  const setBusy = (busy: boolean) => {
    runButton.disabled = busy;
    abortButton.hidden = !busy;
    urlInput.disabled = busy;
  };

  const start = () => {
    const input = urlInput.value.trim();
    if (!input) {
      status.textContent = "Paste a YouTube video link.";
      status.className = "status error";
      return;
    }
    abortController?.abort();
    abortController = new AbortController();
    job += 1;
    const id = job;
    status.className = "status";
    status.textContent = "Looking up the video";
    setBusy(true);
    void downloadYoutubeAudio({
      input,
      signal: abortController.signal,
      onProgress: (progress) => {
        if (id !== job) return;
        status.textContent = progress.message;
      },
    })
      .then((audio) => {
        if (id !== job) return;
        const file = new File([audio.bytes], audio.fileName, { type: audio.mimeType || "audio/mp4" });
        onFile(file);
        status.textContent = audio.fromCache ? `Loaded ${audio.title} from cache.` : `Loaded ${audio.title}.`;
        status.className = "status";
        setBusy(false);
      })
      .catch((error: unknown) => {
        if (id !== job) return;
        setBusy(false);
        if (error instanceof DOMException && error.name === "AbortError") {
          status.textContent = "Fetch aborted.";
          status.className = "status";
          return;
        }
        status.textContent = error instanceof Error ? error.message : "Could not fetch this video.";
        status.className = "status error";
      });
  };

  runButton.addEventListener("click", start);
  urlInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      start();
    }
  });
  abortButton.addEventListener("click", () => {
    abortController?.abort();
    job += 1;
    setBusy(false);
    status.textContent = "Fetch aborted.";
    status.className = "status";
  });
}

function bindDownload() {
  const urlInput = byId("download-url") as HTMLInputElement;
  const kindRow = byId("download-kind");
  const qualitySelect = byId("download-quality") as HTMLSelectElement;
  const runButton = byId("download-run") as HTMLButtonElement;
  const abortButton = byId("download-abort") as HTMLButtonElement;
  const track = byId("download-track");
  const bar = byId("download-bar");
  const status = byId("download-status");
  const result = byId("download-result");
  const resultTitle = byId("download-result-title");
  const summary = byId("download-summary");
  const player = mountWavePlayer(byId("download-player"));
  const video = byId("download-video") as HTMLVideoElement;
  const download = byId("download-file") as HTMLAnchorElement;

  let job = 0;
  let abortController: AbortController | null = null;
  let objectUrl: string | null = null;
  let kind: YoutubeKind = "audio";
  let listing: YoutubeListing | null = null;
  let lookupTimer = 0;
  let ready = false;

  const optionsFor = (next: YoutubeKind) => (next === "video" ? listing?.video : listing?.audio) ?? [];

  const paintRun = () => {
    runButton.textContent = ready ? "Download" : kind === "video" ? "Fetch video" : "Fetch audio";
  };

  const paintKind = () => {
    for (const button of kindRow.querySelectorAll<HTMLButtonElement>("button")) {
      button.setAttribute("aria-pressed", button.dataset.kind === kind ? "true" : "false");
    }
    paintRun();
    const options = optionsFor(kind);
    const previous = qualitySelect.value;
    qualitySelect.replaceChildren();
    for (const option of options) {
      const node = document.createElement("option");
      node.value = option.id;
      node.textContent = option.bytes > 0 ? `${option.label} · ${formatChoiceSize(option.bytes)}` : option.label;
      qualitySelect.append(node);
    }
    if (options.some((option) => option.id === previous)) qualitySelect.value = previous;
    qualitySelect.disabled = options.length === 0;
  };

  const setBusy = (busy: boolean) => {
    runButton.disabled = busy;
    abortButton.hidden = !busy;
    track.hidden = !busy;
    urlInput.disabled = busy;
    qualitySelect.disabled = busy || optionsFor(kind).length === 0;
    for (const button of kindRow.querySelectorAll<HTMLButtonElement>("button")) button.disabled = busy;
  };

  const clearPreview = () => {
    ready = false;
    paintRun();
    result.hidden = true;
    player.host.hidden = true;
    player.pause();
    video.pause();
    video.removeAttribute("src");
    video.hidden = true;
  };

  const fail = (message: string) => {
    setBusy(false);
    clearPreview();
    status.textContent = message;
    status.className = "status error";
  };

  const show = (media: { fileName: string; bytes: ArrayBuffer; mimeType: string; title: string; fromCache: boolean; instance: string; kind: YoutubeKind; quality: string }) => {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    const blob = new Blob([media.bytes], { type: media.mimeType });
    objectUrl = URL.createObjectURL(blob);
    download.href = objectUrl;
    download.download = media.fileName;
    download.textContent = `Download now · ${media.fileName}`;
    const size = `${(media.bytes.byteLength / (1024 * 1024)).toFixed(1)} MB`;
    summary.textContent = media.fromCache
      ? `${media.title} · ${media.quality} · ${size} · from this browser’s cache`
      : `${media.title} · ${media.quality} · ${size} · via ${media.instance}`;
    resultTitle.textContent = media.kind === "video" ? "Video ready" : "Audio ready";
    result.hidden = false;
    if (media.kind === "video") {
      player.host.hidden = true;
      player.pause();
      video.src = objectUrl;
      video.hidden = false;
    } else {
      video.pause();
      video.hidden = true;
      player.host.hidden = false;
      void player.load(objectUrl).catch(() => {});
    }
    status.textContent = media.fromCache ? "Loaded from cache." : media.kind === "video" ? "Video ready." : "Audio ready.";
    status.className = "status";
    ready = true;
    paintRun();
    setBusy(false);
  };

  const saveReady = () => {
    if (!ready || !download.href) return;
    download.click();
  };

  const lookup = () => {
    const input = urlInput.value.trim();
    listing = null;
    clearPreview();
    paintKind();
    if (!input) {
      status.textContent = "";
      status.className = "status";
      return;
    }
    if (!parseYoutubeId(input)) {
      status.textContent = "Paste a YouTube video link.";
      status.className = "status error";
      return;
    }
    abortController?.abort();
    abortController = new AbortController();
    const id = ++job;
    status.className = "status";
    status.textContent = "Looking up available audio and video";
    void lookupYoutube(input, abortController.signal)
      .then((next) => {
        if (id !== job) return;
        listing = next;
        paintKind();
        const count = optionsFor(kind).length;
        status.textContent = count > 0 ? `${next.title} · ${count} ${kind} option${count === 1 ? "" : "s"}` : `No ${kind} options for this link.`;
        status.className = count > 0 ? "status" : "status error";
      })
      .catch((error: unknown) => {
        if (id !== job) return;
        if (error instanceof DOMException && error.name === "AbortError") return;
        listing = null;
        paintKind();
        status.textContent = error instanceof Error ? error.message : "Could not look up this video.";
        status.className = "status error";
      });
  };

  const start = () => {
    if (ready) {
      saveReady();
      return;
    }
    const input = urlInput.value.trim();
    if (!parseYoutubeId(input)) {
      listing = null;
      paintKind();
      fail("Paste a YouTube video link.");
      return;
    }
    abortController?.abort();
    abortController = new AbortController();
    job += 1;
    const id = job;
    clearPreview();
    status.className = "status";
    status.textContent = "Looking up the video";
    bar.style.width = "0%";
    setBusy(true);
    void downloadYoutube({
      input,
      kind,
      quality: qualitySelect.value || undefined,
      signal: abortController.signal,
      onProgress: (progress) => {
        if (id !== job) return;
        bar.style.width = `${Math.round(progress.fraction * 100)}%`;
        status.textContent = progress.message;
      },
    })
      .then((media) => {
        if (id !== job) return;
        show(media);
        if (media.kind === "audio") setSourceFile(new File([media.bytes], media.fileName, { type: media.mimeType || "audio/mp4" }));
      })
      .catch((error: unknown) => {
        if (id !== job) return;
        if (error instanceof DOMException && error.name === "AbortError") {
          setBusy(false);
          status.textContent = "Fetch aborted.";
          status.className = "status";
          return;
        }
        fail(error instanceof Error ? error.message : "Could not fetch this video.");
      });
  };

  kindRow.addEventListener("click", (event) => {
    const button = event.target instanceof HTMLElement ? event.target.closest("button") : null;
    if (!(button instanceof HTMLButtonElement) || (button.dataset.kind !== "audio" && button.dataset.kind !== "video")) return;
    kind = button.dataset.kind;
    clearPreview();
    paintKind();
    if (listing) {
      const count = optionsFor(kind).length;
      status.textContent = count > 0 ? `${listing.title} · ${count} ${kind} option${count === 1 ? "" : "s"}` : `No ${kind} options for this link.`;
      status.className = count > 0 ? "status" : "status error";
    }
  });
  urlInput.addEventListener("input", () => {
    listing = null;
    clearPreview();
    paintKind();
    window.clearTimeout(lookupTimer);
    lookupTimer = window.setTimeout(lookup, 350);
  });
  qualitySelect.addEventListener("change", () => {
    clearPreview();
  });
  runButton.addEventListener("click", start);
  urlInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      start();
    }
  });
  abortButton.addEventListener("click", () => {
    abortController?.abort();
    job += 1;
    clearPreview();
    setBusy(false);
    status.textContent = "Fetch aborted.";
    status.className = "status";
  });
  paintKind();
}

function formatChoiceSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isZipFile(next: File): boolean {
  const extension = next.name.split(".").pop()?.toLowerCase() ?? "";
  return extension === "zip" || next.type === "application/zip" || next.type === "application/x-zip-compressed";
}

function fileProblem(next: File): string | null {
  const extension = next.name.split(".").pop()?.toLowerCase() ?? "";
  if (!ACCEPTED_EXTENSIONS.includes(extension as (typeof ACCEPTED_EXTENSIONS)[number])) {
    return `This page accepts ${ACCEPTED_EXTENSIONS.join(", ")}.`;
  }
  if (next.size > MAX_FILE_BYTES) return "File too large. Files above 250 MB are refused.";
  return null;
}

function signalStripLines(removed: string[], inputBytes: number, outputBytes: number): string[] {
  const lines = removed.length ? [...removed] : ["No metadata tags were found."];
  lines.push(`Input ${inputBytes} bytes, output ${outputBytes} bytes`);
  return lines;
}

function onWorker(message: WorkerMessage) {
  if (message.id !== jobId) return;
  if (message.type === "fallback-main") {
    void runLocally(message.id);
    return;
  }
  if (message.type === "progress") {
    applyProgress(message.progress);
    return;
  }
  if (message.type === "aborted") {
    setBusy(false);
    status.textContent = "Processing aborted.";
    return;
  }
  if (message.type === "error") {
    setBusy(false);
    status.textContent = message.error.message;
    status.className = "status error";
    pushLog(message.error.message);
    return;
  }
  showReady(message);
}

bindInstallButton(byId("install-app") as HTMLButtonElement);
registerOfflineApp();
if (localDevHost(location.hostname)) installDevApi();
