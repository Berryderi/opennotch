// The agent's zip and unzip on disk (brief more-tools item 7, 2026-11-25): Node's zlib streams, no npm package and no
// other program. The archive's entries are all checked (zipFormat.ts) before the first byte is written; each entry's
// data is then streamed out with its real size capped at the size it declared and its CRC checked. Only new files
// and folders are made ("wx" and non-recursive mkdir): nothing is ever replaced. Paths are the caller's, checked
// against the user's folders there; this file adds that every unpacked path stays inside the new folder.
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, unlink, writeFile, type FileHandle } from "node:fs/promises";
import { PassThrough, Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { crc32, createDeflateRaw, createInflateRaw } from "node:zlib";
import { insideOrSame } from "../core/agent/actPaths";
import {
  centralHeader, dataDescriptor, dataStart, endRecord, EOCD_SEARCH, findCentralDirectory, LOCAL_HEADER_BYTES, localHeader,
  MAX_ZIP_BYTES, MAX_ZIP_ENTRIES, parseEntries, type WrittenEntry, type ZipEntry,
} from "../core/agent/zipFormat";

/** A reason the model can act on. */
export class ZipRefusal extends Error {}

const DAMAGED = "That zip is damaged: what was unpacked before the problem is in the new folder.";
const PACK_TOO_BIG = "That is more than 1 GB: zip it in File Explorer.";

/** Counts bytes and their CRC on the way through, failing once more than `cap` have passed. */
function counter(cap: number, tooMuch: string): Transform & { bytes: number; crc: number } {
  const t = new Transform({
    transform(chunk: Buffer, _enc, done) {
      t.bytes += chunk.length;
      if (t.bytes > cap) return done(new ZipRefusal(tooMuch));
      t.crc = crc32(chunk, t.crc);
      done(null, chunk);
    },
  }) as Transform & { bytes: number; crc: number };
  t.bytes = 0;
  t.crc = 0;
  return t;
}

async function readAt(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buf, 0, length, position);
  return buf.subarray(0, bytesRead);
}

/** A folder made here, or one already made here this run; never a link or a file in its place. */
async function folderAt(p: string): Promise<void> {
  try {
    await mkdir(p);
  } catch (err) {
    if ((err as { code?: unknown }).code !== "EEXIST") throw err;
    const st = await lstat(p);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new ZipRefusal("Something in the way is not a folder: unpacking stopped.");
  }
}

/** The NTFS stream holding the Mark of the Web: where a file came from (ZoneId=3 is the internet). */
const ZONE_STREAM = "Zone.Identifier";

/**
 * The archive's Mark of the Web, or null when it has none (security review of 436763c). Every file unpacked from a
 * marked archive gets the same mark, as File Explorer does, so Windows (SmartScreen, Office's Protected View) still
 * warns before running or opening a downloaded program from it. Can't tell (anything but "no such stream"): refused.
 */
async function webMark(zipPath: string): Promise<Buffer | null> {
  try {
    return await readFile(`${zipPath}:${ZONE_STREAM}`);
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") return null;
    throw new ZipRefusal("Windows would not say whether that zip was downloaded, so nothing was unpacked.");
  }
}

/** Every entry of the archive at `zipPath`, checked, before anything is written. */
export async function zipEntries(zipPath: string): Promise<{ entries: ZipEntry[]; cdOffset: number }> {
  const handle = await open(zipPath, "r");
  try {
    const { size } = await handle.stat();
    if (size > MAX_ZIP_BYTES) throw new ZipRefusal("That zip is over 1 GB: unpack it in File Explorer.");
    const tailStart = Math.max(0, size - EOCD_SEARCH);
    const tail = await readAt(handle, tailStart, size - tailStart);
    const where = findCentralDirectory(tail, tailStart);
    if (!where.ok) throw new ZipRefusal(where.reason);
    const parsed = parseEntries(await readAt(handle, where.offset, where.size), where.count);
    if (!parsed.ok) throw new ZipRefusal(parsed.reason);
    return { entries: parsed.entries, cdOffset: where.offset };
  } catch (err) {
    // A short read or a field past the end: the archive is not what it says.
    if (err instanceof RangeError) throw new ZipRefusal("That zip is damaged or not a zip file.");
    throw err;
  } finally {
    await handle.close();
  }
}

/**
 * Unpacks the archive into `dest`, a folder that must not exist yet (made here, not recursively). Returns how many
 * files were written. Stops at the first problem, leaving what was written so far.
 */
