import WaveSurfer from "wavesurfer.js";

export interface WavePlayer {
  readonly host: HTMLElement;
  load(url: string): Promise<void>;
  play(): Promise<void>;
  pause(): void;
  seek(seconds: number): void;
  currentTime(): number;
  duration(): number;
  isPlaying(): boolean;
  destroy(): void;
}

const players = new Set<WavePlayer>();
const partners = new WeakMap<WavePlayer, WavePlayer>();
let activePlayer: WavePlayer | null = null;
let aligning = false;

function pauseOthers(current: WavePlayer) {
  for (const player of players) {
    if (player !== current) player.pause();
  }
}

function holdPartner(player: WavePlayer, seconds: number) {
  const partner = partners.get(player);
  if (!partner || aligning) return;
  aligning = true;
  partner.pause();
  partner.seek(seconds);
  partner.pause();
  aligning = false;
}

export function linkComparePlayers(left: WavePlayer, right: WavePlayer) {
  partners.set(left, right);
  partners.set(right, left);
}

function playIcon(playing: boolean): string {
  if (playing) {
    return `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.2" y="2.5" width="3.2" height="11" rx="0.8"></rect><rect x="9.6" y="2.5" width="3.2" height="11" rx="0.8"></rect></svg>`;
  }
  return `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.2 2.6v10.8L13.2 8 4.2 2.6z"></path></svg>`;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return `${minutes}:${rest.toString().padStart(2, "0")}`;
}

export function mountWavePlayer(host: HTMLElement): WavePlayer {
  host.classList.add("wave-player");
  host.replaceChildren();

  const playButton = document.createElement("button");
  playButton.type = "button";
  playButton.className = "wave-play";
  playButton.setAttribute("aria-label", "Play");
  playButton.innerHTML = playIcon(false);

  const wave = document.createElement("div");
  wave.className = "wave-canvas";

  const time = document.createElement("span");
  time.className = "wave-time";
  time.textContent = "0:00 / 0:00";

  host.append(playButton, wave, time);

  let wavesurfer: WaveSurfer | null = null;
  let loadToken = 0;

  const paint = () => {
    const playing = wavesurfer?.isPlaying() ?? false;
    playButton.innerHTML = playIcon(playing);
    playButton.setAttribute("aria-label", playing ? "Pause" : "Play");
    playButton.classList.toggle("playing", playing);
    const current = wavesurfer?.getCurrentTime() ?? 0;
    const duration = wavesurfer?.getDuration() ?? 0;
    time.textContent = `${formatTime(current)} / ${formatTime(duration)}`;
  };

  const player: WavePlayer = {
    host,
    async load(url: string) {
      const token = ++loadToken;
      wavesurfer?.destroy();
      wavesurfer = WaveSurfer.create({
        container: wave,
        height: 28,
        waveColor: "#6f655c",
        progressColor: "#e0a15a",
        cursorColor: "#f6f1e8",
        cursorWidth: 1,
        barWidth: 2,
        barGap: 1,
        barRadius: 2,
        barMinHeight: 2,
        normalize: true,
        dragToSeek: true,
        hideScrollbar: true,
        backend: "MediaElement",
      });
      wavesurfer.on("ready", () => {
        if (token === loadToken) paint();
      });
      wavesurfer.on("timeupdate", () => {
        if (token === loadToken) paint();
      });
      wavesurfer.on("interaction", (newTime) => {
        if (token !== loadToken || !partners.has(player)) return;
        player.seek(newTime);
        holdPartner(player, newTime);
        void beginPlayback(false);
      });
      wavesurfer.on("play", () => {
        if (token !== loadToken) return;
        pauseOthers(player);
        activePlayer = player;
        paint();
      });
      wavesurfer.on("pause", () => {
        if (token === loadToken) paint();
      });
      wavesurfer.on("finish", () => {
        if (token === loadToken) paint();
      });
      await wavesurfer.load(url);
      if (token === loadToken) paint();
    },
    async play() {
      await beginPlayback(true);
    },
    pause() {
      wavesurfer?.pause();
      paint();
    },
    seek(seconds: number) {
      if (!wavesurfer) return;
      const duration = wavesurfer.getDuration();
      const limit = duration > 0 ? duration : seconds;
      wavesurfer.setTime(Math.max(0, Math.min(seconds, limit)));
      paint();
    },
    currentTime() {
      return wavesurfer?.getCurrentTime() ?? 0;
    },
    duration() {
      return wavesurfer?.getDuration() ?? 0;
    },
    isPlaying() {
      return wavesurfer?.isPlaying() ?? false;
    },
    destroy() {
      loadToken += 1;
      wavesurfer?.destroy();
      wavesurfer = null;
      players.delete(player);
      if (activePlayer === player) activePlayer = null;
      host.replaceChildren();
    },
  };

  const beginPlayback = async (followPartner: boolean) => {
    if (!wavesurfer) return;
    const partner = partners.get(player);
    pauseOthers(player);
    if (partner && followPartner && activePlayer === partner) {
      player.seek(partner.currentTime());
    }
    if (partner) holdPartner(player, player.currentTime());
    pauseOthers(player);
    await wavesurfer.play();
    paint();
  };

  playButton.addEventListener("click", () => {
    if (!wavesurfer) return;
    if (wavesurfer.isPlaying()) player.pause();
    else void player.play();
  });

  players.add(player);
  return player;
}

function playerVisible(player: WavePlayer): boolean {
  const host = player.host;
  if (!host.isConnected || host.hidden || host.closest("[hidden]")) return false;
  return host.getClientRects().length > 0;
}

export function toggleVisiblePlayback(): boolean {
  const visible = [...players].filter(playerVisible);
  if (visible.length === 0) return false;
  const playing = visible.find((player) => player.isPlaying());
  if (playing) {
    playing.pause();
    return true;
  }
  const target = activePlayer && visible.includes(activePlayer) ? activePlayer : visible[0];
  void target.play();
  return true;
}
