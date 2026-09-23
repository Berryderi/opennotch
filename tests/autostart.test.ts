import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { autostartEntry, autostartFile, isAutostartEnabled, setAutostart } from "../src/core/autostart";

it("writes and removes the XDG autostart entry", () => {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), "jl-auto-")), "autostart", "jev-launcher.desktop");
  const content = autostartEntry("/home/u/jev-launcher/node_modules/electron/dist/electron", "/home/u/jev-launcher");
  expect(content).toContain('Exec="/home/u/jev-launcher/node_modules/electron/dist/electron" "/home/u/jev-launcher"');
  expect(content.startsWith("[Desktop Entry]\nType=Application\n")).toBe(true);
  setAutostart(true, file, content);
  expect(isAutostartEnabled(file)).toBe(true);
  setAutostart(false, file, content);
  expect(isAutostartEnabled(file)).toBe(false);
  setAutostart(false, file, content); // already off: no error
});

it("puts the autostart entry under XDG_CONFIG_HOME", () => {
  expect(autostartFile({}, "/home/u")).toBe("/home/u/.config/autostart/jev-launcher.desktop");
  expect(autostartFile({ XDG_CONFIG_HOME: "/cfg" }, "/home/u")).toBe("/cfg/autostart/jev-launcher.desktop");
});

it("escapes characters that are special inside a quoted Exec argument", () => {
  expect(autostartEntry('/a/b"c', "/a/$d")).toContain('Exec="/a/b\\\\"c" "/a/\\\\$d"');
});
