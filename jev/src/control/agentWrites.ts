// What the agent's own file tools wrote this engine session (security review of #41): copy_file, rename_file, zip,
// unzip (agentMoreTools.ts) and move_file (agentPermTools.ts) add their destination here before they write, and
// open_with refuses a folder that holds one or lies inside one, so a downloaded folder can't be laundered into
// Documents by the agent and then opened in an editor. In memory only; the owner can still open it by hand.
import { insideOrSame } from "../core/agent/actPaths";

const key = (p: string): string => p.replace(/\\+$/, "").toLowerCase();

export class AgentWrites {
  private readonly paths = new Set<string>();

  /** A path an agent tool is about to create or write. */
  add(path: string): void {
    this.paths.add(key(path));
  }

  /** True when the folder holds something an agent tool wrote, or is itself inside something it wrote. */
  touches(folder: string): boolean {
    const f = key(folder);
    for (const p of this.paths) if (insideOrSame(p, f) || insideOrSame(f, p)) return true;
    return false;
  }
}
