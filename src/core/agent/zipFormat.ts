// The zip format for the agent's zip and unzip (brief more-tools item 7, 2026-11-25), with Node's own zlib and no
// npm package: reading an archive's central directory and checking every entry before anything is written, and the
// headers of a new archive. Pure (Buffers in and out); the glue in src/control/agentZip.ts streams the data.
// Unzip refuses, before writing a byte: names that leave the folder (zip-slip: "..", a drive, a leading slash, a
// device name), links, encrypted or unknown compression, Zip64, duplicate names, and archives past the caps below.
import { folderName } from "./actPaths";

/** More entries than a person zips by hand; past this an archive is a backup or a zip bomb, not the agent's job. */
export const MAX_ZIP_ENTRIES = 5000;
/** Everything unpacked, or packed, at most: the agent waits for it with no progress shown. */
export const MAX_ZIP_BYTES = 1024 ** 3;
/** The end record is 22 bytes plus a comment of up to 65,535. */
export const EOCD_MIN = 22;
export const EOCD_SEARCH = EOCD_MIN + 0xffff;
const LOCAL_MIN = 30;
const CENTRAL_MIN = 46;

const SIG = { local: 0x04034b50, central: 0x02014b50, end: 0x06054b50, descriptor: 0x08074b50 } as const;
const FLAG_ENCRYPTED = 0x1;
const FLAG_DESCRIPTOR = 0x8;
const FLAG_UTF8 = 0x800;
const STORED = 0;
const DEFLATED = 8;
/** "Version made by" high byte 3: Unix, whose mode sits in the top 16 bits of the external attributes. */
const MADE_BY_UNIX = 3;
const S_IFMT = 0xf000;
const S_IFLNK = 0xa000;
/** The DOS attribute byte: a reparse point (a Windows link or junction). */
const DOS_REPARSE = 0x400;
/** Zip 2.0 (deflate, data descriptors) for what this writes. */
const VERSION = 20;
/** Zip64 markers: an archive or entry too big for the classic fields. */
const U16_MAX = 0xffff;
const U32_MAX = 0xffffffff;

export interface ZipEntry {
  /** As stored, with "/" between parts. */
  name: string;
  /** The checked parts of the name, a directory's without its trailing slash. */
  parts: string[];
  dir: boolean;
  method: typeof STORED | typeof DEFLATED;
  crc: number;
  compressed: number;
  size: number;
  localOffset: number;
}

export type Checked<T> = ({ ok: true } & T) | { ok: false; reason: string };
const no = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
const DAMAGED = "That zip is damaged or not a zip file.";

export interface CentralDirectory {
  offset: number;
  size: number;
  count: number;
}

/**
 * The central directory's place, from the archive's last bytes (`tail`, which starts at `tailStart` in the file).
 * The end record must close the file exactly (its comment length says where: nothing hides after it), and the
 * central directory must end right where the end record starts: a fake end record inside a comment also
 * closes the file, but its directory does not end there. One disk only; Zip64 is refused.
 */
export function findCentralDirectory(tail: Buffer, tailStart: number): Checked<CentralDirectory> {
  for (let i = tail.length - EOCD_MIN; i >= 0; i -= 1) {
    if (tail.readUInt32LE(i) !== SIG.end) continue;
    if (i + EOCD_MIN + tail.readUInt16LE(i + 20) !== tail.length) continue;
    if (tail.readUInt32LE(i + 16) + tail.readUInt32LE(i + 12) !== tailStart + i && tail.readUInt32LE(i + 16) !== U32_MAX) continue;
    const disk = tail.readUInt16LE(i + 4);
    const cdDisk = tail.readUInt16LE(i + 6);
    const here = tail.readUInt16LE(i + 8);
    const count = tail.readUInt16LE(i + 10);
    const size = tail.readUInt32LE(i + 12);
    const offset = tail.readUInt32LE(i + 16);
    if (count === U16_MAX || size === U32_MAX || offset === U32_MAX) return no("That zip is too big to unpack here (Zip64).");
    if (disk !== 0 || cdDisk !== 0 || here !== count) return no("That zip is split over several files: it can't be unpacked here.");
    return { ok: true, offset, size, count };
  }
  return no(DAMAGED);
}

