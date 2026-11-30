// The text inside Word, Excel, PowerPoint and OpenDocument files, for the PC agent's read_file. These are zip files of
// XML: a small zip reader (central directory only, every offset and size checked against the file) and Node's own
// inflate, capped per entry so a zip bomb fails instead of filling memory. No new dependency. Pure: no file access.
import { inflateRawSync } from "node:zlib";
import { tidyText } from "./readTools";

/** The most one zip entry may inflate to. A 2 MB document's XML is far below this; a zip bomb is far above it. */
export const MAX_ENTRY_BYTES = 8 * 1024 * 1024;
/**
 * The most all entries of one file may inflate to together. Without it, thousands of directory entries pointing at
 * the same compressed bytes would each be inflated in turn (a CPU bomb, not a memory one).
 */
export const MAX_TOTAL_BYTES = 32 * 1024 * 1024;
/** The most sheets or slides read from one file. */
export const MAX_PARTS = 200;
/** More entries than this is not an Office file. */
const MAX_ENTRIES = 10_000;
const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const EOCD_BYTES = 22;
const CENTRAL_BYTES = 46;
const LOCAL_BYTES = 30;
const MAX_ZIP_COMMENT = 0xffff;
const STORED = 0;
const DEFLATED = 8;
const ENCRYPTED_FLAG = 1;

interface ZipEntry {
  method: number;
  flags: number;
  size: number;
  local: number;
}

export interface Zip {
  names(): string[];
  /**
   * The entry's bytes; null when it is missing, encrypted, compressed some other way, damaged, too big, or when this
   * zip's total inflate budget (MAX_TOTAL_BYTES) is spent.
   */
  read(name: string): Buffer | null;
}

/** Null when `buf` is not a whole zip file (its end record and central directory must be there and in bounds). */
export function readZip(buf: Buffer): Zip | null {
  let end = -1;
  for (let i = buf.length - EOCD_BYTES; i >= Math.max(0, buf.length - EOCD_BYTES - MAX_ZIP_COMMENT); i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const count = buf.readUInt16LE(end + 10);
  const dirSize = buf.readUInt32LE(end + 12);
  const dirStart = buf.readUInt32LE(end + 16);
  if (count > MAX_ENTRIES || dirStart + dirSize > end) return null;
  const entries = new Map<string, ZipEntry>();
  let p = dirStart;
  for (let k = 0; k < count; k++) {
    if (p + CENTRAL_BYTES > end || buf.readUInt32LE(p) !== CENTRAL_SIG) return null;
    const nameEnd = p + CENTRAL_BYTES + buf.readUInt16LE(p + 28);
    const next = nameEnd + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
    if (next > end) return null;
    const name = buf.toString("utf8", p + CENTRAL_BYTES, nameEnd);
    if (!entries.has(name)) entries.set(name, { flags: buf.readUInt16LE(p + 8), method: buf.readUInt16LE(p + 10), size: buf.readUInt32LE(p + 20), local: buf.readUInt32LE(p + 42) });
    p = next;
  }
  let budget = MAX_TOTAL_BYTES;
  const read = (name: string): Buffer | null => {
    const limit = Math.min(MAX_ENTRY_BYTES, budget);
    if (limit <= 0) return null;
    const out = readEntry(buf, entries.get(name), limit);
    // A failed inflate may have done up to `limit` bytes of work: it counts as spent.
    budget -= out ? out.length : limit;
    return out;
  };
  return { names: () => [...entries.keys()], read };
}

function readEntry(buf: Buffer, e: ZipEntry | undefined, limit: number): Buffer | null {
  if (!e || (e.flags & ENCRYPTED_FLAG) !== 0) return null;
  if (e.local + LOCAL_BYTES > buf.length || buf.readUInt32LE(e.local) !== LOCAL_SIG) return null;
  const start = e.local + LOCAL_BYTES + buf.readUInt16LE(e.local + 26) + buf.readUInt16LE(e.local + 28);
  if (start + e.size > buf.length) return null;
  const data = buf.subarray(start, start + e.size);
  if (e.method === STORED) return data.length <= limit ? Buffer.from(data) : null;
  if (e.method !== DEFLATED) return null;
  try {
    return inflateRawSync(data, { maxOutputLength: limit });
  } catch {
    // Damaged, or it would inflate past the cap.
    return null;
  }
}

// ---------- XML, read as a stream of tags and text ----------

type Token = { text: string } | { name: string; close: boolean; self: boolean; attrs: string };
// A tag, a declaration/comment/processing instruction (skipped), or text. Linear on hostile input: nothing crosses a
// "<" (a stray one fails at the next "<" and is skipped), and the attributes must start with a space or "/", so the
// name and the attributes can never take turns over the same characters while backtracking.
const TOKEN = /<(\/?)([A-Za-z_][\w:.-]*)((?:[\s/][^<>]*)?)>|<[!?][^<>]*>|([^<]+)/g;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const MAX_CODE_POINT = 0x10ffff;

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|amp|lt|gt|quot|apos);/g, (whole, e: string) => {
    if (e[0] !== "#") return ENTITIES[e]!;
    const code = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return code > 0 && code <= MAX_CODE_POINT ? String.fromCodePoint(code) : whole;
  });
}

