// Writes zip files with Node's own zlib: each file deflated (level 9) where
// that makes it smaller, stored otherwise. A fixed date and the files in
// name order make the same files give the same zip. Names are marked UTF-8.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/** 2026-01-01 as a DOS date, every entry's date. */
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

/** The CRC-32 table. */
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

/** The CRC-32 of `buf`, as zip files want it. */
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** One file's local header and central directory entry. */
function headers(nameBuf, crc, deflated, size, packedSize, offset) {
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x0800, 6);
  local.writeUInt16LE(deflated ? 8 : 0, 8);
  local.writeUInt16LE(DOS_DATE, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(packedSize, 18);
  local.writeUInt32LE(size, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  const entry = Buffer.alloc(46);
  entry.writeUInt32LE(0x02014b50, 0);
  entry.writeUInt16LE(20, 4);
  entry.writeUInt16LE(20, 6);
  entry.writeUInt16LE(0x0800, 8);
  entry.writeUInt16LE(deflated ? 8 : 0, 10);
  entry.writeUInt16LE(DOS_DATE, 14);
  entry.writeUInt32LE(crc, 16);
  entry.writeUInt32LE(packedSize, 20);
  entry.writeUInt32LE(size, 24);
  entry.writeUInt16LE(nameBuf.length, 28);
  entry.writeUInt32LE(offset, 42);
  return { local, entry };
}

/** Writes `names` (paths under `dir`) into the zip file `outFile`. */
export function zip(dir, names, outFile) {
  const parts = [];
  const central = [];
  let offset = 0;
  const sorted = [...names].sort();
  for (const name of sorted) {
    const data = fs.readFileSync(path.join(dir, name));
    const packed = zlib.deflateRawSync(data, { level: 9 });
    const deflated = packed.length < data.length;
    const body = deflated ? packed : data;
    const nameBuf = Buffer.from(name, 'utf8');
    const { local, entry } = headers(nameBuf, crc32(data), deflated, data.length, body.length, offset);
    parts.push(local, nameBuf, body);
    central.push(entry, nameBuf);
    offset += local.length + nameBuf.length + body.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(sorted.length, 8);
  end.writeUInt16LE(sorted.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  fs.writeFileSync(outFile, Buffer.concat([...parts, centralBuf, end]));
}
