import { describe, expect, it } from "vitest";
import { batchReport, batchStemEntries, stemNoiseLevel, stemStripDefault } from "../src/audio/batch";
import { readZip, writeZip } from "../src/audio/zip";

describe("zip archives", () => {
  it("round-trips stored names and bytes", async () => {
    const written = await writeZip([
      { name: "stems/vocals.wav", bytes: new TextEncoder().encode("vocal-bytes") },
      { name: "detection-report.txt", bytes: new TextEncoder().encode("report") },
    ]);
    const entries = await readZip(written);
    expect(entries.map((entry) => entry.name)).toEqual(["stems/vocals.wav", "detection-report.txt"]);
    expect(new TextDecoder().decode(entries[0].bytes)).toBe("vocal-bytes");
    expect(new TextDecoder().decode(entries[1].bytes)).toBe("report");
  });

  it("reads a ZIP64 directory", async () => {
    const payload = new TextEncoder().encode("stem");
    const archive = zip64Archive("vocals.wav", payload);
    const entries = await readZip(archive);
    expect(entries).toHaveLength(1);
    expect(entries[0].name).toBe("vocals.wav");
    expect(new TextDecoder().decode(entries[0].bytes)).toBe("stem");
  });

  it("keeps only mp3 and wav stems", () => {
    const stems = batchStemEntries([
      { name: "vocals.wav", bytes: new Uint8Array() },
      { name: "drums.mp3", bytes: new Uint8Array() },
      { name: "notes.txt", bytes: new Uint8Array() },
      { name: "__MACOSX/vocals.wav", bytes: new Uint8Array() },
      { name: ".hidden.wav", bytes: new Uint8Array() },
    ]);
    expect(stems.map((entry) => entry.name)).toEqual(["vocals.wav", "drums.mp3"]);
  });

  it("uses the saved strip default for each stem type", () => {
    expect(stemStripDefault("0 Percussion.wav")).toMatchObject({ type: "percussion", noise: 0.0002 });
    expect(stemStripDefault("2 Bass.wav")).toMatchObject({ type: "bass", noise: 0.0005 });
    expect(stemStripDefault("3 Drums.wav")).toMatchObject({ type: "drums", noise: 0.0001 });
    expect(stemStripDefault("1 Keyboard.wav")).toMatchObject({ type: "keyboard", noise: null });
    expect(stemStripDefault("5 Vocals.wav")).toMatchObject({ type: "vocals", noise: null });
    expect(stemStripDefault("4 Backing_Vocals.wav")).toMatchObject({ type: "backing", noise: null });
    expect(stemNoiseLevel("5 Vocals.wav")).toBeNull();
    expect(stemStripDefault("0 Percussion.wav").settings.raw["hash_disrupt.base_cents"]).toBe(2);
  });

  it("writes a readable detection report", () => {
    const report = batchReport([
      {
        source: "vocals.wav",
        output: "vocals.wav",
        before: "Vocoder fakeprint 100% flagged.",
        after: "Vocoder fakeprint 10% not flagged.",
      },
    ]);
    expect(report).toContain("Settings: Standard, Hash wow 2 cents");
    expect(report).toContain("Percussion noise floor 0.0002. Bass noise floor 0.0005. Drums noise floor 0.0001.");
    expect(report).toContain("Before: Vocoder fakeprint 100% flagged.");
    expect(report).toContain("After: Vocoder fakeprint 10% not flagged.");
  });
});

function zip64Archive(name: string, payload: Uint8Array): ArrayBuffer {
  const nameBytes = new TextEncoder().encode(name);
  const extra = new Uint8Array(28);
  const extraView = new DataView(extra.buffer);
  extraView.setUint16(0, 1, true);
  extraView.setUint16(2, 24, true);
  extraView.setBigUint64(4, BigInt(payload.length), true);
  extraView.setBigUint64(12, BigInt(payload.length), true);
  extraView.setBigUint64(20, 0n, true);

  const local = new Uint8Array(30 + nameBytes.length + extra.length + payload.length);
  const localView = new DataView(local.buffer);
  localView.setUint32(0, 0x04034b50, true);
  localView.setUint16(4, 45, true);
  localView.setUint16(8, 0, true);
  localView.setUint32(18, 0xffffffff, true);
  localView.setUint32(22, 0xffffffff, true);
  localView.setUint16(26, nameBytes.length, true);
  localView.setUint16(28, extra.length, true);
  local.set(nameBytes, 30);
  local.set(extra, 30 + nameBytes.length);
  local.set(payload, 30 + nameBytes.length + extra.length);

  const central = new Uint8Array(46 + nameBytes.length + extra.length);
  const centralView = new DataView(central.buffer);
  centralView.setUint32(0, 0x02014b50, true);
  centralView.setUint16(4, 45, true);
  centralView.setUint16(6, 45, true);
  centralView.setUint32(20, 0xffffffff, true);
  centralView.setUint32(24, 0xffffffff, true);
  centralView.setUint16(28, nameBytes.length, true);
  centralView.setUint16(30, extra.length, true);
  centralView.setUint32(42, 0xffffffff, true);
  central.set(nameBytes, 46);
  central.set(extra, 46 + nameBytes.length);

  const zip64 = new Uint8Array(56);
  const zip64View = new DataView(zip64.buffer);
  zip64View.setUint32(0, 0x06064b50, true);
  zip64View.setBigUint64(4, 44n, true);
  zip64View.setUint16(12, 45, true);
  zip64View.setUint16(14, 45, true);
  zip64View.setBigUint64(24, 1n, true);
  zip64View.setBigUint64(32, 1n, true);
  zip64View.setBigUint64(40, BigInt(central.length), true);
  zip64View.setBigUint64(48, BigInt(local.length), true);

  const locator = new Uint8Array(20);
  const locatorView = new DataView(locator.buffer);
  locatorView.setUint32(0, 0x07064b50, true);
  locatorView.setBigUint64(8, BigInt(local.length + central.length), true);
  locatorView.setUint32(16, 1, true);

  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(4, 0xffff, true);
  endView.setUint16(6, 0xffff, true);
  endView.setUint16(8, 0xffff, true);
  endView.setUint16(10, 0xffff, true);
  endView.setUint32(12, 0xffffffff, true);
  endView.setUint32(16, 0xffffffff, true);

  const out = new Uint8Array(local.length + central.length + zip64.length + locator.length + end.length);
  out.set(local, 0);
  out.set(central, local.length);
  out.set(zip64, local.length + central.length);
  out.set(locator, local.length + central.length + zip64.length);
  out.set(end, local.length + central.length + zip64.length + locator.length);
  return out.buffer;
}
