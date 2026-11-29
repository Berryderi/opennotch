import { describe, expect, it, vi } from "vitest";
import type { ControlModeSetting, GazeModeSetting } from "../src/core/config";
import { nullLogger } from "../src/core/log";
import { ControlMode, type CursorPart, type IconsPart, type ModePart, type PartHooks, type VoiceWiring } from "../src/control/mode";

/** A part that turns on and off like the real ones: its hook fires on every change. */
class FakePart {
  on = false;
  toggles = 0;
  stops = 0;
  locks = 0;
  displays = 0;
  recalibrations = 0;
  /** Toggling on is refused at once and nothing is reported, like a missing screen. */
  failOnStart = false;
  commands: [string, number][] = [];
  cueCancels = 0;
  constructor(private readonly hooks: PartHooks) {}
  toggle(): void {
    this.toggles++;
    if (this.on) return this.set(false);
    if (!this.failOnStart) this.set(true);
  }
  stop(): void {
    this.stops++;
    if (this.on) this.set(false);
  }
  locked(): void {
    this.locks++;
    if (this.on) this.set(false);
  }
  displaysChanged(): void {
    this.displays++;
    if (this.on) this.set(false);
  }
  recalibrate(): void {
    this.recalibrations++;
  }
  command(command: string, heardAt: number): boolean {
    this.commands.push([command, heardAt]);
    return true;
  }
  cancelCue(): void {
    this.cueCancels++;
  }
  /** Something other than the coordinator turned it off (idle, an error). */
  die(): void {
    if (this.on) this.set(false);
  }
  private set(on: boolean): void {
    this.on = on;
    this.hooks.onChange(on);
  }
}

function setup(mode: ControlModeSetting, gazeMode: GazeModeSetting = "cursor") {
  const state = { mode, gazeMode };
  const voices: { wiring: VoiceWiring; part: FakePart }[] = [];
  const cursors: FakePart[] = [];
  const icons: FakePart[] = [];
  const onChange = vi.fn();
  const control = new ControlMode({
    log: nullLogger,
    mode: () => state.mode,
    gazeMode: () => state.gazeMode,
    makeVoice: (wiring) => {
      const part = new FakePart(wiring);
      voices.push({ wiring, part });
      return part as unknown as ModePart;
    },
    makeCursor: (hooks) => {
      const part = new FakePart(hooks);
      cursors.push(part);
      return part as unknown as CursorPart;
    },
    makeIcons: (hooks) => {
      const part = new FakePart(hooks);
      icons.push(part);
      return part as unknown as IconsPart;
    },
    onChange,
  });
  return { control, state, voices, cursors, icons, onChange };
}

