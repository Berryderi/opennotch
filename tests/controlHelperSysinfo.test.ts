import { describe, expect, it } from "vitest";
import { controlRequestLine, parseSysInfo, SYS_TOPICS } from "../src/core/control/helper";

describe("sysinfo request line", () => {
  it("asks for one of the four helper topics", () => {
    for (const topic of SYS_TOPICS) expect(controlRequestLine(7, { cmd: "sysinfo", topic })).toBe(`7 sysinfo ${topic}`);
  });

  it("refuses any other topic before anything is sent", () => {
    expect(() => controlRequestLine(7, { cmd: "sysinfo", topic: "memory" as never })).toThrow(RangeError);
    expect(() => controlRequestLine(7, { cmd: "sysinfo", topic: "disk x" as never })).toThrow(RangeError);
  });
});

describe("parseSysInfo", () => {
  it("reads drives: letter, total and free bytes, fixed or removable", () => {
    const body = { drives: [{ name: "C:\\", kind: "fixed", total: 500_000_000_000, free: 120_000_000_000 }, { name: "E:\\", kind: "removable", total: 64e9, free: 0 }] };
    expect(parseSysInfo("disk", body)).toEqual({ topic: "disk", drives: body.drives });
  });

  it("refuses a drive that is not a letter, more free than total, or a negative size", () => {
    expect(parseSysInfo("disk", { drives: [{ name: "\\\\server\\share", kind: "fixed", total: 1, free: 0 }] })).toBeNull();
    expect(parseSysInfo("disk", { drives: [{ name: "C:\\", kind: "fixed", total: 1, free: 2 }] })).toBeNull();
    expect(parseSysInfo("disk", { drives: [{ name: "C:\\", kind: "fixed", total: -1, free: 0 }] })).toBeNull();
    expect(parseSysInfo("disk", { drives: [{ name: "C:\\", kind: "network", total: 1, free: 0 }] })).toBeNull();
    expect(parseSysInfo("disk", { drives: "C:" })).toBeNull();
  });

  it("reads the battery, with unknowns as null", () => {
    const desktop = { battery: { present: false, percent: null, charging: false, plugged: true, minutes: null } };
    expect(parseSysInfo("battery", desktop)).toEqual({ topic: "battery", ...desktop });
    const laptop = { battery: { present: true, percent: 84, charging: false, plugged: false, minutes: 190 } };
    expect(parseSysInfo("battery", laptop)).toEqual({ topic: "battery", ...laptop });
    expect(parseSysInfo("battery", { battery: { ...laptop.battery, percent: 101 } })).toBeNull();
    expect(parseSysInfo("battery", { battery: { ...laptop.battery, minutes: -5 } })).toBeNull();
  });

  it("reads network adapters: name, kind, up, virtual; nothing else", () => {
    const body = { adapters: [{ name: "Wi-Fi", kind: "wifi", up: true, virtual: false }, { name: "vEthernet (WSL)", kind: "ethernet", up: true, virtual: true }] };
    expect(parseSysInfo("network", body)).toEqual({ topic: "network", adapters: body.adapters });
    expect(parseSysInfo("network", { adapters: [{ name: "x".repeat(81), kind: "wifi", up: true, virtual: false }] })).toBeNull();
    expect(parseSysInfo("network", { adapters: [{ name: "Wi-Fi", kind: "modem", up: true, virtual: false }] })).toBeNull();
  });

  it("reads the volume, or null when there is no output device", () => {
    expect(parseSysInfo("volume", { volume: { level: 40, muted: true } })).toEqual({ topic: "volume", volume: { level: 40, muted: true } });
    expect(parseSysInfo("volume", { volume: null })).toEqual({ topic: "volume", volume: null });
    expect(parseSysInfo("volume", { volume: { level: 140, muted: false } })).toBeNull();
    expect(parseSysInfo("volume", {})).toBeNull();
  });
});
