// The control-mode coordinator main talks to. Which parts run is decided when the mode is turned on, from the config
// read at that moment, so a change made in the home window applies on the next toggle without a restart:
//   voice            -> the voice controller alone
//   head, cursor     -> the head pointer (commands from outside) and the voice controller, started and stopped together
//   head, icons      -> v1's icon highlight, unchanged
// No electron or DOM imports: main builds the real parts, tests pass fakes.
import type { ControlModeSetting, GazeModeSetting } from "../core/config";
import type { CursorCommand } from "../core/screen/commands";
import type { Logger } from "../core/log";

/** What the coordinator needs from any part. */
export interface ModePart {
  readonly on: boolean;
  toggle(): void;
  stop(): void;
  locked(): void;
  displaysChanged?(): void;
}

export interface CursorPart extends ModePart {
  recalibrate(): void;
  /** Acts where the pointer was before the phrase began; false when it is not ready. */
  command(command: CursorCommand, heardAt: number): boolean;
  /** A spoken "stop" drops a click that is waiting on its cue. */
  cancelCue(): void;
}

export interface IconsPart extends ModePart {
  recalibrate(): void;
}

/** Each part reports going on or off through the callback the coordinator hands its factory. */
export interface PartHooks {
  onChange(on: boolean): void;
}

export interface VoiceWiring extends PartHooks {
  /** The head pointer runs beside it. */
  head: boolean;
  pointerCommand?(command: CursorCommand, heardAt: number): boolean;
  cancelPointerCue?(): void;
}

export interface ControlModeDeps {
  log: Logger;
  /** The chosen mode, read each time the mode is turned on. */
  mode(): ControlModeSetting;
  gazeMode(): GazeModeSetting;
  makeVoice(wiring: VoiceWiring): ModePart;
  makeCursor(hooks: PartHooks): CursorPart;
  makeIcons(hooks: PartHooks): IconsPart;
  /** The mode as a whole went from off to on or back (the tray's check mark, the home window). */
  onChange(on: boolean): void;
}

type Kind = "voice" | "head" | "icons";
type PartName = "voice" | "headVoice" | "cursor" | "icons";

export class ControlMode {
  private voice: ModePart | null = null;
  private headVoice: ModePart | null = null;
  private cursor: CursorPart | null = null;
  private icons: IconsPart | null = null;
  private active: Kind | null = null;
  /** Set while this class itself starts or stops parts, so a part's callback does not start a second round. */
  private switching = false;
  private lastOn = false;

  constructor(private readonly deps: ControlModeDeps) {}

  get on(): boolean {
    return this.created().some((p) => p.on);
  }

  toggle(): void {
    if (this.on) {
      this.deps.log.info("control_mode_off", { kind: this.active });
      this.whileSwitching(() => this.created().forEach((p) => p.on && p.toggle()));
      this.emit();
      return;
    }
    const kind = this.kindNow();
    this.active = kind;
    this.deps.log.info("control_mode_on", { kind });
    this.whileSwitching(() => this.start(kind));
    this.emit();
  }

  /** On quit, or before the mode is changed: everything off. */
  stop(): void {
    this.created().forEach((p) => p.stop());
    this.emit();
  }

  locked(): void {
    this.created().forEach((p) => p.locked());
    this.emit();
  }

  displaysChanged(): void {
    this.created().forEach((p) => p.displaysChanged?.());
    this.emit();
  }

  /**
   * The voice part a command from outside (the PocketNotch bridge) goes to: the one already on, else the plain voice
   * part, made if need be. Turning it on is that part's own business.
   */
  voiceForBridge(): ModePart {
    const running = [this.voice, this.headVoice].find((p) => p?.on);
    return running ?? this.plainVoice();
  }

  private plainVoice(): ModePart {
    return (this.voice ??= this.deps.makeVoice({ head: false, onChange: (on) => this.partChanged("voice", on) }));
  }

  recalibrate(): void {
    if (this.active === "head") this.cursor?.recalibrate();
    else if (this.active === "icons") this.icons?.recalibrate();
  }

  private kindNow(): Kind {
    if (this.deps.mode() === "voice") return "voice";
    return this.deps.gazeMode() === "icons" ? "icons" : "head";
  }

  private created(): ModePart[] {
    return [this.voice, this.headVoice, this.cursor, this.icons].filter((p): p is ModePart => p !== null);
  }

  private whileSwitching(fn: () => void): void {
    this.switching = true;
    try {
      fn();
    } finally {
      this.switching = false;
    }
  }

  private start(kind: Kind): void {
    switch (kind) {
      case "voice": {
        this.plainVoice().toggle();
        return;
      }
      case "icons": {
        this.icons ??= this.deps.makeIcons({ onChange: (on) => this.partChanged("icons", on) });
        this.icons.toggle();
        return;
      }
      case "head": {
        const cursor = (this.cursor ??= this.deps.makeCursor({ onChange: (on) => this.partChanged("cursor", on) }));
        const voice = (this.headVoice ??= this.deps.makeVoice({
          head: true,
          pointerCommand: (command, heardAt) => cursor.command(command, heardAt),
          cancelPointerCue: () => cursor.cancelCue(),
          onChange: (on) => this.partChanged("headVoice", on),
        }));
        cursor.toggle();
        voice.toggle();
        // One failed to start (no pointer helper, no screens): half a mode is worse than none.
        if (!cursor.on || !voice.on) {
          this.deps.log.warn("control_mode_incomplete", { cursor: cursor.on, voice: voice.on });
          if (cursor.on) cursor.toggle();
          if (voice.on) voice.toggle();
        }
        return;
      }
    }
  }

  /** In head mode the two parts live and die together: whichever turns off first takes the other with it. */
  private partChanged(part: PartName, on: boolean): void {
    if (!on && !this.switching && this.active === "head") {
      const other = part === "cursor" ? this.headVoice : part === "headVoice" ? this.cursor : null;
      if (other?.on) {
        this.deps.log.info("control_mode_linked_off", { by: part });
        this.whileSwitching(() => other.toggle());
      }
    }
    this.emit();
  }

  private emit(): void {
    const on = this.on;
    if (on === this.lastOn) return;
    this.lastOn = on;
    if (!on) this.active = null;
    this.deps.onChange(on);
  }
}