/** A name's parts if it may be written inside the new folder, or why not. */
export function entryParts(raw: string): Checked<{ parts: string[]; dir: boolean }> {
  const name = raw.replace(/\\/g, "/");
  const dir = name.endsWith("/");
  const body = dir ? name.slice(0, -1) : name;
  if (body === "") return no("That zip holds an entry with no name.");
  if (body.startsWith("/") || /^[a-z]:/i.test(body)) return no("That zip holds a path that starts outside its folder: nothing was unpacked.");
  const parts = body.split("/");
  for (const part of parts) {
    if (part === "." || part === "..") return no("That zip holds a path that climbs out of its folder (\"..\"): nothing was unpacked.");
    // The rules for any new name: no empty part, no device names, no ":" (another stream), no ending dot or space.
    // folderName trims, and Windows drops ending spaces, so "a " and "a" would land on one name: checked as given.
    if (part !== part.trim() || !folderName(part).ok) return no("That zip holds a name Windows can't use safely: nothing was unpacked.");
  }
  return { ok: true, parts, dir };
}

const decoder = new TextDecoder("utf-8", { fatal: true });

function decodeName(bytes: Buffer, utf8: boolean): string | null {
  if (!utf8) return bytes.toString("latin1");
  try {
    return decoder.decode(bytes);
  } catch {
    return null;
  }
}

/** The entries of a central directory (`count` of them), each checked; any problem refuses the whole archive. */
export function parseEntries(cd: Buffer, count: number): Checked<{ entries: ZipEntry[] }> {
  if (count > MAX_ZIP_ENTRIES) return no(`That zip holds more than ${MAX_ZIP_ENTRIES} entries: unpack it in File Explorer.`);
  const entries: ZipEntry[] = [];
  const seen = new Set<string>();
  let total = 0;
  let at = 0;
  for (let n = 0; n < count; n += 1) {
    if (at + CENTRAL_MIN > cd.length || cd.readUInt32LE(at) !== SIG.central) return no(DAMAGED);
    const madeBy = cd.readUInt16LE(at + 4) >> 8;
    const flags = cd.readUInt16LE(at + 8);
    const method = cd.readUInt16LE(at + 10);
    const crc = cd.readUInt32LE(at + 16);
    const compressed = cd.readUInt32LE(at + 20);
    const size = cd.readUInt32LE(at + 24);
    const nameLen = cd.readUInt16LE(at + 28);
    const extraLen = cd.readUInt16LE(at + 30);
    const commentLen = cd.readUInt16LE(at + 32);
    const external = cd.readUInt32LE(at + 38);
    const localOffset = cd.readUInt32LE(at + 42);
    const end = at + CENTRAL_MIN + nameLen + extraLen + commentLen;
    if (end > cd.length) return no(DAMAGED);
    const name = decodeName(cd.subarray(at + CENTRAL_MIN, at + CENTRAL_MIN + nameLen), (flags & FLAG_UTF8) !== 0);
    at = end;
    if (name === null) return no("That zip holds a name that is not readable text: nothing was unpacked.");
    if (flags & FLAG_ENCRYPTED) return no("That zip is password-protected: unpack it in File Explorer.");
    if (method !== STORED && method !== DEFLATED) return no("That zip uses a kind of compression Windows' own zip can't read.");
    if (compressed === U32_MAX || size === U32_MAX || localOffset === U32_MAX) return no("That zip is too big to unpack here (Zip64).");
    const link = (madeBy === MADE_BY_UNIX && ((external >>> 16) & S_IFMT) === S_IFLNK) || (external & DOS_REPARSE) !== 0;
    if (link) return no("That zip holds a link: nothing was unpacked.");
    const checked = entryParts(name);
    if (!checked.ok) return checked;
    // Windows names ignore case: a second "Notes.txt" would land on the first.
    const key = checked.parts.join("/").toLowerCase();
    if (seen.has(key)) return no("That zip holds two entries with the same name: nothing was unpacked.");
    seen.add(key);
    total += size;
    if (total > MAX_ZIP_BYTES) return no("That zip unpacks to more than 1 GB: unpack it in File Explorer.");
    entries.push({ name, parts: checked.parts, dir: checked.dir, method, crc, compressed, size, localOffset });
  }
  return { ok: true, entries };
}

