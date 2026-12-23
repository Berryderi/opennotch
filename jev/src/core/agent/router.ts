// Fewer tools per request (phase 3a experiment, run B): a pure keyword router picks tool groups from what the owner
// said, and the agent is offered only their tools (runAgent's `offered`). Phase 1's worst confusions came from a
// small model choosing among 21 tools (read_screen to find a file, move_file to make a folder). When no group's words
// are heard, every tool is offered. What a group lacks is unreachable: the loop treats it as no such tool.

/** "Claude", and how the recogniser hears "Claude Code"; "the cloud" alone is not it. */
export const CLAUDE_WORDS = /\bclaude\b|\b(cloud|clawed|clod|claud) code\b/i;

export const TOOL_GROUPS = {
  facts: ["system_info", "list_windows"],
  settings: ["set_volume", "set_brightness", "set_theme", "system_info"],
  files: ["find_files", "read_file", "list_folder", "open", "open_with", "make_folder", "delete_to_recycle_bin", "move_file", "copy_file", "rename_file", "zip", "zip_files", "unzip"],
  windows: ["list_windows", "focus_window", "window_action", "close_window", "press_keys", "open", "open_with", "find_apps"],
  typing: ["open", "focus_window", "click", "type_text", "press_keys", "read_screen", "scroll", "find_apps"],
  // look_at_screen reaches only the cloud brain (SwitchingBrain): offering it here costs the local model nothing.
  screen: ["read_screen", "look_at_screen", "list_windows", "scroll", "focus_window"],
  commands: ["run_command", "start_claude"],
  web: ["search_web", "open"],
  clipboard: ["read_clipboard", "set_clipboard", "press_keys"],
  screenshot: ["save_screenshot"],
  notes: ["write_note"],
  media: ["media", "media_key", "set_volume"],
  // Wave 1 of "do anything" (issue #35): a draft, a calendar event and the radios, each its own small group.
  // read_screen and look_at_screen let the model find an address the owner named that is on screen.
  email: ["compose_email", "read_screen", "look_at_screen", "click"],
  calendar: ["calendar_event", "system_info", "click"],
  radios: ["set_radio", "open_settings"],
  settingsPages: ["open_settings"],
  timers: ["set_timer", "list_timers", "cancel_timer"],
  power: ["lock_pc", "power"],
} as const satisfies Record<string, readonly string[]>;
export type ToolGroup = keyof typeof TOOL_GROUPS;