function* tokens(xml: string): Generator<Token> {
  for (const m of xml.matchAll(TOKEN)) {
    if (m[4] !== undefined) yield { text: decodeEntities(m[4]) };
    else if (m[2] !== undefined) yield { name: m[2], close: m[1] === "/", self: (m[3] ?? "").endsWith("/"), attrs: m[3] ?? "" };
  }
}

/** Collects text up to a number of characters, then says it is full. */
class Sink {
  private readonly parts: string[] = [];
  private length = 0;
  constructor(private readonly max: number) {}
  add(s: string): void {
    if (this.full()) return;
    const room = this.max - this.length;
    const piece = s.length <= room ? s : s.slice(0, room);
    this.parts.push(piece);
    this.length += piece.length;
  }
  full(): boolean {
    return this.length >= this.max;
  }
  text(): string {
    return this.parts.join("");
  }
}

const opens = (t: Token, name: string): boolean => "name" in t && t.name === name && !t.close && !t.self;
const closes = (t: Token, name: string): boolean => "name" in t && t.name === name && t.close;
const empty = (t: Token, name: string): boolean => "name" in t && t.name === name && t.self;

/** Word (document.xml) and PowerPoint (a slide): `ns` is "w" or "a". Tab stops inside w:tabs are settings, not text. */
function runsText(xml: string, ns: "w" | "a", out: Sink): void {
  let inText = false;
  let inTabStops = false;
  for (const t of tokens(xml)) {
    if (out.full()) return;
    if ("text" in t) {
      if (inText) out.add(t.text);
      continue;
    }
    if (t.name === `${ns}:t`) inText = opens(t, `${ns}:t`);
    else if (t.name === "w:tabs") inTabStops = opens(t, "w:tabs");
    else if (empty(t, `${ns}:tab`) && !inTabStops) out.add("\t");
    else if ((t.name === `${ns}:br` || t.name === "w:cr") && !t.close) out.add("\n");
    else if (closes(t, `${ns}:p`)) out.add("\n");
  }
}

function sharedStrings(xml: string): string[] {
  const out: string[] = [];
  let current: string[] | null = null;
  let inText = false;
  let inPhonetic = false;
  for (const t of tokens(xml)) {
    if ("text" in t) {
      if (current && inText && !inPhonetic) current.push(t.text);
    } else if (opens(t, "si")) current = [];
    else if (empty(t, "si")) out.push("");
    else if (closes(t, "si")) {
      out.push((current ?? []).join(""));
      current = null;
    } else if (t.name === "rPh") inPhonetic = opens(t, "rPh");
    else if (t.name === "t") inText = opens(t, "t");
  }
  return out;
}

