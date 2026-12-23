interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export function offlineWorkerUrl(baseUrl: string, origin: string): string {
  return new URL("sw.js", new URL(baseUrl, origin)).href;
}

export function registerOfflineApp(): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  const workerUrl = offlineWorkerUrl(import.meta.env.BASE_URL, location.origin);
  void navigator.serviceWorker.register(workerUrl, { scope: import.meta.env.BASE_URL }).catch(() => {
    /* Install still works from the browser menu if registration is blocked. */
  });
}

export function bindInstallButton(button: HTMLButtonElement): void {
  let pending: BeforeInstallPromptEvent | null = null;
  const standalone = window.matchMedia("(display-mode: standalone)").matches
    || ("standalone" in navigator && Boolean((navigator as Navigator & { standalone?: boolean }).standalone));
  if (standalone) {
    button.hidden = true;
    return;
  }

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    pending = event as BeforeInstallPromptEvent;
    button.hidden = false;
  });

  window.addEventListener("appinstalled", () => {
    pending = null;
    button.hidden = true;
  });

  button.addEventListener("click", () => {
    if (!pending) return;
    const promptEvent = pending;
    pending = null;
    button.hidden = true;
    void promptEvent.prompt();
  });
}
