import { inflateRawSync } from 'node:zlib';
import { OFFICE_MANIFEST_MAX_BYTES, OFFICE_PACKAGE_MAX_BYTES, OFFICE_PAYLOAD_MAX_BYTES } from '../shared/office-package.js';

export class OfficePackageError extends Error {
  constructor(public readonly code: string, message: string) { super(message); }
}
export function packageCheck(ok: unknown, code: string, message: string): asserts ok {
  if (!ok) throw new OfficePackageError(code, message);
}
const crcTable = Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
export function packageCrc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) c = crcTable[(c ^ byte) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Small, interoperable ZIP32 writer: two UTF-8 entries, stored without temporary files. */
export function writeOfficeZip(files: ReadonlyMap<string, Buffer>): Buffer {
  const local: Buffer[] = [], central: Buffer[] = []; let offset = 0, centralBytes = 0;
  for (const [file, bytes] of files) {
    const name = Buffer.from(file), header = Buffer.alloc(30), directory = Buffer.alloc(46), crc = packageCrc32(bytes);
    header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x800, 6);
    header.writeUInt16LE(0x21, 12); header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(bytes.length, 18); header.writeUInt32LE(bytes.length, 22); header.writeUInt16LE(name.length, 26);
    directory.writeUInt32LE(0x02014b50); directory.writeUInt16LE(20, 4); directory.writeUInt16LE(20, 6);
    directory.writeUInt16LE(0x800, 8); directory.writeUInt16LE(0x21, 14); directory.writeUInt32LE(crc, 16);
    directory.writeUInt32LE(bytes.length, 20); directory.writeUInt32LE(bytes.length, 24);
    directory.writeUInt16LE(name.length, 28); directory.writeUInt32LE(offset, 42);
    local.push(header, name, bytes); central.push(directory, name);
    offset += header.length + name.length + bytes.length; centralBytes += directory.length + name.length;
  }
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.size, 8); end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(centralBytes, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}

/** Deliberately bounded ZIP subset. Never extracts paths or invokes an archive command. */
export function readOfficeZip(zip: Buffer): Map<string, Buffer> {
  const check = (ok: unknown) => packageCheck(ok, 'ZIP_INVALID', 'Archivio ZIP non valido, incompleto o non supportato');
  check(zip.length >= 22 && zip.length <= OFFICE_PACKAGE_MAX_BYTES);
  const end = zip.length - 22;
  check(zip.readUInt32LE(end) === 0x06054b50 && zip.readUInt16LE(end + 4) === 0 && zip.readUInt16LE(end + 6) === 0 && zip.readUInt16LE(end + 20) === 0);
  const count = zip.readUInt16LE(end + 10), start = zip.readUInt32LE(end + 16);
  check(count === 2 && zip.readUInt16LE(end + 8) === count && start + zip.readUInt32LE(end + 12) === end);
  const files = new Map<string, Buffer>(), ranges: [number, number][] = []; let cursor = start;
  for (let i = 0; i < count; i++) {
    check(cursor + 46 <= end && zip.readUInt32LE(cursor) === 0x02014b50);
    const flags = zip.readUInt16LE(cursor + 8), method = zip.readUInt16LE(cursor + 10), crc = zip.readUInt32LE(cursor + 16);
    const packed = zip.readUInt32LE(cursor + 20), size = zip.readUInt32LE(cursor + 24), names = zip.readUInt16LE(cursor + 28);
    const extra = zip.readUInt16LE(cursor + 30), comment = zip.readUInt16LE(cursor + 32), local = zip.readUInt32LE(cursor + 42);
    check(cursor + 46 + names + extra + comment <= end && (flags === 0 || flags === 0x800) && (method === 0 || method === 8));
    check(zip.readUInt16LE(cursor + 34) === 0 && extra === 0 && comment === 0);
    const kind = (zip.readUInt32LE(cursor + 38) >>> 16) & 0xf000;
    check(kind === 0 || kind === 0x8000);
    const file = zip.subarray(cursor + 46, cursor + 46 + names).toString('utf8');
    packageCheck((file === 'manifest.xml' || file === 'office.json') && !files.has(file), 'ZIP_FILES', 'File mancante, inatteso o duplicato nel pacchetto');
    const limit = file === 'manifest.xml' ? OFFICE_MANIFEST_MAX_BYTES : OFFICE_PAYLOAD_MAX_BYTES;
    check(size > 0 && size <= limit && packed <= OFFICE_PACKAGE_MAX_BYTES && local + 30 <= start);
    check(zip.readUInt32LE(local) === 0x04034b50 && zip.readUInt16LE(local + 6) === flags && zip.readUInt16LE(local + 8) === method);
    check(zip.readUInt32LE(local + 14) === crc && zip.readUInt32LE(local + 18) === packed && zip.readUInt32LE(local + 22) === size);
    const localName = zip.readUInt16LE(local + 26), localExtra = zip.readUInt16LE(local + 28), data = local + 30 + localName + localExtra;
    check(localExtra === 0 && localName === names && data + packed <= start);
    check(zip.subarray(local + 30, local + 30 + names).equals(zip.subarray(cursor + 46, cursor + 46 + names)));
    let bytes: Buffer;
    try { bytes = method === 0 ? Buffer.from(zip.subarray(data, data + packed)) : inflateRawSync(zip.subarray(data, data + packed), { maxOutputLength: limit }); }
    catch { throw new OfficePackageError('ZIP_INVALID', 'Contenuto ZIP compresso non valido'); }
    check(bytes.length === size && packageCrc32(bytes) === crc);
    files.set(file, bytes); ranges.push([local, data + packed]); cursor += 46 + names + extra + comment;
  }
  check(cursor === end); ranges.sort((a, b) => a[0] - b[0]);
  check(ranges[0][0] === 0 && ranges[0][1] === ranges[1][0] && ranges[1][1] === start);
  packageCheck(files.has('manifest.xml') && files.has('office.json'), 'ZIP_FILES', 'Mancano i file necessari al pacchetto');
  return files;
}