const WORDS: readonly [ToolGroup, RegExp][] = [
  ["files", /\b(projects?|repos?|files?|essays?|notes|documents?|docs?|receipts?|folders?|downloads?|downloaded|desktop|pictures?|photos?|music|videos?|pdfs?|installers?|rename|delete|get rid of|wrote|duplicate|zips?|unzip|compress|extract|unpack)\b/],
  // "find my investor update", "read me my cover letter": something of the owner's, named without a file word.
  ["files", /\b(find|look for|locate|where's|where is|where are|read|summari[sz]e) (me )?my\b|\bread me\b|\bsummar(y|ies|i[sz]e)\b/],
  ["settings", /\b(volume|sound|mute|unmute|louder|quieter|bright(er|ness)?|dim(mer)?|dark mode|light mode|dark|theme)\b/],
  ["facts", /\b(space|disk|storage|memory|ram|cpu|battery|internet|wi-?fi|connected|network|time|date|running|using|slow)\b/],
  // Left and right only as where a window goes ("chrome on the left"): not "right now" or a right click.
  ["windows", /\b(windows?|screens?|monitors?|minimi[sz]e|maximi[sz]e|snap|half|close|move|tab|front|apps?|open|side by side|full ?screen|(on|to) (the )?(left|right)|(left|right) (side|half))\b/],
  ["typing", /\b(type|write|search|look up|find a video|play|pause|click|save|message|enter|press|scroll)\b/],
  ["screen", /\b(page|says|playing|on (the|my) screen|this|what('s| is) on|look at|see|seeing)\b/],
  ["commands", /\b(command|powershell|terminal|script)\b|\b(re)?run (all )?((the|my) )?(\w+ )?tests?\b/],
  // Starting Claude Code in a project (files), then finding its window and looking at how it is doing. No group of its
  // own: one more would double the sets agentClaudeLimits.test.ts checks.
  ...(["commands", "files", "windows", "screen"] as const).map((group): [ToolGroup, RegExp] => [group, CLAUDE_WORDS]),
  ["web", /\b(search|google|look up|go to|websites?|site|browser|chrome|online|web|youtube)\b/],
  ["clipboard", /\b(clipboard|cop(y|ied)|past(e|ed))\b/],
  ["screenshot", /\b(screenshots?|screen ?shots?|capture)\b/],
  ["notes", /\b(notes?|jot|write (it |this |that )?down)\b/],
  ["media", /\b(play|pause|resume|songs?|tracks?|music|playback|skip|next|previous|playing)\b/],
  ["email", /\b(e-?mails?|mail|gmail|draft|outlook)\b/],
  ["calendar", /\b(calendar|events?|appointments?|meetings?|schedule)\b/],
  ["radios", /\b(bluetooth|wi[- ]?fi|wireless|airplane mode)\b/],
  ["power", /\b(lock|restart|reboot|shut ?down|turn off|power off|switch off|sleep|suspend)\b/],
  ["timers", /\b(timers?|remind(ers?)?|alarms?|countdown|wake me)\b/],
  ["settingsPages", /\b(settings?|bluetooth|wi-?fi|vpn|notifications?|windows update|check for updates|wallpaper|background|night light|printers?|storage|startup|default apps?|language)\b/],
];

/**
 * Tools offered only when the router hears their group's words (issue #35): left out of the every-tool fallback. Their
 * own words always route (email, calendar, Wi-Fi, music, zip), and the fallback list must leave the local model room
 * for the history (budget.ts, MIN_HISTORY_CHARS).
 */
export const ROUTED_ONLY_TOOLS: readonly string[] = ["zip_files", "media", "set_radio", "compose_email", "calendar_event"];

/** The tools to offer from `all` (the ones with a runner): the router's groups, or all but ROUTED_ONLY_TOOLS. */
export function offeredTools(say: string, all: readonly string[]): string[] {
  const route = routeTools(say);
  return route === null ? all.filter((name) => !ROUTED_ONLY_TOOLS.includes(name)) : all.filter((name) => name === "answer" || route.includes(name));
}

// A change to a screenshot that exists ("move this screenshot"): one is named, a change word is said, and nothing
// asks for a new one. "screenshot this and move it" names none (a verb there), and when unsure it stays offered.
const CHANGES_A_FILE = /\b(move|rename|delete|remove|trash|recycle|get rid of|put|copy)\b/;
const NAMES_A_SCREENSHOT = /\b(this|that|these|those|the|my|last|latest|newest) ((?!and |then |now )\w+ )?screen ?shots?\b(?! (it|this|that|these|my|the)\b)/;
const TAKES_A_PICTURE = /\b(take|capture|grab|snap)\b|\b(save|make|get|do) (me )?(a |another )(new )?screen ?shot|\bnew screen ?shot/;

/** The tools to offer for this request (answer is added by the loop), or null for all of them. */
export function routeTools(say: string): string[] | null {
  const text = lowered(say);
  // Offered beside the file tools, save_screenshot was picked for "move this screenshot" (video run 2026-12-22).
  const existing = NAMES_A_SCREENSHOT.test(text) && CHANGES_A_FILE.test(text) && !TAKES_A_PICTURE.test(text);
  const heard = WORDS.filter(([, re]) => re.test(text)).map(([g]) => g);
  const groups = existing && heard.includes("screenshot") ? [...heard.filter((g) => g !== "screenshot"), "files" as const] : heard;
  if (groups.length === 0) return null;
  return [...new Set(groups.flatMap((g) => TOOL_GROUPS[g]))];
}

const lowered = (say: string): string => say.toLowerCase().replace(/[\u2019']/g, "'").trim();

// Requests about files go straight to the agent when it is on (real-app run, 2026-11-13): the planner took "delete
// the file called throwaway note from my documents" as a 5-step click plan that timed out, so the agent's delete tool
// and its confirm never ran. A file request needs a file verb and a file word. Opening a file or folder by name stays
// with the grammar and the planner, and so does anything about windows, typing or a web search.
/** Verbs that change files: these divert even after "open ..." ("open the folder and delete the old essay"). */
const CHANGE_VERBS = /\b(delete|remove|erase|trash|get rid of|throw away|move|rename|copy|duplicate|zip|unzip|compress|extract|unpack)\b/;
const MAKE_FOLDER = /\b(make|create|new)\b.*\bfolders?\b/;
const READ_VERBS = /\b(find|look for|search for|where's|where is|where are|locate|read|summari[sz]e|what's in|what is in|list)\b/;
const FILE_WORDS =
  /\b(files?|folders?|documents?|docs?|essays?|notes?|receipts?|pdfs?|installers?|photos?|pictures?|screenshots?|downloads?|desktop)\b|\b[\w-]+\.(txt|docx?|pdf|xlsx?|pptx?|png|jpe?g|zip|exe|csv|md)\b/;
/** "file", "folder" or a file name: a file request even next to a window word. */
const PLAINLY_FILES = /\b(files?|folders?)\b|\b[\w-]+\.(txt|docx?|pdf|xlsx?|pptx?|png|jpe?g|zip|exe|csv|md)\b/;
/** "move this window to my desktop", "find hello on this page": about windows, not files. */
const WINDOW_WORDS = /\b(windows?|screens?|monitors?|tabs?|page)\b/;
/** The rest of the phrase is text to type or search for. */
const TEXT_LEAD = /^(please )?(type|write|dictate|search)\b/;
/** Opening by name stays where it is unless the phrase also changes files. */
const OPEN_LEAD = /^(please )?(open|launch|start|run|show|go to|bring up)\b/;

/** True when, with the agent on, this phrase should skip the planner and go to the agent. Pure. */
export function isFileRequest(say: string): boolean {
  const text = lowered(say);
  if (TEXT_LEAD.test(text) || !FILE_WORDS.test(text)) return false;
  if (WINDOW_WORDS.test(text) && !PLAINLY_FILES.test(text)) return false;
  const changes = CHANGE_VERBS.test(text) || MAKE_FOLDER.test(text);
  if (OPEN_LEAD.test(text)) return changes;
  return changes || READ_VERBS.test(text);
}
