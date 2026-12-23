import { cleanPcm, detectPcm, type CleanMode } from "./audio/polez";

const scope = globalThis as unknown as {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent<DetectMessage | CleanMessage>) => void): void;
};

interface DetectMessage {
  id: number;
  task: "detect";
  pcm: Float32Array;
  channels: number;
  sampleRate: number;
  fileBuffer: ArrayBuffer;
}

interface CleanMessage {
  id: number;
  task: "clean";
  fileName: string;
  pcm: Float32Array;
  channels: number;
  sampleRate: number;
  mode: CleanMode;
  paranoid: boolean;
}

scope.addEventListener("message", (event) => {
  void run(event.data);
});

async function run(message: DetectMessage | CleanMessage) {
  try {
    if (message.task === "detect") {
      const report = await detectPcm(message.pcm, message.channels, message.sampleRate, message.fileBuffer);
      scope.postMessage({ id: message.id, type: "detect", report });
      return;
    }
    const cleaned = await cleanPcm(
      message.pcm,
      message.channels,
      message.sampleRate,
      message.fileName,
      message.mode,
      message.paranoid,
    );
    scope.postMessage({ id: message.id, type: "clean", cleaned }, [cleaned.bytes]);
  } catch (error) {
    scope.postMessage({
      id: message.id,
      type: "error",
      message: error instanceof Error ? error.message : "Polez could not process this file.",
    });
  }
}