function sheetText(xml: string, shared: readonly string[], out: Sink): void {
  let cells: string[] = [];
  let type = "";
  let value = "";
  let inline = "";
  let inValue = false;
  let inInline = false;
  for (const t of tokens(xml)) {
    if (out.full()) return;
    if ("text" in t) {
      if (inValue) value += t.text;
      else if (inInline) inline += t.text;
      continue;
    }
    if (t.name === "row" && !t.close) cells = [];
    else if (closes(t, "row")) {
      while (cells.length > 0 && cells[cells.length - 1] === "") cells.pop();
      if (cells.length > 0) out.add(`${cells.join("\t")}\n`);
    } else if (t.name === "c" && !t.close) {
      if (t.self) cells.push("");
      else {
        type = /\bt="([^"]*)"/.exec(t.attrs)?.[1] ?? "";
        value = "";
        inline = "";
      }
    } else if (closes(t, "c")) {
      cells.push(type === "s" ? (shared[Number.parseInt(value, 10)] ?? "") : type === "inlineStr" ? inline : type === "b" ? (value === "1" ? "TRUE" : "FALSE") : value);
    } else if (t.name === "v") inValue = opens(t, "v");
    else if (t.name === "t") inInline = opens(t, "t");
  }
}

function openDocumentText(xml: string, out: Sink): void {
  let depth = 0;
  for (const t of tokens(xml)) {
    if (out.full()) return;
    if ("text" in t) {
      if (depth > 0) out.add(t.text);
      continue;
    }
    if (t.name === "text:p" || t.name === "text:h") {
      if (opens(t, t.name)) depth++;
      else if (t.close) {
        depth = Math.max(0, depth - 1);
        if (depth === 0) out.add("\n");
      }
    } else if (empty(t, "text:tab")) out.add("\t");
    else if (empty(t, "text:s")) out.add(" ");
    else if (empty(t, "text:line-break")) out.add("\n");
  }
}

/** Entries named `<prefix><n>.xml`, in number order, at most MAX_PARTS of them. */
function numbered(zip: Zip, prefix: string): { n: number; name: string }[] {
  const pattern = new RegExp(`^${prefix.replace(/\//g, "\\/")}(\\d{1,5})\\.xml$`);
  return zip
    .names()
    .flatMap((name) => {
      const m = pattern.exec(name);
      return m ? [{ n: Number(m[1]), name }] : [];
    })
    .sort((a, b) => a.n - b.n)
    .slice(0, MAX_PARTS);
}

/**
 * The text of an Office or OpenDocument file, at most `maxChars` characters, tidied. Null when the file is not a zip
 * of that kind, or its main part is damaged or too big.
 */
export function officeText(kind: "docx" | "xlsx" | "pptx" | "odf", file: Buffer, maxChars: number): string | null {
  const zip = readZip(file);
  if (!zip) return null;
  const out = new Sink(maxChars);
  const xml = (name: string): string | null => zip.read(name)?.toString("utf8") ?? null;
  switch (kind) {
    case "docx": {
      const doc = xml("word/document.xml");
      if (doc === null) return null;
      runsText(doc, "w", out);
      break;
    }
    case "pptx": {
      const slides = numbered(zip, "ppt/slides/slide");
      if (slides.length === 0) return null;
      for (const s of slides) {
        if (out.full()) break;
        const slide = xml(s.name);
        if (slide === null) continue;
        out.add(`Slide ${s.n}:\n`);
        runsText(slide, "a", out);
        out.add("\n");
      }
      break;
    }
    case "xlsx": {
      const sheets = numbered(zip, "xl/worksheets/sheet");
      if (sheets.length === 0) return null;
      const strings = xml("xl/sharedStrings.xml");
      const shared = strings === null ? [] : sharedStrings(strings);
      for (const s of sheets) {
        if (out.full()) break;
        const sheet = xml(s.name);
        if (sheet === null) continue;
        out.add(`Sheet ${s.n}:\n`);
        sheetText(sheet, shared, out);
        out.add("\n");
      }
      break;
    }
    case "odf": {
      const content = xml("content.xml");
      if (content === null) return null;
      openDocumentText(content, out);
      break;
    }
  }
  return tidyText(out.text());
}