/** Where an entry's data starts, from its local header (only its lengths are used: the name is the central one). */
export function dataStart(local: Buffer, entry: ZipEntry): Checked<{ start: number }> {
  if (local.length < LOCAL_MIN || local.readUInt32LE(0) !== SIG.local) return no(DAMAGED);
  return { ok: true, start: entry.localOffset + LOCAL_MIN + local.readUInt16LE(26) + local.readUInt16LE(28) };
}

export const LOCAL_HEADER_BYTES = LOCAL_MIN;

// ---------- writing ----------

/** MS-DOS date and time (2-second steps, local time), as zip stores them. */
export function dosTime(at: Date): { time: number; date: number } {
  const year = Math.max(1980, at.getFullYear());
  return {
    time: (at.getHours() << 11) | (at.getMinutes() << 5) | Math.floor(at.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate(),
  };
}

export interface WrittenEntry {
  name: string;
  dir: boolean;
  crc: number;
  compressed: number;
  size: number;
  offset: number;
  at: Date;
}

/** A file's local header: deflated, sizes in the data descriptor after the data. A folder's: stored, empty. */
export function localHeader(e: Pick<WrittenEntry, "name" | "dir" | "at">): Buffer {
  const name = Buffer.from(e.name, "utf8");
  const b = Buffer.alloc(LOCAL_MIN + name.length);
  const { time, date } = dosTime(e.at);
  b.writeUInt32LE(SIG.local, 0);
  b.writeUInt16LE(VERSION, 4);
  b.writeUInt16LE(FLAG_UTF8 | (e.dir ? 0 : FLAG_DESCRIPTOR), 6);
  b.writeUInt16LE(e.dir ? STORED : DEFLATED, 8);
  b.writeUInt16LE(time, 10);
  b.writeUInt16LE(date, 12);
  // crc and sizes (14-25) stay 0: a folder has none, a file's follow its data.
  b.writeUInt16LE(name.length, 26);
  name.copy(b, LOCAL_MIN);
  return b;
}

export function dataDescriptor(e: Pick<WrittenEntry, "crc" | "compressed" | "size">): Buffer {
  const b = Buffer.alloc(16);
  b.writeUInt32LE(SIG.descriptor, 0);
  b.writeUInt32LE(e.crc >>> 0, 4);
  b.writeUInt32LE(e.compressed, 8);
  b.writeUInt32LE(e.size, 12);
  return b;
}

export function centralHeader(e: WrittenEntry): Buffer {
  const name = Buffer.from(e.name, "utf8");
  const b = Buffer.alloc(CENTRAL_MIN + name.length);
  const { time, date } = dosTime(e.at);
  b.writeUInt32LE(SIG.central, 0);
  b.writeUInt16LE(VERSION, 4); // made by: DOS/Windows (high byte 0)
  b.writeUInt16LE(VERSION, 6);
  b.writeUInt16LE(FLAG_UTF8 | (e.dir ? 0 : FLAG_DESCRIPTOR), 8);
  b.writeUInt16LE(e.dir ? STORED : DEFLATED, 10);
  b.writeUInt16LE(time, 12);
  b.writeUInt16LE(date, 14);
  b.writeUInt32LE(e.crc >>> 0, 16);
  b.writeUInt32LE(e.compressed, 20);
  b.writeUInt32LE(e.size, 24);
  b.writeUInt16LE(name.length, 28);
  // extra, comment, disk, internal attributes: 0. External: the DOS directory bit for a folder.
  b.writeUInt32LE(e.dir ? 0x10 : 0, 38);
  b.writeUInt32LE(e.offset, 42);
  name.copy(b, CENTRAL_MIN);
  return b;
}

export function endRecord(count: number, cdSize: number, cdOffset: number): Buffer {
  const b = Buffer.alloc(EOCD_MIN);
  b.writeUInt32LE(SIG.end, 0);
  b.writeUInt16LE(count, 8);
  b.writeUInt16LE(count, 10);
  b.writeUInt32LE(cdSize, 12);
  b.writeUInt32LE(cdOffset, 16);
  return b;
}
