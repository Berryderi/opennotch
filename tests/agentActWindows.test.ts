import { describe, expect, it } from "vitest";
import { commandOpenRefusal, inputRefusal } from "../src/core/agent/actWindows";
import type { WindowInfo } from "../src/core/control/helper";

const win = (process: string, title: string): WindowInfo => ({ hwnd: 1, pid: 1, process, title, rect: { x: 0, y: 0, w: 800, h: 600 }, minimized: false, maximized: false, elevated: false, foreground: true });

describe("inputRefusal: terminals take text and keys, never a paste or a click; system tools take nothing", () => {
  // Follow-up 2, item 4 (Andrei, 2026-11-25): typing into a terminal is allowed; Enter there waits for a confirm that
  // shows the line (the driver's job). A paste (ctrl+v, or a right-click in a classic console) may carry a line break.
  const terminals: [string, string][] = [
    ["powershell", "Windows PowerShell"],
    ["pwsh", "PowerShell 7"],
    ["cmd", "Command Prompt"],
    ["WindowsTerminal", "Windows PowerShell"],
    ["conhost", "cmd.exe"],
    ["OpenConsole", "Ubuntu"],
    ["wsl", "casey@pc: ~"],
    ["bash", "MINGW64:/d/dev"],
    ["mintty", "MINGW64:/d/dev"],
    ["powershell_ise", "Windows PowerShell ISE"],
    ["POWERSHELL.EXE", "x"],
  ];
  for (const [process, title] of terminals) {
    it(`${process} "${title}": text and keys yes, paste and clicks no`, () => {
      expect(inputRefusal(win(process, title), "type")).toBeNull();
      expect(inputRefusal(win(process, title), "enter")).toBeNull();
      expect(inputRefusal(win(process, title), "tab")).toBeNull();
      expect(inputRefusal(win(process, title), "ctrl+v")).toContain("paste");
      expect(inputRefusal(win(process, title), "click")).toContain("paste");
    });
  }
  const systemTools: [string, string][] = [
    ["regedit", "Registry Editor"],
    ["mmc", "Task Scheduler"],
    ["Taskmgr", "Create new task"],
    ["SearchHost", "Search"],
    ["SearchApp", "Search"],
    ["StartMenuExperienceHost", "Start"],
    ["ShellExperienceHost", "Start"],
    ["SearchUI", "Cortana"],
    ["Cortana", "Cortana"],
    ["PowerToys.PowerLauncher", "PowerToys.PowerLauncher"],
    ["explorer", "Run"],
  ];
  for (const [process, title] of systemTools) {
    it(`refuses ${process} "${title}" for text and for every key`, () => {
      expect(inputRefusal(win(process, title), "type")).toContain("use run_command");
      expect(inputRefusal(win(process, title), "enter")).toContain("use run_command");
      expect(inputRefusal(win(process, title), "ctrl+v")).toContain("use run_command");
      expect(inputRefusal(win(process, title), "click")).toContain("use run_command");
    });
  }

  it("refuses File Explorer's address-bar, Run and Enter keys, but lets a file name be typed there", () => {
    // Enter runs whatever the address bar (or a Run box in another language) holds; open opens files instead.
    for (const keys of ["ctrl+l", "alt+d", "f4", "win+r", "enter"]) expect(inputRefusal(win("explorer", "Downloads"), keys), keys).toContain("address bar");
    expect(inputRefusal(win("explorer", "Downloads"), "type")).toBeNull();
    expect(inputRefusal(win("explorer", "Downloads"), "click")).toBeNull();
    expect(inputRefusal(win("explorer", "Ausführen"), "enter")).not.toBeNull();
    expect(inputRefusal(win("explorer", "Downloads"), "f2")).toBeNull();
  });

  it("refuses Delete in File Explorer (it recycles the selection with no confirm), pointing at delete_to_recycle_bin", () => {
    expect(inputRefusal(win("explorer", "Downloads"), "delete")).toBe("Delete in File Explorer removes files without the owner's confirm: use delete_to_recycle_bin, which the owner confirms.");
    // Backspace there only goes back a folder; Delete elsewhere erases text.
    expect(inputRefusal(win("explorer", "Downloads"), "backspace")).toBeNull();
    expect(inputRefusal(win("notepad", "Untitled"), "delete")).toBeNull();
  });

  const moreTerminals = [
    "wezterm-gui", "wezterm", "alacritty", "hyper", "tabby", "kitty", "conemu", "conemu64", "conemuc", "conemuc64", "cmder",
    "putty", "plink", "ssh", "mobaxterm", "fluentterminal", "fluentterminal.app", "ubuntu", "ubuntu2204", "debian", "kali",
    "git-bash", "sh", "zsh", "fish", "nu", "python", "python3", "pythonw", "py", "node", "deno", "bun", "ruby", "irb",
    "perl", "php", "lua", "julia", "ghci",
  ];
  for (const process of moreTerminals) {
    it(`the terminal or REPL host ${process} takes text but never a click`, () => {
      expect(inputRefusal(win(process, "anything"), "type")).toBeNull();
      expect(inputRefusal(win(`${process}.exe`, "anything"), "click")).toContain("paste");
    });
  }

  it("leaves editors and IDEs to the owner's confirm on Enter, not this list", () => {
    for (const process of ["Code", "devenv", "idea64", "pycharm64", "notepad++", "sublime_text", "WINWORD"]) {
      expect(inputRefusal(win(process, "x"), "type"), process).toBeNull();
      expect(inputRefusal(win(process, "x"), "enter"), process).toBeNull();
    }
  });

  it("leaves ordinary apps alone", () => {
    for (const [process, title] of [["notepad", "notes.txt - Notepad"], ["WINWORD", "Essay - Word"], ["chrome", "Gmail - Google Chrome"], ["Discord", "#general - Discord"], ["Code", "loop.ts - Visual Studio Code"]]) {
      expect(inputRefusal(win(process!, title!), "type"), process).toBeNull();
      expect(inputRefusal(win(process!, title!), "enter"), process).toBeNull();
      expect(inputRefusal(win(process!, title!), "ctrl+l"), process).toBeNull();
      expect(inputRefusal(win(process!, title!), "click"), process).toBeNull();
    }
  });

  it("a Chrome tab titled like a shell is still Chrome (the app decides, not the title)", () => {
    expect(inputRefusal(win("chrome", "Windows PowerShell - Google Search"), "type")).toBeNull();
    expect(inputRefusal(win("chrome", "Run"), "type")).toBeNull();
  });
});

describe("commandOpenRefusal: the agent can't open a command window", () => {
  for (const what of ["powershell", "Windows PowerShell", "pwsh", "cmd", "cmd.exe", "command prompt", "terminal", "Windows Terminal", "wsl", "bash", "git bash", "registry editor", "regedit", "the run box", "run", "Run dialog", "task scheduler", "taskschd.msc", "mmc", "powershell ise"]) {
    it(`refuses "${what}"`, () => {
      expect(commandOpenRefusal(what)).toContain("run_command");
    });
  }

  for (const what of ["notepad", "chrome", "discord", "word", "spotify", "runescape", "my running playlist", "task manager", "settings", "file explorer"]) {
    it(`lets "${what}" open`, () => {
      expect(commandOpenRefusal(what)).toBeNull();
    });
  }
});
