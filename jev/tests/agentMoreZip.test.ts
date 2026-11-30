import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { UserFolders } from "../src/core/agent/actPaths";
import { describeCall, workingText } from "../src/core/agent/describe";
import { isFileRequest, routeTools } from "../src/core/agent/router";
import { toolByName } from "../src/core/agent/tools";
import { entryParts, MAX_ZIP_BYTES, MAX_ZIP_ENTRIES } from "../src/core/agent/zipFormat";
import { moreSetup } from "./agentMoreSetup";
import { unzipInto, writeZip } from "../src/control/agentZip";

// Jev's file tools take only full Windows paths (C:\...) into the Windows user folders, and these tests make junctions
// and Zone.Identifier marks: the ones that touch those folders on disk run on Windows only (the Windows run before each merge covers them).
const notWindows = process.platform !== "win32";

const OUT = path.join(__dirname, "..", "out");
let base = "";
let folders: UserFolders;
let dl = "";

beforeEach(() => {
  mkdirSync(OUT, { recursive: true });
  base = mkdtempSync(path.join(OUT, "agent-zip-"));
  const make = (name: string) => {
    const p = path.join(base, name);
    mkdirSync(p, { recursive: true });
    return p;
  };
  dl = make("Downloads");
  folders = { desktop: make("Desktop"), documents: make("Documents"), downloads: dl, pictures: make("Pictures"), music: make("Music"), videos: make("Videos") };
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const zips = () => moreSetup({ folders: () => folders });
const inDl = (...parts: string[]) => path.join(dl, ...parts);

interface Raw {
  name: string;
  data?: Buffer;
  /** Defaults: deflated, the real size and CRC. */
  method?: number;
  size?: number;
  crc?: number;
  flags?: number;
  madeBy?: number;
  external?: number;
}

/** A zip built byte by byte, so an entry can say anything a hostile archive might. */
function rawZip(entries: Raw[], opts: { count?: number; cdSize?: number } = {}): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const data = e.data ?? Buffer.from("");
    const method = e.method ?? 8;
    const body = method === 8 ? deflateRawSync(data) : data;
    const name = Buffer.from(e.name, "utf8");
    const flags = e.flags ?? 0x800;
    const crc = e.crc ?? crc32(data);
    const size = e.size ?? data.length;
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(size >>> 0, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(e.madeBy ?? 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(size >>> 0, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(e.external ?? 0, 38);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    locals.push(local, body);
    centrals.push(central);
    offset += local.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(opts.count ?? entries.length, 8);
  end.writeUInt16LE(opts.count ?? entries.length, 10);
  end.writeUInt32LE(opts.cdSize ?? cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

describe("entryParts: what an archive may name", () => {
  it("takes plain relative names, files and folders", () => {
    expect(entryParts("a/b/c.txt")).toEqual({ ok: true, parts: ["a", "b", "c.txt"], dir: false });
    expect(entryParts("photos/")).toEqual({ ok: true, parts: ["photos"], dir: true });
    expect(entryParts("a\\b.txt")).toEqual({ ok: true, parts: ["a", "b.txt"], dir: false });
  });

  it("refuses anything that could land outside the folder or that Windows treats specially (zip-slip)", () => {
    for (const bad of ["../evil.txt", "a/../../evil.txt", "..\\evil.txt", "/etc/passwd", "\\x.txt", "C:/Windows/x.dll", "c:x.txt", "a/./b", "a//b", "CON", "a/nul.txt", "a/x.txt:stream", "a /b.txt", "dots./x", "", "/"]) {
      expect(entryParts(bad).ok, bad).toBe(false);
    }
  });
});

describe("zip and unzip in the tool list", () => {
  it("are undoable, worded, routed and file requests", () => {
    expect(toolByName("zip")?.risk).toBe("undoable");
    expect(toolByName("unzip")?.risk).toBe("undoable");
    expect(describeCall({ name: "zip", args: { path: "C:\\a\\School" } })).toBe("Zip C:\\a\\School");
    expect(describeCall({ name: "unzip", args: { path: "C:\\a\\x.zip" } })).toBe("Unzip C:\\a\\x.zip");
    expect(workingText("zip")).toBe("Zipping…");
    expect(workingText("unzip")).toBe("Unzipping…");
    for (const say of ["zip my school folder", "unzip the photos zip", "extract the zip in downloads", "compress my essays folder"]) {
      expect(routeTools(say), say).toEqual(expect.arrayContaining(["zip", "unzip"]));
      expect(isFileRequest(say), say).toBe(true);
    }
  });
});

describe.skipIf(notWindows)("zip then unzip: a folder comes back the same", () => {
  it("zips a folder next to itself, and unzips into a new folder next to the zip", async () => {
    mkdirSync(inDl("School", "math"), { recursive: true });
    writeFileSync(inDl("School", "essay.txt"), "the essay ".repeat(500));
    writeFileSync(inDl("School", "math", "sums.txt"), "1+1=2");
    writeFileSync(inDl("School", "empty.txt"), "");
    const { run } = zips();
    expect(await run("zip", { path: inDl("School") })).toEqual({ ok: true, text: `Zipped ${inDl("School")} into ${inDl("School.zip")} (3 files).` });
    rmSync(inDl("School"), { recursive: true });
    expect(await run("unzip", { path: inDl("School.zip") })).toEqual({ ok: true, text: `Unzipped 3 files into ${inDl("School")}.` });
    expect(readFileSync(inDl("School", "School", "essay.txt"), "utf8")).toBe("the essay ".repeat(500));
    expect(readFileSync(inDl("School", "School", "math", "sums.txt"), "utf8")).toBe("1+1=2");
    expect(readFileSync(inDl("School", "School", "empty.txt"), "utf8")).toBe("");
  });

  it("zips one file as <name>.zip, and never replaces: (2), (3)…", async () => {
    writeFileSync(inDl("essay.docx"), "doc");
    writeFileSync(inDl("essay.zip"), "older");
    const { run } = zips();
    expect(await run("zip", { path: inDl("essay.docx") })).toMatchObject({ ok: true, text: expect.stringContaining(inDl("essay (2).zip")) });
    expect(readFileSync(inDl("essay.zip"), "utf8")).toBe("older");
    expect(await run("unzip", { path: inDl("essay (2).zip") })).toMatchObject({ ok: true, text: expect.stringContaining(inDl("essay (2)")) });
    expect(await run("unzip", { path: inDl("essay (2).zip") })).toMatchObject({ ok: true, text: expect.stringContaining(inDl("essay (2) (2)")) });
    expect(readFileSync(inDl("essay (2)", "essay.docx"), "utf8")).toBe("doc");
  });

  const tar = "C:\\Windows\\System32\\tar.exe";
  it.skipIf(!existsSync(tar))("Windows' own tar reads what zip writes, and unzip reads what tar writes", async () => {
    mkdirSync(inDl("Pics"));
    writeFileSync(inDl("Pics", "a.txt"), "alpha");
    const { run } = zips();
    await run("zip", { path: inDl("Pics") });
    expect(execFileSync(tar, ["-tf", inDl("Pics.zip")], { encoding: "utf8" }).split(/\r?\n/).filter(Boolean).sort()).toEqual(["Pics/", "Pics/a.txt"]);
    execFileSync(tar, ["-a", "-c", "-f", inDl("made by tar.zip"), "-C", dl, "Pics"]);
    expect(await run("unzip", { path: inDl("made by tar.zip") })).toMatchObject({ ok: true });
    expect(readFileSync(inDl("made by tar", "Pics", "a.txt"), "utf8")).toBe("alpha");
  });
});

describe.skipIf(notWindows)("unzip refuses a hostile archive before writing anything", () => {
  const refuses = async (zip: Buffer, reason: RegExp) => {
    writeFileSync(inDl("bad.zip"), zip);
    const { run } = zips();
    const got = await run("unzip", { path: inDl("bad.zip") });
    expect(got.ok).toBe(false);
    expect(!got.ok && got.reason).toMatch(reason);
    expect(existsSync(inDl("bad")), "no folder made").toBe(false);
    expect(readdirSync(base).filter((n) => n.includes("evil"))).toEqual([]);
  };

  it("a name that climbs out (zip-slip), or starts at a drive", async () => {
    await refuses(rawZip([{ name: "ok.txt", data: Buffer.from("x") }, { name: "../../evil.txt", data: Buffer.from("x") }]), /climbs out/);
    await refuses(rawZip([{ name: "C:/evil.txt", data: Buffer.from("x") }]), /starts outside/);
  });

  it("a link (a Unix symlink entry, or a Windows reparse point)", async () => {
    await refuses(rawZip([{ name: "link", data: Buffer.from("/etc/passwd"), madeBy: (3 << 8) | 20, external: (0o120777 << 16) >>> 0 }]), /link/);
    await refuses(rawZip([{ name: "junction", madeBy: 20, external: 0x400 }]), /link/);
  });

  it("password-protected, unknown compression, two entries of the same name", async () => {
    await refuses(rawZip([{ name: "a.txt", data: Buffer.from("x"), flags: 0x801 }]), /password/);
    await refuses(rawZip([{ name: "a.txt", data: Buffer.from("x"), method: 12 }]), /compression/);
    await refuses(rawZip([{ name: "a.txt", data: Buffer.from("x") }, { name: "A.TXT", data: Buffer.from("y") }]), /same name/);
  });

  it("too many entries, too big when unpacked, Zip64, not a zip at all", async () => {
    await refuses(rawZip([{ name: "a.txt" }], { count: MAX_ZIP_ENTRIES + 1 }), /more than 5000 entries/);
    await refuses(rawZip([{ name: "a.txt", data: Buffer.from("x"), size: MAX_ZIP_BYTES }, { name: "b.txt", data: Buffer.from("y"), size: 10 }]), /more than 1 GB/);
    await refuses(rawZip([{ name: "a.txt", data: Buffer.from("x"), size: 0xffffffff }]), /Zip64/);
    await refuses(Buffer.from("this is not a zip file at all"), /damaged or not a zip/);
  });

  it("a zip bomb that lies about its size stops at the size it declared", async () => {
    writeFileSync(inDl("bomb.zip"), rawZip([{ name: "big.txt", data: Buffer.alloc(1_000_000, 0x41), size: 10 }]));
    const { run } = zips();
    const got = await run("unzip", { path: inDl("bomb.zip") });
    expect(got).toEqual({ ok: false, reason: "That zip is damaged: what was unpacked before the problem is in the new folder." });
    const written = path.join(inDl("bomb"), "big.txt");
    expect(existsSync(written) ? readFileSync(written).length : 0).toBeLessThanOrEqual(10 + 65536);
  });

  it("a wrong CRC is damage", async () => {
    writeFileSync(inDl("crc.zip"), rawZip([{ name: "a.txt", data: Buffer.from("hello"), crc: 1234 }]));
    const { run } = zips();
    expect(await run("unzip", { path: inDl("crc.zip") })).toMatchObject({ ok: false, reason: expect.stringMatching(/damaged/) });
  });
});

describe("zip and unzip stay inside the user's folders and follow no link", () => {
  it.skipIf(notWindows)("refuses to zip a folder holding a junction, and leaves no half-made zip", async () => {
    mkdirSync(inDl("Box"));
    writeFileSync(inDl("Box", "a.txt"), "a");
    mkdirSync(path.join(base, "elsewhere"));
    symlinkSync(path.join(base, "elsewhere"), inDl("Box", "out"), "junction");
    const { run } = zips();
    expect(await run("zip", { path: inDl("Box") })).toEqual({ ok: false, reason: "That holds a link or junction: links are not zipped, so nothing was." });
    expect(existsSync(inDl("Box.zip"))).toBe(false);
  });

  it.skipIf(notWindows)("refuses paths outside the user's folders, a folder to unzip, and a file that is not a .zip", async () => {
    mkdirSync(path.join(base, "elsewhere"));
    writeFileSync(path.join(base, "elsewhere", "x.zip"), rawZip([{ name: "a.txt", data: Buffer.from("x") }]));
    writeFileSync(inDl("notes.txt"), "x");
    const { run } = zips();
    expect((await run("unzip", { path: path.join(base, "elsewhere", "x.zip") })).ok).toBe(false);
    expect((await run("zip", { path: path.join(base, "elsewhere") })).ok).toBe(false);
    expect(await run("unzip", { path: dl })).toMatchObject({ ok: false });
    expect(await run("unzip", { path: inDl("notes.txt") })).toEqual({ ok: false, reason: "unzip opens .zip files only." });
  });

  it("never logs a path", async () => {
    writeFileSync(inDl("private.txt"), "x");
    const { run, logged } = zips();
    await run("zip", { path: inDl("private.txt") });
    await run("unzip", { path: inDl("private.zip") });
    expect(JSON.stringify(logged)).not.toMatch(/private|agent-zip|Downloads/);
  });
});

describe.skipIf(notWindows)("unzip keeps the Mark of the Web (security review of 436763c)", () => {
  const MARK = "[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://example.com/x.zip\r\n";

  it("a downloaded zip's mark goes on every file it unpacks, as File Explorer does, so Windows still warns", async () => {
    writeFileSync(inDl("dl.zip"), rawZip([{ name: "setup.exe", data: Buffer.from("MZ") }, { name: "docs/readme.txt", data: Buffer.from("hi") }]));
    writeFileSync(`${inDl("dl.zip")}:Zone.Identifier`, MARK);
    const { run } = zips();
    expect(await run("unzip", { path: inDl("dl.zip") })).toMatchObject({ ok: true });
    expect(readFileSync(`${inDl("dl", "setup.exe")}:Zone.Identifier`, "utf8")).toBe(MARK);
    expect(readFileSync(`${inDl("dl", "docs", "readme.txt")}:Zone.Identifier`, "utf8")).toBe(MARK);
  });

  it("a file left behind by a failed unpack has the mark too: it is marked before any data goes in", async () => {
    for (const [name, entry] of [
      ["bomb", { name: "big.txt", data: Buffer.alloc(1_000_000, 0x41), size: 10 }],
      ["badcrc", { name: "big.txt", data: Buffer.from("hello"), crc: 1234 }],
    ] as const) {
      writeFileSync(inDl(`${name}.zip`), rawZip([entry]));
      writeFileSync(`${inDl(`${name}.zip`)}:Zone.Identifier`, MARK);
      const { run } = zips();
      expect((await run("unzip", { path: inDl(`${name}.zip`) })).ok, name).toBe(false);
      expect(readFileSync(`${inDl(name, "big.txt")}:Zone.Identifier`, "utf8"), name).toBe(MARK);
    }
  });

  it("a zip with no mark unpacks files with none", async () => {
    writeFileSync(inDl("local.zip"), rawZip([{ name: "a.txt", data: Buffer.from("x") }]));
    const { run } = zips();
    expect(await run("unzip", { path: inDl("local.zip") })).toMatchObject({ ok: true });
    expect(existsSync(`${inDl("local", "a.txt")}:Zone.Identifier`)).toBe(false);
  });
});

describe("the archive's own structure (mutation follow-ups)", () => {
  /** Puts `comment` (and anything after it) at the end of a built zip, with the end record's comment length set. */
  const withComment = (zip: Buffer, comment: Buffer, declared = comment.length) => {
    const out = Buffer.concat([zip, comment]);
    out.writeUInt16LE(declared, zip.length - 2);
    return out;
  };

  it.skipIf(notWindows)("a fake end record inside the comment is not taken for the real one", async () => {
    const fake = Buffer.alloc(22);
    fake.writeUInt32LE(0x06054b50, 0); // count 0, directory at 0: an empty archive, if believed
    writeFileSync(inDl("comment.zip"), withComment(rawZip([{ name: "a.txt", data: Buffer.from("real") }]), fake));
    const { run } = zips();
    expect(await run("unzip", { path: inDl("comment.zip") })).toEqual({ ok: true, text: `Unzipped 1 files into ${inDl("comment")}.` });
    expect(readFileSync(inDl("comment", "a.txt"), "utf8")).toBe("real");
  });

  it.skipIf(notWindows)("bytes hidden after the end record make it no zip", async () => {
    writeFileSync(inDl("tail.zip"), withComment(rawZip([{ name: "a.txt", data: Buffer.from("x") }]), Buffer.from("hidden"), 0));
    const { run } = zips();
    expect(await run("unzip", { path: inDl("tail.zip") })).toMatchObject({ ok: false, reason: expect.stringMatching(/damaged or not a zip/) });
  });

  it.skipIf(notWindows)("an entry whose data runs into the central directory is damage (overlapping entries)", async () => {
    // A stored entry A, then B; the directory lists B first, so A's data can be stretched over B's header without
    // touching A's own header, with a CRC that matches the stretched bytes.
    const zip = rawZip([{ name: "a.txt", data: Buffer.from("AAAA"), method: 0 }, { name: "b.txt", data: Buffer.from("BBBB"), method: 0 }]);
    const cdOffset = zip.readUInt32LE(zip.length - 6);
    const aHeader = zip.subarray(cdOffset, cdOffset + 46 + 5);
    const bHeader = zip.subarray(cdOffset + aHeader.length, cdOffset + aHeader.length + 46 + 5);
    const body = zip.subarray(0, cdOffset);
    const cd = Buffer.concat([bHeader, aHeader]);
    const end = Buffer.from(zip.subarray(zip.length - 22));
    const evil = Buffer.concat([body, cd, end]);
    const aStart = 30 + 5;
    const stretched = cdOffset + bHeader.length - aStart;
    const aAt = cdOffset + bHeader.length;
    evil.writeUInt32LE(crc32(evil.subarray(aStart, aStart + stretched)) >>> 0, aAt + 16);
    evil.writeUInt32LE(stretched, aAt + 20);
    evil.writeUInt32LE(stretched, aAt + 24);
    writeFileSync(inDl("overlap.zip"), evil);
    const { run } = zips();
    expect(await run("unzip", { path: inDl("overlap.zip") })).toEqual({ ok: false, reason: "That zip is damaged: what was unpacked before the problem is in the new folder." });
  });

  it.skipIf(notWindows)("a link where the new zip's name would go is refused, not stepped past", async () => {
    mkdirSync(inDl("Box"));
    writeFileSync(inDl("Box", "a.txt"), "a");
    mkdirSync(path.join(base, "elsewhere"));
    symlinkSync(path.join(base, "elsewhere"), inDl("Box.zip"), "junction");
    const { run } = zips();
    expect(await run("zip", { path: inDl("Box") })).toEqual({ ok: false, reason: "The path goes through a link or junction: links are not followed." });
    expect(existsSync(inDl("Box (2).zip"))).toBe(false);
  });

  it("unzipInto makes its folder new: an existing one is refused, its files untouched", async () => {
    writeFileSync(inDl("a.zip"), rawZip([{ name: "a.txt", data: Buffer.from("new") }]));
    mkdirSync(inDl("there"));
    writeFileSync(inDl("there", "a.txt"), "keep");
    await expect(unzipInto(inDl("a.zip"), inDl("there"))).rejects.toThrow();
    expect(readFileSync(inDl("there", "a.txt"), "utf8")).toBe("keep");
  });

  it("writeZip never replaces an archive, and removes its own half-made one when a file can't be read", async () => {
    writeFileSync(inDl("keep.zip"), "older");
    writeFileSync(inDl("a.txt"), "a");
    const list = [{ path: inDl("a.txt"), name: "a.txt", dir: false, modified: new Date() }];
    await expect(writeZip(list, inDl("keep.zip"))).rejects.toThrow();
    expect(readFileSync(inDl("keep.zip"), "utf8")).toBe("older");
    const broken = [...list, { path: inDl("gone.txt"), name: "gone.txt", dir: false, modified: new Date() }];
    await expect(writeZip(broken, inDl("half.zip"))).rejects.toThrow();
    expect(existsSync(inDl("half.zip"))).toBe(false);
  });
});
