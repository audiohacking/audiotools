interface Element {
  id: number;
  start: number;
  header: number;
  size: number;
  unknown: boolean;
}

const EBML = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const INFO = 0x1549a966;
const TRACKS = 0x1654ae6b;
const TRACK_ENTRY = 0xae;
const TRACK_NUMBER = 0xd7;
const CLUSTER = 0x1f43b675;
const TIMECODE = 0xe7;
const SIMPLE_BLOCK = 0xa3;
const BLOCK_GROUP = 0xa0;
const BLOCK = 0xa1;

export function muxWebm(video: ArrayBuffer, audio: ArrayBuffer): ArrayBuffer {
  const videoBytes = new Uint8Array(video);
  const audioBytes = new Uint8Array(audio);
  const videoSegment = segmentChildren(videoBytes);
  const audioSegment = segmentChildren(audioBytes);
  const info = sliceElement(videoBytes, required(videoSegment, INFO));
  const videoTracks = required(videoSegment, TRACKS);
  const audioTracks = required(audioSegment, TRACKS);
  const videoEntry = required(childElements(videoBytes, videoTracks), TRACK_ENTRY);
  const audioEntry = rewriteTrackNumber(sliceElement(audioBytes, required(childElements(audioBytes, audioTracks), TRACK_ENTRY)), 2);
  const tracks = master(TRACKS, concat([sliceElement(videoBytes, videoEntry), audioEntry]));
  const clusters = [
    ...clustersOf(videoBytes, videoSegment, 1),
    ...clustersOf(audioBytes, audioSegment, 2),
  ].sort((left, right) => left.time - right.time || left.track - right.track);
  const payload = concat([info, tracks, ...clusters.map((cluster) => cluster.bytes)]);
  const header = sliceElement(videoBytes, required(topElements(videoBytes), EBML));
  return concat([header, idBytes(SEGMENT), sizeBytes(payload.byteLength), payload]).slice().buffer;
}

function clustersOf(bytes: Uint8Array, children: Element[], track: number) {
  return children
    .filter((element) => element.id === CLUSTER)
    .map((element) => {
      const rewritten = rewriteCluster(sliceElement(bytes, element), track);
      return { time: clusterTime(rewritten), track, bytes: rewritten };
    });
}

function rewriteCluster(cluster: Uint8Array, track: number): Uint8Array {
  const copy = cluster.slice();
  const parent = elementAt(copy, 0);
  for (const child of childElements(copy, parent)) {
    if (child.id === SIMPLE_BLOCK) rewriteBlockTrack(copy, child, track);
    if (child.id === BLOCK_GROUP) {
      for (const nested of childElements(copy, child)) {
        if (nested.id === BLOCK) rewriteBlockTrack(copy, nested, track);
      }
    }
  }
  return copy;
}

function rewriteBlockTrack(bytes: Uint8Array, block: Element, track: number) {
  const offset = block.start + block.header;
  const current = readVint(bytes, offset);
  if (current.length !== 1) throw new Error("This video stream uses an unsupported track number.");
  bytes[offset] = 0x80 | track;
}

function rewriteTrackNumber(entry: Uint8Array, track: number): Uint8Array {
  const copy = entry.slice();
  const number = required(childElements(copy, elementAt(copy, 0)), TRACK_NUMBER);
  if (number.size !== 1) throw new Error("This video stream uses an unsupported track number.");
  copy[number.start + number.header] = track;
  return copy;
}

function clusterTime(cluster: Uint8Array): number {
  const timecode = childElements(cluster, elementAt(cluster, 0)).find((element) => element.id === TIMECODE);
  if (!timecode) return 0;
  let value = 0;
  for (let index = 0; index < timecode.size; index += 1) value = value * 256 + cluster[timecode.start + timecode.header + index];
  return value;
}

function segmentChildren(bytes: Uint8Array): Element[] {
  const segment = required(topElements(bytes), SEGMENT);
  return childElements(bytes, segment);
}

function topElements(bytes: Uint8Array): Element[] {
  return readElements(bytes, 0, bytes.byteLength);
}

function childElements(bytes: Uint8Array, parent: Element): Element[] {
  const end = parent.unknown ? bytes.byteLength : parent.start + parent.header + parent.size;
  return readElements(bytes, parent.start + parent.header, end);
}

function readElements(bytes: Uint8Array, start: number, end: number): Element[] {
  const elements: Element[] = [];
  let offset = start;
  while (offset < end) {
    const element = elementAt(bytes, offset);
    const next = element.start + element.header + element.size;
    if (next > end && !element.unknown) break;
    elements.push(element);
    offset = element.unknown ? end : next;
  }
  return elements;
}

function elementAt(bytes: Uint8Array, start: number): Element {
  const id = readId(bytes, start);
  const size = readVint(bytes, start + id.length);
  return {
    id: id.value,
    start,
    header: id.length + size.length,
    size: size.value,
    unknown: size.unknown,
  };
}

function required(elements: Element[], id: number): Element {
  const element = elements.find((item) => item.id === id);
  if (!element) throw new Error("This video stream is missing a required WebM element.");
  return element;
}

function sliceElement(bytes: Uint8Array, element: Element): Uint8Array {
  const end = element.unknown ? bytes.byteLength : element.start + element.header + element.size;
  return bytes.slice(element.start, end);
}

function master(id: number, payload: Uint8Array): Uint8Array {
  return concat([idBytes(id), sizeBytes(payload.byteLength), payload]);
}

function readId(bytes: Uint8Array, offset: number): { value: number; length: number } {
  const length = vintLength(bytes[offset], 4);
  let value = 0;
  for (let index = 0; index < length; index += 1) value = value * 256 + bytes[offset + index];
  return { value, length };
}

function readVint(bytes: Uint8Array, offset: number): { value: number; length: number; unknown: boolean } {
  const length = vintLength(bytes[offset], 8);
  let value = bytes[offset] & (0xff >> length);
  for (let index = 1; index < length; index += 1) value = value * 256 + bytes[offset + index];
  const unknown = value === 2 ** (7 * length) - 1;
  return { value, length, unknown };
}

function vintLength(first: number, max: number): number {
  for (let length = 1; length <= max; length += 1) {
    if (first & (0x80 >> (length - 1))) return length;
  }
  throw new Error("This video stream has a bad length.");
}

function idBytes(id: number): Uint8Array {
  const bytes: number[] = [];
  let value = id;
  while (value > 0) {
    bytes.unshift(value & 0xff);
    value = Math.floor(value / 256);
  }
  return new Uint8Array(bytes);
}

function sizeBytes(size: number): Uint8Array {
  const out = new Uint8Array(8);
  out[0] = 0x01;
  let value = size;
  for (let index = 7; index >= 1; index -= 1) {
    out[index] = value & 0xff;
    value = Math.floor(value / 256);
  }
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