describe("ControlMode: voice", () => {
  it("starts the voice controller alone, without the head pointer", () => {
    const { control, voices, cursors, icons, onChange } = setup("voice");
    control.toggle();
    expect(control.on).toBe(true);
    expect(voices).toHaveLength(1);
    expect(voices[0]!.wiring.head).toBe(false);
    expect(voices[0]!.part.on).toBe(true);
    expect(cursors).toHaveLength(0);
    expect(icons).toHaveLength(0);
    expect(onChange.mock.calls).toEqual([[true]]);
  });

  it("a second toggle turns it off, and reports it once", () => {
    const { control, voices, onChange } = setup("voice");
    control.toggle();
    control.toggle();
    expect(control.on).toBe(false);
    expect(voices[0]!.part.on).toBe(false);
    expect(onChange.mock.calls).toEqual([[true], [false]]);
  });

  it("the part turning itself off (idle) turns the mode off", () => {
    const { control, voices, onChange } = setup("voice");
    control.toggle();
    voices[0]!.part.die();
    expect(control.on).toBe(false);
    expect(onChange.mock.calls).toEqual([[true], [false]]);
  });

  it("a part that fails at once leaves the mode off, reported as off only", () => {
    const { control, voices, onChange } = setup("voice");
    control.toggle();
    control.toggle();
    voices[0]!.part.failOnStart = true;
    onChange.mockClear();
    control.toggle();
    expect(control.on).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("lock and display changes reach the part; recalibrate does nothing", () => {
    const { control, voices } = setup("voice");
    control.toggle();
    control.displaysChanged();
    expect(voices[0]!.part.displays).toBe(1);
    expect(control.on).toBe(false);
    control.toggle();
    control.locked();
    expect(voices[0]!.part.locks).toBe(1);
    expect(control.on).toBe(false);
    control.recalibrate();
  });
});

describe("ControlMode: head pointer (cursor)", () => {
  it("starts the pointer and the voice controller together, wired to each other", () => {
    const { control, voices, cursors, onChange } = setup("head");
    control.toggle();
    expect(cursors[0]!.on).toBe(true);
    expect(voices[0]!.part.on).toBe(true);
    expect(voices[0]!.wiring.head).toBe(true);
    voices[0]!.wiring.pointerCommand!("click", 1234);
    voices[0]!.wiring.cancelPointerCue!();
    expect(cursors[0]!.commands).toEqual([["click", 1234]]);
    expect(cursors[0]!.cueCancels).toBe(1);
    expect(onChange.mock.calls).toEqual([[true]]);
  });

  it("the toggle turns both off", () => {
    const { control, voices, cursors, onChange } = setup("head");
    control.toggle();
    control.toggle();
    expect(cursors[0]!.on).toBe(false);
    expect(voices[0]!.part.on).toBe(false);
    expect(onChange.mock.calls).toEqual([[true], [false]]);
  });

  it("if the voice side turns off (idle), the pointer is stopped too", () => {
    const { control, voices, cursors, onChange } = setup("head");
    control.toggle();
    voices[0]!.part.die();
    expect(cursors[0]!.on).toBe(false);
    expect(control.on).toBe(false);
    expect(onChange.mock.calls).toEqual([[true], [false]]);
  });

  it("if the pointer turns off (camera lost), the voice side is stopped too", () => {
    const { control, voices, cursors, onChange } = setup("head");
    control.toggle();
    cursors[0]!.die();
    expect(voices[0]!.part.on).toBe(false);
    expect(control.on).toBe(false);
    expect(onChange.mock.calls).toEqual([[true], [false]]);
  });

  it("if the voice side cannot start, the pointer does not stay on alone", () => {
    const { control, cursors } = setup("head");
    control.toggle();
    control.toggle();
    // Next start: voice fails at once.
    const voicePart = (control as unknown as { headVoice: FakePart }).headVoice;
    voicePart.failOnStart = true;
    control.toggle();
    expect(cursors[0]!.on).toBe(false);
    expect(control.on).toBe(false);
  });

  it("if the pointer cannot start, the voice side does not stay on alone", () => {
    const { control, voices, cursors } = setup("head");
    control.toggle();
    control.toggle();
    cursors[0]!.failOnStart = true;
    control.toggle();
    expect(voices[0]!.part.on).toBe(false);
    expect(control.on).toBe(false);
  });

  it("display changes and lock turn both off, and recalibrate reaches the pointer", () => {
    const { control, voices, cursors } = setup("head");
    control.toggle();
    control.recalibrate();
    expect(cursors[0]!.recalibrations).toBe(1);
    control.displaysChanged();
    expect(control.on).toBe(false);
    control.toggle();
    control.locked();
    expect(control.on).toBe(false);
    expect(voices[0]!.part.on).toBe(false);
  });
});

describe("ControlMode: head icons (v1)", () => {
  it("runs the v1 controller alone", () => {
    const { control, voices, cursors, icons } = setup("head", "icons");
    control.toggle();
    expect(icons[0]!.on).toBe(true);
    expect(voices).toHaveLength(0);
    expect(cursors).toHaveLength(0);
    control.recalibrate();
    expect(icons[0]!.recalibrations).toBe(1);
    control.toggle();
    expect(control.on).toBe(false);
  });
});

describe("ControlMode: changing the mode", () => {
  it("the config is read on each turn-on, so a change applies on the next toggle", () => {
    const { control, state, voices, cursors } = setup("voice");
    control.toggle();
    control.toggle();
    state.mode = "head";
    control.toggle();
    expect(cursors[0]!.on).toBe(true);
    expect(voices).toHaveLength(2);
    expect(voices[0]!.part.on).toBe(false);
    expect(voices[1]!.part.on).toBe(true);
    control.toggle();
    state.mode = "voice";
    control.toggle();
    expect(cursors[0]!.on).toBe(false);
    expect(voices[0]!.part.on).toBe(true);
  });

  it("stop() turns everything that is on off, so a change made while on starts clean", () => {
    const { control, state, voices, cursors, onChange } = setup("head");
    control.toggle();
    control.stop();
    expect(control.on).toBe(false);
    expect(cursors[0]!.on).toBe(false);
    expect(voices[0]!.part.on).toBe(false);
    expect(onChange.mock.calls).toEqual([[true], [false]]);
    state.mode = "voice";
    control.toggle();
    expect(voices.at(-1)!.wiring.head).toBe(false);
    expect(control.on).toBe(true);
  });
});

describe("ControlMode: voiceForBridge (the PocketNotch bridge's voice part)", () => {
  it("makes the plain voice part once, with no head pointer, and the next toggle uses that same one", () => {
    const { control, voices, cursors } = setup("voice");
    const part = control.voiceForBridge();
    expect(control.voiceForBridge()).toBe(part);
    expect(voices).toHaveLength(1);
    expect(voices[0]!.wiring.head).toBe(false);
    expect(cursors).toHaveLength(0);
    control.toggle();
    expect(voices).toHaveLength(1);
    expect(voices[0]!.part.on).toBe(true);
  });

  it("hands back the voice part that is on, including the one beside the head pointer", () => {
    const { control, voices } = setup("head");
    control.toggle();
    const running = voices.find((v) => v.part.on)!;
    expect(running.wiring.head).toBe(true);
    expect(control.voiceForBridge()).toBe(running.part);
    expect(voices).toHaveLength(1);
  });
});
