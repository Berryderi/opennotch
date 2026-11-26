import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { MAX_ENTRY_BYTES, MAX_PARTS, MAX_TOTAL_BYTES, officeText, readZip } from "../src/core/agent/docText";

/** A minimal zip (no CRCs: the reader does not check them). `stored` keeps an entry uncompressed. */
function zip(files: Record<string, string | Buffer>, stored: string[] = []): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = typeof content === "string" ? Buffer.from(content, "utf8") : content;
    const method = stored.includes(name) ? 0 : 8;
    const data = method === 0 ? raw : deflateRawSync(raw);
    const nameBuf = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

describe("readZip", () => {
  it("lists entries and reads stored and deflated ones", () => {
    const z = readZip(zip({ "a.txt": "hello", "b/c.xml": "<x/>" }, ["a.txt"]))!;
    expect(z.names()).toEqual(["a.txt", "b/c.xml"]);
    expect(z.read("a.txt")?.toString()).toBe("hello");
    expect(z.read("b/c.xml")?.toString()).toBe("<x/>");
    expect(z.read("missing")).toBeNull();
  });

  it("is null for something that is not a zip, or a cut-off one", () => {
    expect(readZip(Buffer.from("not a zip at all"))).toBeNull();
    const whole = zip({ "a.txt": "hello" });
    expect(readZip(whole.subarray(0, whole.length - 30))).toBeNull();
  });

  it("refuses an entry that inflates past the cap (a zip bomb) instead of filling memory", () => {
    const z = readZip(zip({ "big.xml": Buffer.alloc(MAX_ENTRY_BYTES + 1, 0x41) }))!;
    expect(z.read("big.xml")).toBeNull();
  });

  it("stops inflating once one file's total budget is spent, however many entries point at the same data", () => {
    const chunk = Buffer.alloc(MAX_ENTRY_BYTES, 0x41);
    const files: Record<string, Buffer> = {};
    for (let i = 1; i <= Math.ceil(MAX_TOTAL_BYTES / MAX_ENTRY_BYTES) + 2; i++) files[`e${i}.xml`] = chunk;
    const z = readZip(zip(files))!;
    const read = z.names().map((n) => z.read(n));
    expect(read.filter((b) => b !== null).length).toBeLessThanOrEqual(MAX_TOTAL_BYTES / MAX_ENTRY_BYTES);
    expect(read.at(-1)).toBeNull();
  });

  it("refuses entries whose sizes or offsets point outside the file", () => {
    const bad = zip({ "a.txt": "hello" }, ["a.txt"]);
    // Central directory entry's local-header offset, pushed past the end.
    const cdStart = bad.readUInt32LE(bad.length - 22 + 16);
    bad.writeUInt32LE(bad.length + 100, cdStart + 42);
    expect(readZip(bad)?.read("a.txt") ?? null).toBeNull();
  });
});

describe("officeText", () => {
  it("Word: paragraphs on their own lines, tabs and breaks kept, entities decoded, tab stops ignored", () => {
    const doc = `<?xml version="1.0"?><w:document ${W}><w:body>
      <w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t>Essay</w:t></w:r><w:r><w:t xml:space="preserve"> title</w:t></w:r></w:p>
      <w:p><w:r><w:t>A &amp; B &lt;c&gt; &#233;&#x00e9;</w:t><w:tab/><w:t>tabbed</w:t><w:br/><w:t>next</w:t></w:r></w:p>
    </w:body></w:document>`;
    expect(officeText("docx", zip({ "word/document.xml": doc }), 1000)).toBe("Essay title\nA & B <c> éé\ttabbed\nnext");
  });

  it("PowerPoint: slides in number order, each headed", () => {
    const slide = (t: string) => `<p:sld xmlns:a="a" xmlns:p="p"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
    const file = zip({ "ppt/slides/slide10.xml": slide("Ten"), "ppt/slides/slide2.xml": slide("Two"), "ppt/slides/slide1.xml": slide("One") });
    expect(officeText("pptx", file, 1000)).toBe("Slide 1:\nOne\n\nSlide 2:\nTwo\n\nSlide 10:\nTen");
  });

  it("Excel: each sheet's rows, cells split by tabs, shared and inline strings and numbers", () => {
    const shared = `<sst><si><t>Name</t></si><si><r><t>Total</t></r><r><t xml:space="preserve"> cost</t></r><rPh><t>ignored</t></rPh></si></sst>`;
    const sheet = `<worksheet><sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
      <row r="2"><c r="A2" t="inlineStr"><is><t>Rent</t></is></c><c r="B2"><v>1200.5</v></c><c r="C2"/></row>
    </sheetData></worksheet>`;
    const file = zip({ "xl/sharedStrings.xml": shared, "xl/worksheets/sheet1.xml": sheet });
    expect(officeText("xlsx", file, 1000)).toBe("Sheet 1:\nName\tTotal cost\nRent\t1200.5");
  });

  it("OpenDocument: paragraphs and headings from content.xml", () => {
    const content = `<office:document-content xmlns:office="o" xmlns:text="t"><office:body><office:text>
      <text:h>Title</text:h><text:p>One<text:tab/>two<text:s/>three<text:line-break/>four</text:p></office:text></office:body></office:document-content>`;
    expect(officeText("odf", zip({ "content.xml": content }), 1000)).toBe("Title\nOne\ttwo three\nfour");
  });

  it("stops once it has the characters it needs", () => {
    const many = Array.from({ length: 5000 }, (_, i) => `<w:p><w:r><w:t>paragraph ${i}</w:t></w:r></w:p>`).join("");
    const out = officeText("docx", zip({ "word/document.xml": `<w:document ${W}><w:body>${many}</w:body></w:document>` }), 100)!;
    expect(out.length).toBeLessThanOrEqual(100);
  });

  it("reads hostile XML in linear time: stray '<' with no '>', and long names with no end", () => {
    const hostile = [`<w:document ${W}><w:p><w:r><w:t>` + "<a".repeat(200_000), "<a" + "b".repeat(2_000_000), "<!" + "x<".repeat(500_000)];
    for (const xml of hostile) {
      const started = Date.now();
      officeText("docx", zip({ "word/document.xml": xml }), 1000);
      expect(Date.now() - started).toBeLessThan(1500);
    }
  });

  it("does not inflate a sheet or slide once it has enough text, and reads at most MAX_PARTS of them", () => {
    const slide = `<p:sld><a:p><a:r><a:t>${"x".repeat(50)}</a:t></a:r></a:p></p:sld>`;
    const files: Record<string, string> = {};
    for (let i = 1; i <= MAX_PARTS + 50; i++) files[`ppt/slides/slide${i}.xml`] = slide;
    const out = officeText("pptx", zip(files), 1_000_000)!;
    expect(out).toContain(`Slide ${MAX_PARTS}:`);
    expect(out).not.toContain(`Slide ${MAX_PARTS + 1}:`);
  });

  it("is null when the file is not what its name says", () => {
    expect(officeText("docx", Buffer.from("plain text"), 1000)).toBeNull();
    expect(officeText("docx", zip({ "other.xml": "<x/>" }), 1000)).toBeNull();
  });
});