export async function unzipInto(zipPath: string, dest: string): Promise<{ files: number }> {
  const { entries, cdOffset } = await zipEntries(zipPath);
  const mark = await webMark(zipPath);
  await mkdir(dest);
  const handle = await open(zipPath, "r");
  let files = 0;
  try {
    for (const entry of entries) {
      const target = [dest, ...entry.parts].join("\\");
      // The names were checked part by part; the joined path must still be inside the new folder.
      if (!insideOrSame(target, dest) || target === dest) throw new ZipRefusal("That zip holds a path outside its folder: unpacking stopped.");
      let folder = dest;
      for (const part of entry.dir ? entry.parts : entry.parts.slice(0, -1)) {
        folder = `${folder}\\${part}`;
        await folderAt(folder);
      }
      if (entry.dir) continue;
      const located = dataStart(await readAt(handle, entry.localOffset, LOCAL_HEADER_BYTES), entry);
      if (!located.ok || located.start + entry.compressed > cdOffset) throw new ZipRefusal(DAMAGED);
      const count = counter(entry.size, DAMAGED);
      const source = entry.compressed === 0 ? [] : [createReadStream(zipPath, { start: located.start, end: located.start + entry.compressed - 1 })];
      if (source.length === 0 && entry.size !== 0) throw new ZipRefusal(DAMAGED);
      const body = source.length === 0 ? new PassThrough().end() : source[0]!;
      const unpack = entry.method === 8 && source.length > 0 ? createInflateRaw() : new PassThrough();
      // "wx": a new file only. It is made empty and marked before any data goes in, so a file left by a failure part
      // way (a zip bomb, a damaged entry) still carries the mark (security review of 63fab0f).
      await (await open(target, "wx").catch((err: unknown) => {
        throw (err as { code?: unknown }).code === "EEXIST" ? new ZipRefusal("Something with that name was already there: unpacking stopped.") : err;
      })).close();
      if (mark !== null) {
        await writeFile(`${target}:${ZONE_STREAM}`, mark).catch(() => {
          throw new ZipRefusal("A file from that downloaded zip could not be marked as downloaded, so unpacking stopped.");
        });
      }
      // "r+": into the file just made, keeping its mark (only the main stream is written).
      await pipeline(body, unpack, count, createWriteStream(target, { flags: "r+" })).catch((err: unknown) => {
        throw err instanceof ZipRefusal ? err : new ZipRefusal(DAMAGED);
      });
      if (count.bytes !== entry.size || count.crc >>> 0 !== entry.crc >>> 0) throw new ZipRefusal(DAMAGED);
      files += 1;
    }
  } finally {
    await handle.close();
  }
  return { files };
}

export interface Source {
  /** Full path on disk. */
  path: string;
  /** Its name inside the archive, "/" between parts. */
  name: string;
  dir: boolean;
  modified: Date;
}

/** The file, or the folder and everything under it (the folder's own name first, as File Explorer does). */
async function sources(path: string, name: string): Promise<{ list: Source[]; bytes: number }> {
  const list: Source[] = [];
  let bytes = 0;
  const visit = async (p: string, n: string): Promise<void> => {
    const st = await lstat(p);
    // A link or junction would pull in whatever it points at: the whole zip is refused instead.
    if (st.isSymbolicLink()) throw new ZipRefusal("That holds a link or junction: links are not zipped, so nothing was.");
    if (list.length >= MAX_ZIP_ENTRIES) throw new ZipRefusal(`That holds more than ${MAX_ZIP_ENTRIES} files and folders: use File Explorer.`);
    if (st.isDirectory()) {
      list.push({ path: p, name: `${n}/`, dir: true, modified: st.mtime });
      for (const child of (await readdir(p)).sort()) await visit(`${p}\\${child}`, `${n}/${child}`);
      return;
    }
    bytes += st.size;
    if (bytes > MAX_ZIP_BYTES) throw new ZipRefusal(PACK_TOO_BIG);
    list.push({ path: p, name: n, dir: false, modified: st.mtime });
  };
  await visit(path, name);
  return { list, bytes };
}

/** Packs `path` (a file or a folder) into a new archive at `dest` ("wx": never replacing). Returns how many files. */
export async function zipInto(path: string, name: string, dest: string): Promise<{ files: number }> {
  return writeZip((await sources(path, name)).list, dest);
}

/**
 * Packs several files and folders, each under its own name at the top of the archive, into a new archive at `dest`
 * ("wx": never replacing). The caps count all of them together. The names must differ (the caller checks).
 */
export async function zipManyInto(items: readonly { path: string; name: string }[], dest: string): Promise<{ files: number }> {
  const list: Source[] = [];
  let bytes = 0;
  for (const item of items) {
    const walked = await sources(item.path, item.name);
    bytes += walked.bytes;
    if (bytes > MAX_ZIP_BYTES) throw new ZipRefusal(PACK_TOO_BIG);
    list.push(...walked.list);
    if (list.length > MAX_ZIP_ENTRIES) throw new ZipRefusal(`That holds more than ${MAX_ZIP_ENTRIES} files and folders: use File Explorer.`);
  }
  return writeZip(list, dest);
}

/** Writes the walked files and folders into a new archive at `dest`; a failure part way removes that archive. */
export async function writeZip(list: readonly Source[], dest: string): Promise<{ files: number }> {
  const out = await open(dest, "wx");
  let offset = 0;
  const write = async (b: Buffer): Promise<void> => {
    await out.write(b);
    offset += b.length;
  };
  const written: WrittenEntry[] = [];
  let ok = false;
  try {
    for (const s of list) {
      const start = offset;
      await write(localHeader({ name: s.name, dir: s.dir, at: s.modified }));
      if (s.dir) {
        written.push({ name: s.name, dir: true, crc: 0, compressed: 0, size: 0, offset: start, at: s.modified });
        continue;
      }
      const count = counter(MAX_ZIP_BYTES, PACK_TOO_BIG);
      let compressed = 0;
      const sink = new Writable({
        write(chunk: Buffer, _enc, done) {
          compressed += chunk.length;
          write(chunk).then(() => done(), done);
        },
      });
      await pipeline(createReadStream(s.path), count, createDeflateRaw(), sink);
      const entry = { name: s.name, dir: false, crc: count.crc >>> 0, compressed, size: count.bytes, offset: start, at: s.modified };
      await write(dataDescriptor(entry));
      written.push(entry);
    }
    const cdOffset = offset;
    for (const e of written) await write(centralHeader(e));
    await write(endRecord(written.length, offset - cdOffset, cdOffset));
    ok = true;
  } finally {
    await out.close();
    // Only the archive this call made is removed, and only when it is incomplete.
    if (!ok) await unlink(dest).catch(() => {});
  }
  return { files: written.filter((e) => !e.dir).length };
}
