interface Box {
  type: string;
  start: number;
  header: number;
  size: number;
}

export function muxFragmentedMp4(video: ArrayBuffer, audio: ArrayBuffer): ArrayBuffer {
  const videoBytes = new Uint8Array(video);
  const audioBytes = new Uint8Array(audio);
  const videoBoxes = topBoxes(videoBytes);
  const audioBoxes = topBoxes(audioBytes);
  const videoFtyp = required(videoBoxes, "ftyp");
  const videoMoov = required(videoBoxes, "moov");
  const audioMoov = required(audioBoxes, "moov");
  const videoTrack = rewriteTrack(sliceBox(videoBytes, required(childBoxes(videoBytes, videoMoov), "trak")), 1);
  const audioTrack = rewriteTrack(sliceBox(audioBytes, required(childBoxes(audioBytes, audioMoov), "trak")), 2);
  const videoTrex = rewriteTrex(sliceBox(videoBytes, required(childBoxes(videoBytes, required(childBoxes(videoBytes, videoMoov), "mvex")), "trex")), 1);
  const audioTrex = rewriteTrex(sliceBox(audioBytes, required(childBoxes(audioBytes, required(childBoxes(audioBytes, audioMoov), "mvex")), "trex")), 2);
  const mvhd = rewriteNextTrack(sliceBox(videoBytes, required(childBoxes(videoBytes, videoMoov), "mvhd")), 3);
  const moov = wrap("moov", concat([mvhd, videoTrack, audioTrack, wrap("mvex", concat([videoTrex, audioTrex]))]));
  const fragments = [
    ...fragmentsOf(videoBytes, videoBoxes, 1, readTimescale(videoBytes, videoMoov)),
    ...fragmentsOf(audioBytes, audioBoxes, 2, readTimescale(audioBytes, audioMoov)),
  ].sort((left, right) => left.time - right.time || left.track - right.track);

  const parts = [sliceBox(videoBytes, videoFtyp), moov];
  fragments.forEach((fragment, index) => {
    parts.push(rewriteSequence(fragment.moof, index + 1), fragment.mdat);
  });
  return concat(parts).slice().buffer;
}

function fragmentsOf(bytes: Uint8Array, boxes: Box[], track: number, timescale: number) {
  const fragments: Array<{ time: number; track: number; moof: Uint8Array; mdat: Uint8Array }> = [];
  for (let index = 0; index < boxes.length; index += 1) {
    const box = boxes[index];
    if (box.type !== "moof") continue;
    const mdat = boxes[index + 1];
    if (!mdat || mdat.type !== "mdat") throw new Error("This video stream is missing media data.");
    const moof = rewriteMoofTrack(sliceBox(bytes, box), track);
    fragments.push({ time: fragmentTime(moof, timescale), track, moof, mdat: sliceBox(bytes, mdat) });
  }
  if (fragments.length === 0) throw new Error("This video stream has no media fragments.");
  return fragments;
}

function fragmentTime(moof: Uint8Array, timescale: number): number {
  const traf = required(childBoxes(moof, boxAt(moof, 0)), "traf");
  const tfdt = childBoxes(moof, traf).find((box) => box.type === "tfdt");
  if (!tfdt || timescale <= 0) return 0;
  const version = moof[tfdt.start + tfdt.header];
  const value = version === 1
    ? Number(readU64(moof, tfdt.start + tfdt.header + 4))
    : readU32(moof, tfdt.start + tfdt.header + 4);
  return value / timescale;
}

function rewriteMoofTrack(moof: Uint8Array, track: number): Uint8Array {
  const copy = moof.slice();
  for (const traf of childBoxes(copy, boxAt(copy, 0)).filter((box) => box.type === "traf")) {
    for (const child of childBoxes(copy, traf)) {
      if (child.type === "tfhd") writeU32(copy, child.start + child.header + 4, track);
    }
  }
  return copy;
}

function rewriteSequence(moof: Uint8Array, sequence: number): Uint8Array {
  const copy = moof.slice();
  const mfhd = required(childBoxes(copy, boxAt(copy, 0)), "mfhd");
  writeU32(copy, mfhd.start + mfhd.header + 4, sequence);
  return copy;
}

function rewriteTrack(trak: Uint8Array, track: number): Uint8Array {
  const copy = trak.slice();
  const tkhd = required(childBoxes(copy, boxAt(copy, 0)), "tkhd");
  const version = copy[tkhd.start + tkhd.header];
  writeU32(copy, tkhd.start + tkhd.header + (version === 1 ? 20 : 12), track);
  return copy;
}

function rewriteTrex(trex: Uint8Array, track: number): Uint8Array {
  const copy = trex.slice();
  writeU32(copy, 12, track);
  return copy;
}

function rewriteNextTrack(mvhd: Uint8Array, nextTrack: number): Uint8Array {
  const copy = mvhd.slice();
  writeU32(copy, copy.byteLength - 4, nextTrack);
  return copy;
}

function readTimescale(bytes: Uint8Array, moov: Box): number {
  const trak = required(childBoxes(bytes, moov), "trak");
  const mdia = required(childBoxes(bytes, trak), "mdia");
  const mdhd = required(childBoxes(bytes, mdia), "mdhd");
  const version = bytes[mdhd.start + mdhd.header];
  return readU32(bytes, mdhd.start + mdhd.header + (version === 1 ? 20 : 12));
}

function topBoxes(bytes: Uint8Array): Box[] {
  return readBoxes(bytes, 0, bytes.byteLength);
}

function childBoxes(bytes: Uint8Array, parent: Box): Box[] {
  return readBoxes(bytes, parent.start + parent.header, parent.start + parent.size);
}

function readBoxes(bytes: Uint8Array, start: number, end: number): Box[] {
  const boxes: Box[] = [];
  let offset = start;
  while (offset + 8 <= end) {
    const box = boxAt(bytes, offset);
    if (box.start + box.size > end) break;
    boxes.push(box);
    offset += box.size;
  }
  return boxes;
}

function boxAt(bytes: Uint8Array, start: number): Box {
  if (start + 8 > bytes.byteLength) throw new Error("This media stream is truncated.");
  let size = readU32(bytes, start);
  const type = String.fromCharCode(bytes[start + 4], bytes[start + 5], bytes[start + 6], bytes[start + 7]);
  let header = 8;
  if (size === 1) {
    size = Number(readU64(bytes, start + 8));
    header = 16;
  } else if (size === 0) {
    size = bytes.byteLength - start;
  }
  if (size < header) throw new Error("This media stream has a bad box.");
  return { type, start, header, size };
}

function required(boxes: Box[], type: string): Box {
  const box = boxes.find((item) => item.type === type);
  if (!box) throw new Error("This media stream is missing " + type + ".");
  return box;
}

function sliceBox(bytes: Uint8Array, box: Box): Uint8Array {
  return bytes.slice(box.start, box.start + box.size);
}

function wrap(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.byteLength);
  writeU32(out, 0, out.byteLength);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(payload, 8);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const size = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function readU32(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function readU64(bytes: Uint8Array, offset: number): bigint {
  return (BigInt(readU32(bytes, offset)) << 32n) | BigInt(readU32(bytes, offset + 4));
}

function writeU32(bytes: Uint8Array, offset: number, value: number) {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}
