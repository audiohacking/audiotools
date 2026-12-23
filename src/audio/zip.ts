export interface ZipEntry {
  name: string;
  bytes: Uint8Array;
}

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const END_SIG = 0x06054b50;
const ZIP64_END_SIG = 0x06064b50;
const ZIP64_LOC_SIG = 0x07064b50;
const UTF8_FLAG = 0x0800;
const ZIP64_MARK = 0xffffffff;

export async function readZip(buffer: ArrayBuffer): Promise<ZipEntry[]> {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const directory = readDirectory(view, bytes.length);
  if (directory.offset + directory.size > bytes.length) throw new Error("This ZIP directory is incomplete.");

  const entries: ZipEntry[] = [];
  let offset = directory.offset;
  for (let index = 0; index < directory.count; index += 1) {
    if (offset + 46 > bytes.length || view.getUint32(offset, true) !== CENTRAL_SIG) {
      throw new Error("This ZIP directory is damaged.");
    }
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const extra = bytes.subarray(offset + 46 + nameLength, offset + 46 + nameLength + extraLength);
    const sizes = zip64Sizes(
      extra,
      view.getUint32(offset + 24, true),
      view.getUint32(offset + 20, true),
      view.getUint32(offset + 42, true),
    );
    const name = decodeName(bytes.subarray(offset + 46, offset + 46 + nameLength), flags);
    offset += 46 + nameLength + extraLength + commentLength;
    if (!name || name.endsWith("/")) continue;
    if (sizes.localOffset + 30 > bytes.length || view.getUint32(sizes.localOffset, true) !== LOCAL_SIG) {
      throw new Error(`Could not read ${name} from this ZIP.`);
    }
    const localName = view.getUint16(sizes.localOffset + 26, true);
    const localExtra = view.getUint16(sizes.localOffset + 28, true);
    const dataStart = sizes.localOffset + 30 + localName + localExtra;
    const dataEnd = dataStart + sizes.compressed;
    if (dataEnd > bytes.length) throw new Error(`Could not read ${name} from this ZIP.`);
    const compressed = bytes.subarray(dataStart, dataEnd);
    entries.push({ name, bytes: await inflate(compressed, method, name) });
  }
  return entries;
}

function readDirectory(view: DataView, length: number): { count: number; size: number; offset: number } {
  const end = findEnd(view, length);
  const disk = view.getUint16(end + 4, true);
  const startDisk = view.getUint16(end + 6, true);
  const count = view.getUint16(end + 10, true);
  const size = view.getUint32(end + 12, true);
  const offset = view.getUint32(end + 16, true);
  if (disk !== 0xffff && startDisk !== 0xffff && count !== 0xffff && size !== ZIP64_MARK && offset !== ZIP64_MARK) {
    if (disk !== 0 || startDisk !== 0) throw new Error("This ZIP uses multiple disks, which this page cannot read.");
    return { count, size, offset };
  }
  const locator = end - 20;
  if (locator < 0 || view.getUint32(locator, true) !== ZIP64_LOC_SIG) {
    throw new Error("This ZIP64 archive is incomplete.");
  }
  const zip64 = safeOffset(view.getBigUint64(locator + 8, true));
  if (zip64 + 56 > length || view.getUint32(zip64, true) !== ZIP64_END_SIG) {
    throw new Error("This ZIP64 archive is incomplete.");
  }
  if (view.getUint32(zip64 + 16, true) !== 0 || view.getUint32(zip64 + 20, true) !== 0) {
    throw new Error("This ZIP uses multiple disks, which this page cannot read.");
  }
  return {
    count: safeOffset(view.getBigUint64(zip64 + 32, true)),
    size: safeOffset(view.getBigUint64(zip64 + 40, true)),
    offset: safeOffset(view.getBigUint64(zip64 + 48, true)),
  };
}

function zip64Sizes(extra: Uint8Array, uncompressed: number, compressed: number, localOffset: number) {
  const view = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
  let cursor = 0;
  while (cursor + 4 <= extra.length) {
    const id = view.getUint16(cursor, true);
    const size = view.getUint16(cursor + 2, true);
    const start = cursor + 4;
    if (id === 1) {
      let field = start;
      if (uncompressed === ZIP64_MARK) {
        uncompressed = readZip64(view, field);
        field += 8;
      }
      if (compressed === ZIP64_MARK) {
        compressed = readZip64(view, field);
        field += 8;
      }
      if (localOffset === ZIP64_MARK) localOffset = readZip64(view, field);
      break;
    }
    cursor = start + size;
  }
  if (compressed === ZIP64_MARK || localOffset === ZIP64_MARK) throw new Error("This ZIP64 entry is incomplete.");
  return { compressed, localOffset };
}

function readZip64(view: DataView, offset: number): number {
  if (offset < 0 || offset + 8 > view.byteLength) throw new Error("This ZIP64 entry is incomplete.");
  return safeOffset(view.getBigUint64(offset, true));
}

function safeOffset(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("This ZIP is too large for this page.");
  return Number(value);
}

export async function writeZip(entries: ZipEntry[]): Promise<ArrayBuffer> {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encodeName(entry.name);
    const compressed = await deflate(entry.bytes);
    const crc = crc32(entry.bytes);
    const local = new Uint8Array(30 + name.length + compressed.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, LOCAL_SIG, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(6, UTF8_FLAG, true);
    localView.setUint16(8, 8, true);
    localView.setUint32(14, crc, true);
    localView.setUint32(18, compressed.length, true);
    localView.setUint32(22, entry.bytes.length, true);
    localView.setUint16(26, name.length, true);
    local.set(name, 30);
    local.set(compressed, 30 + name.length);
    locals.push(local);

    const central = new Uint8Array(46 + name.length);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, CENTRAL_SIG, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint16(8, UTF8_FLAG, true);
    centralView.setUint16(10, 8, true);
    centralView.setUint32(16, crc, true);
    centralView.setUint32(20, compressed.length, true);
    centralView.setUint32(24, entry.bytes.length, true);
    centralView.setUint16(28, name.length, true);
    centralView.setUint32(42, offset, true);
    central.set(name, 46);
    centrals.push(central);
    offset += local.length;
  }

  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, END_SIG, true);
  endView.setUint16(8, entries.length, true);
  endView.setUint16(10, entries.length, true);
  endView.setUint32(12, centralSize, true);
  endView.setUint32(16, offset, true);

  const total = offset + centralSize + end.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of locals) {
    out.set(part, cursor);
    cursor += part.length;
  }
  for (const part of centrals) {
    out.set(part, cursor);
    cursor += part.length;
  }
  out.set(end, cursor);
  return out.buffer;
}

function findEnd(view: DataView, length: number): number {
  const min = Math.max(0, length - 22 - 0xffff);
  for (let offset = length - 22; offset >= min; offset -= 1) {
    if (view.getUint32(offset, true) === END_SIG) return offset;
  }
  throw new Error("This file is not a ZIP archive.");
}

function decodeName(bytes: Uint8Array, flags: number): string {
  const label = flags & UTF8_FLAG ? "utf-8" : "utf-8";
  return new TextDecoder(label).decode(bytes).replace(/\\/g, "/");
}

function encodeName(name: string): Uint8Array {
  return new TextEncoder().encode(name);
}

async function inflate(bytes: Uint8Array, method: number, name: string): Promise<Uint8Array> {
  if (method === 0) return bytes.slice();
  if (method !== 8) throw new Error(`${name} uses a ZIP compression this page cannot read.`);
  const stream = new Blob([copyBytes(bytes)]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([copyBytes(bytes)]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

function copyBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
