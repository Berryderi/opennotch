// Item 3 (2026-11-25): what the owner might say to click something in three real windows, and the element he means
// (matched against the element's name). The phrases were written before the windows were scanned, so they are not
// fitted to the matcher. Used by clickGroundLive.test.ts (live) and clickGroundReal.test.ts (the saved scans).
export interface ClickTarget {
  app: "notepad" | "calculator" | "explorer";
  say: string;
  want: RegExp;
}

export const CLICK_TARGETS: ClickTarget[] = [
  // Notepad (Windows 11): menu bar, tabs, settings.
  { app: "notepad", say: "file", want: /^File$/ },
  { app: "notepad", say: "the edit menu", want: /^Edit$/ },
  { app: "notepad", say: "view", want: /^View$/ },
  { app: "notepad", say: "settings", want: /^Settings$/ },
  { app: "notepad", say: "new tab", want: /new tab/i },
  { app: "notepad", say: "the plus button", want: /new tab/i },
  // Calculator: buttons by their spoken names, digits and symbols.
  { app: "calculator", say: "seven", want: /^Seven$/ },
  { app: "calculator", say: "7", want: /^Seven$/ },
  { app: "calculator", say: "the number three", want: /^Three$/ },
  { app: "calculator", say: "plus", want: /^Plus$/ },
  { app: "calculator", say: "equals", want: /^Equals$/ },
  { app: "calculator", say: "clear", want: /^Clear$/ },
  { app: "calculator", say: "clear entry", want: /^Clear entry$/ },
  { app: "calculator", say: "backspace", want: /^Backspace$/ },
  { app: "calculator", say: "times", want: /^Multiply by$/ },
  { app: "calculator", say: "divide", want: /^Divide by$/ },
  { app: "calculator", say: "minus", want: /^Minus$/ },
  { app: "calculator", say: "point", want: /^Decimal separator$/ },
  { app: "calculator", say: "square root", want: /square root/i },
  { app: "calculator", say: "percent", want: /^Percent$/ },
  { app: "calculator", say: "the menu", want: /open navigation/i },
  { app: "calculator", say: "history", want: /history/i },
  // File Explorer on the throwaway folder (its address bar is excluded by design).
  { app: "explorer", say: "beta folder", want: /^Beta folder$/ },
  { app: "explorer", say: "alpha notes", want: /^alpha notes/ },
  { app: "explorer", say: "the new button", want: /^New$/ },
  { app: "explorer", say: "sort", want: /^Sort$/ },
  { app: "explorer", say: "back", want: /^Back( to|$)/ },
  { app: "explorer", say: "the search box", want: /^\s*Search/ },
];
