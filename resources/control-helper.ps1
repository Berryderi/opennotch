# Voice control mode's helper. While voice control is on the launcher runs this and writes one command per line to
# its stdin; it answers one JSON line per command on stdout (the id comes first on every request):
#   <id> wins                          visible top-level windows, front to back
#   <id> scan <hwnd>                   named clickable and editable elements of a window, in reading order
#   <id> pos                           where the pointer is
#   <id> hit <x> <y>                   what a click there would reach: its window and the names at the point (reads only)
#   <id> find <word> [<word>...]       files and folders whose names hold every word, newest first (Windows Search;
#                                      reads only; 1-4 words of a-z0-9; paths outside AppData, up to 400 characters)
#   <id> click <x> <y> left|right|double <hwnd>   move the pointer there, then press, only while <hwnd> is at the point
#   <id> clickhere left|right|double   press where the pointer is
#   <id> scroll <x> <y> <notches>      or "scroll - <notches>": turn the wheel (+ is up), at (x, y) or where it is
#   <id> type <base64-utf8> <hwnd>     type text into the window, only while <hwnd> is in front
#   <id> keys <chord> <hwnd>|-         press a chord from the allowlist below
#   <id> focus <hwnd>                  bring a window to the front
#   <id> winop <hwnd> close|minimize|maximize|restore
#   <id> movewin <hwnd> <x> <y> <w> <h>
# Coordinates are physical pixels on the virtual desktop. Unlike gaze-cursor.ps1 this helper returns element names,
# window titles and process names (each cut to 80 characters) so the launcher can find what the user named. They
# stay in the launcher's memory. Every string in a reply is escaped to ASCII (\uXXXX outside 0x20-0x7E).
# Input goes only through SetCursorPos, SendInput, SetForegroundWindow, ShowWindow, SetWindowPos and
# PostMessage(WM_CLOSE); nothing is written into another process's memory. It refuses a window of a higher
# integrity level (an admin window), its own process and the launcher's, and a password box.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File control-helper.ps1 <launcher pid>
# This file stays ASCII: Windows PowerShell reads a script without a BOM in the ANSI code page.
param([Parameter(Mandatory = $true)][int]$OwnerPid)
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = "Stop"
# The UI Automation client ships with .NET Framework (WPF); HashSet is in System.Core. The compiler needs full paths.
$references = "UIAutomationClient", "UIAutomationTypes", "WindowsBase", "System.Core", "System.Data" | ForEach-Object { [System.Reflection.Assembly]::LoadWithPartialName($_).Location }
Add-Type -ReferencedAssemblies $references -TypeDefinition @'
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Data.OleDb;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

public static class ControlHelper {
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] struct WINDOWPLACEMENT { public int length, flags, showCmd; public POINT ptMinPosition, ptMaxPosition; public RECT rcNormalPosition; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy, mouseData; public uint dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTUNION u; }
  delegate bool EnumWindowsProc(IntPtr window, IntPtr param);

  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc callback, IntPtr param);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint command);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextLength(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int max);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out RECT rect);
  [DllImport("user32.dll")] static extern bool GetWindowPlacement(IntPtr window, ref WINDOWPLACEMENT placement);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
  [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr window, int command);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, uint flags);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out RECT value, int size);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int infoClass, IntPtr info, int length, out int returned);
  [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
  [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);

  // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2: every coordinate in physical pixels, on every monitor.
  static readonly IntPtr PerMonitorAwareV2 = new IntPtr(-4);
  const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
  const uint MOUSEEVENTF_LEFTDOWN = 0x0002, MOUSEEVENTF_LEFTUP = 0x0004, MOUSEEVENTF_RIGHTDOWN = 0x0008, MOUSEEVENTF_RIGHTUP = 0x0010, MOUSEEVENTF_WHEEL = 0x0800;
  const uint KEYEVENTF_EXTENDEDKEY = 0x0001, KEYEVENTF_KEYUP = 0x0002, KEYEVENTF_UNICODE = 0x0004;
  const int WHEEL_DELTA = 120;
  const int MAX_NOTCHES = 100;
  const uint GA_ROOT = 2, GW_OWNER = 4;
  const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000, TOKEN_QUERY = 0x0008;
  const int GWL_EXSTYLE = -20;
  const int WS_EX_TOOLWINDOW = 0x00000080, WS_EX_APPWINDOW = 0x00040000, WS_EX_TRANSPARENT = 0x00000020;
  const int DWMWA_CLOAKED = 14, DWMWA_EXTENDED_FRAME_BOUNDS = 9;
  const int SW_MAXIMIZE = 3, SW_MINIMIZE = 6, SW_RESTORE = 9;
  const uint WM_CLOSE = 0x0010;
  const uint SWP_NOZORDER = 0x0004, SWP_NOACTIVATE = 0x0010, SWP_ASYNCWINDOWPOS = 0x4000;
  const ushort VK_MENU = 0x12;
  const int TOKEN_INTEGRITY_LEVEL_CLASS = 25;
  // TOKEN_MANDATORY_LABEL (a SID pointer and flags) followed by the SID itself: well under this.
  const int TOKEN_LABEL_BYTES = 64;
  const int UNKNOWN_INTEGRITY = -1;
  // Window titles and process names are cut to this many characters before they leave the helper.
  const int MAX_TEXT = 80;
  // Element names (scan and hit) get more room: a long link or video title cut at 80 would always count as risky.
  const int MAX_NAME = 200;
  // The client refuses more than this per reply (and 200 windows).
  const int MAX_ELEMENTS = 200;
  const int MAX_WINDOWS = 100;
  // A busy window can hold thousands of elements: look at no more than this many.
  const int MAX_SCAN_ITEMS = 4000;
  // The most text one type request may carry, matching the launcher's own limit.
  const int MAX_TYPE_CHARS = 500;
  const int MAX_WINDOW_SIDE = 20000;
  // How long a focus change gets to settle before it is checked.
  const int FOCUS_SETTLE_MS = 60;
  const int FOCUS_READ_TRIES = 3;
  const int FOCUS_READ_RETRY_MS = 40;
  // A hit test names the element at the point and the clickable things around it: this many, this far up.
  const int MAX_HIT_NAMES = 8;
  // A file search: at most this many words, results and characters in a path (the launcher's MAX_FIND_ITEMS etc.).
  const int MAX_FIND_WORDS = 4;
  const int MAX_FIND = 20;
  const int MAX_PATH_TEXT = 400;
  const int MAX_HIT_DEPTH = 64;
  const string CONTROL_TYPE_PREFIX = "ControlType.";

  // The only key chords this helper presses. The launcher checks the same list (KEY_CHORDS in steps.ts) and a
  // test keeps the two in step; nothing else is ever sent, whatever the request says.
  static readonly string[] AllowedChords = {
    "enter", "tab", "escape", "backspace", "delete", "space",
    "up", "down", "left", "right", "home", "end", "pageup", "pagedown",
    "f5", "f11",
    "ctrl+a", "ctrl+c", "ctrl+v", "ctrl+x", "ctrl+z", "ctrl+y", "ctrl+s", "ctrl+f", "ctrl+t", "ctrl+w",
    "ctrl+l", "ctrl+r", "ctrl+n", "ctrl+p",
    "ctrl+shift+t", "ctrl+tab", "ctrl+shift+tab", "ctrl+home", "ctrl+end", "ctrl+plus", "ctrl+minus",
    "alt+left", "alt+right", "alt+tab", "shift+tab",
    "win+left", "win+right"
  };
  static readonly HashSet<string> AllowedChordSet = new HashSet<string>(AllowedChords);
  static readonly Dictionary<string, ushort> Modifiers = new Dictionary<string, ushort> {
    { "ctrl", 0x11 }, { "shift", 0x10 }, { "alt", 0x12 }, { "win", 0x5B }
  };
  static readonly Dictionary<string, ushort> NamedKeys = new Dictionary<string, ushort> {
    { "enter", 0x0D }, { "tab", 0x09 }, { "escape", 0x1B }, { "backspace", 0x08 }, { "delete", 0x2E }, { "space", 0x20 },
    { "up", 0x26 }, { "down", 0x28 }, { "left", 0x25 }, { "right", 0x27 }, { "home", 0x24 }, { "end", 0x23 },
    { "pageup", 0x21 }, { "pagedown", 0x22 }, { "f5", 0x74 }, { "f11", 0x7A }, { "plus", 0xBB }, { "minus", 0xBD }
  };
  // Keys Windows reports with the extended-key flag (the arrows and the editing cluster).
  static readonly HashSet<string> ExtendedKeys = new HashSet<string> { "up", "down", "left", "right", "home", "end", "pageup", "pagedown", "delete" };

  static readonly HashSet<ControlType> ClickableTypes = new HashSet<ControlType> {
    ControlType.Button, ControlType.Hyperlink, ControlType.TabItem, ControlType.MenuItem, ControlType.ListItem,
    ControlType.CheckBox, ControlType.RadioButton, ControlType.ComboBox, ControlType.SplitButton, ControlType.TreeItem,
    ControlType.DataItem
  };
  static readonly ControlType[] EditableTypes = { ControlType.Edit, ControlType.Document, ControlType.ComboBox };
  static readonly AutomationProperty[] ClickablePatterns = {
    AutomationElement.IsInvokePatternAvailableProperty, AutomationElement.IsTogglePatternAvailableProperty,
    AutomationElement.IsSelectionItemPatternAvailableProperty, AutomationElement.IsExpandCollapsePatternAvailableProperty
  };

  static uint ownerPid;
  static uint ownPid;
  static int ownIntegrity;
  static readonly object OutputLock = new object();
  // Window and element lookups run on their own thread, and typing and focus changes on another, so a slow UI
  // Automation call never holds up the pointer commands. Each queue answers in the order asked.
  static readonly BlockingCollection<string[]> Lookups = new BlockingCollection<string[]>();
  static readonly BlockingCollection<string[]> Inputs = new BlockingCollection<string[]>();

  public static void Run(int owner) {
    ownerPid = (uint)owner;
    SetThreadDpiAwarenessContext(PerMonitorAwareV2);
    ownPid = (uint)Process.GetCurrentProcess().Id;
    ownIntegrity = IntegrityOf(ownPid);
    Thread lookups = new Thread(LookupLoop);
    lookups.IsBackground = true;
    lookups.Start();
    Thread inputs = new Thread(InputLoop);
    inputs.IsBackground = true;
    inputs.Start();
    Write("{\"ready\":true}");
    string line;
    while ((line = Console.In.ReadLine()) != null) Handle(line.Split(' '));
    Lookups.CompleteAdding();
    Inputs.CompleteAdding();
  }

  static void Handle(string[] a) {
    int id;
    // The launcher only ever sends a positive id; anything else cannot be answered, so it is dropped.
    if (a.Length < 2 || !int.TryParse(a[0], NumberStyles.None, CultureInfo.InvariantCulture, out id) || id <= 0) return;
    string ids = id.ToString(CultureInfo.InvariantCulture);
    a[0] = ids;
    switch (a[1]) {
      case "wins":
      case "hit":
      case "find":
      case "scan": Lookups.Add(a); return;
      case "type":
      case "keys":
      case "focus": Inputs.Add(a); return;
      default: Write(Answer(a, ids)); return;
    }
  }

  // Answers the commands that are quick: they run on the thread that reads stdin.
  static string Answer(string[] a, string ids) {
    return Guarded(ids, delegate {
      switch (a[1]) {
        case "pos": return Pos(ids);
        case "click": return Click(ids, a);
        case "clickhere": return ClickHere(ids, a);
        case "scroll": return Scroll(ids, a);
        case "winop": return WinOp(ids, a);
        case "movewin": return MoveWin(ids, a);
        default: return Fail(ids, "bad");
      }
    });
  }

  static string Guarded(string ids, Func<string> work) {
    try { return work(); }
    catch (FormatException) { return Fail(ids, "bad"); }
    catch (IndexOutOfRangeException) { return Fail(ids, "bad"); }
    catch (OverflowException) { return Fail(ids, "bad"); }
    catch (ArgumentException) { return Fail(ids, "bad"); }
    catch (Exception e) { return Fail(ids, "error", e.GetType().Name); }
  }

  static void LookupLoop() {
    SetThreadDpiAwarenessContext(PerMonitorAwareV2);
    CacheRequest cache = new CacheRequest();
    cache.Add(AutomationElement.ControlTypeProperty);
    cache.Add(AutomationElement.NameProperty);
    cache.Add(AutomationElement.BoundingRectangleProperty);
    cache.Add(AutomationElement.IsEnabledProperty);
    cache.Add(AutomationElement.IsOffscreenProperty);
    cache.Add(AutomationElement.IsPasswordProperty);
    cache.Add(AutomationElement.IsKeyboardFocusableProperty);
    cache.Add(AutomationElement.IsValuePatternAvailableProperty);
    foreach (AutomationProperty p in ClickablePatterns) cache.Add(p);
    List<Condition> any = new List<Condition>();
    foreach (ControlType t in ClickableTypes) any.Add(new PropertyCondition(AutomationElement.ControlTypeProperty, t));
    foreach (ControlType t in EditableTypes) any.Add(new PropertyCondition(AutomationElement.ControlTypeProperty, t));
    any.Add(new PropertyCondition(AutomationElement.IsInvokePatternAvailableProperty, true));
    Condition wanted = new OrCondition(any.ToArray());
    foreach (string[] a in Lookups.GetConsumingEnumerable()) {
      string ids = a[0];
      Write(Guarded(ids, delegate { return a[1] == "wins" ? Windows(ids) : a[1] == "hit" ? Hit(ids, a) : a[1] == "find" ? Find(ids, a) : Scan(ids, a, cache, wanted); }));
    }
  }

  static void InputLoop() {
    SetThreadDpiAwarenessContext(PerMonitorAwareV2);
    foreach (string[] a in Inputs.GetConsumingEnumerable()) {
      string ids = a[0];
      Write(Guarded(ids, delegate {
        switch (a[1]) {
          case "type": return Type(ids, a);
          case "keys": return Keys(ids, a);
          default: return Focus(ids, a);
        }
      }));
    }
  }

  // ---------- windows ----------

  static string Windows(string id) {
    IntPtr foreground = GetAncestor(GetForegroundWindow(), GA_ROOT);
    List<IntPtr> handles = new List<IntPtr>();
    EnumWindows(delegate (IntPtr w, IntPtr p) { handles.Add(w); return true; }, IntPtr.Zero);
    StringBuilder list = new StringBuilder();
    int count = 0;
    foreach (IntPtr w in handles) {
      if (count >= MAX_WINDOWS) break;
      // An owned window (a Save As dialog) is listed only while it is in front: then it is where the user is working.
      if (!Listable(w, w == foreground)) continue;
      string json = WindowJson(w, w == foreground);
      if (json == null) continue;
      if (count > 0) list.Append(',');
      list.Append(json);
      count++;
    }
    return "{\"id\":" + id + ",\"ok\":true,\"windows\":[" + list + "]}";
  }

  // A window the user would call a window: visible, not an owned popup (unless `owned` allows it) or tool window,
  // not hidden by Windows (cloaked: other virtual desktops, suspended apps), not the desktop, with a title, not ours.
  static bool Listable(IntPtr w, bool owned) {
    if (!IsWindowVisible(w) || (!owned && GetWindow(w, GW_OWNER) != IntPtr.Zero)) return false;
    int style = GetWindowLong(w, GWL_EXSTYLE);
    if ((style & WS_EX_TOOLWINDOW) != 0 && (style & WS_EX_APPWINDOW) == 0) return false;
    int cloaked;
    if (DwmGetWindowAttribute(w, DWMWA_CLOAKED, out cloaked, 4) == 0 && cloaked != 0) return false;
    if (GetWindowTextLength(w) == 0) return false;
    StringBuilder cls = new StringBuilder(64);
    GetClassName(w, cls, cls.Capacity);
    string name = cls.ToString();
    if (name == "Progman" || name == "WorkerW" || name == "Shell_TrayWnd") return false;
    uint pid;
    GetWindowThreadProcessId(w, out pid);
    return pid != ownerPid && pid != ownPid;
  }

  static string WindowJson(IntPtr w, bool foreground) {
    uint pid;
    GetWindowThreadProcessId(w, out pid);
    bool minimized = IsIconic(w);
    int left, top, width, height;
    if (!Bounds(w, minimized, out left, out top, out width, out height)) return null;
    StringBuilder title = new StringBuilder(GetWindowTextLength(w) + 1);
    GetWindowText(w, title, title.Capacity);
    string process = "";
    try { process = Process.GetProcessById((int)pid).ProcessName; } catch (Exception) { }
    return String.Format(CultureInfo.InvariantCulture,
      "{{\"hwnd\":{0},\"pid\":{1},\"process\":{2},\"title\":{3},\"rect\":{4},\"minimized\":{5},\"maximized\":{6},\"elevated\":{7},\"foreground\":{8}}}",
      w.ToInt64(), pid, Quote(process), Quote(title.ToString()), RectJson(left, top, width, height),
      Bool(minimized), Bool(IsZoomed(w)), Bool(Above(pid)), Bool(foreground));
  }

  // The visible frame (without the invisible resize border) when Windows can say; the saved normal position of a
  // minimised window (its live rectangle is off screen).
  static bool Bounds(IntPtr w, bool minimized, out int left, out int top, out int width, out int height) {
    RECT r = new RECT();
    bool ok;
    if (minimized) {
      WINDOWPLACEMENT placement = new WINDOWPLACEMENT();
      placement.length = Marshal.SizeOf(typeof(WINDOWPLACEMENT));
      ok = GetWindowPlacement(w, ref placement);
      r = placement.rcNormalPosition;
    } else {
      ok = DwmGetWindowAttribute(w, DWMWA_EXTENDED_FRAME_BOUNDS, out r, Marshal.SizeOf(typeof(RECT))) == 0 || GetWindowRect(w, out r);
    }
    left = r.Left; top = r.Top; width = r.Right - r.Left; height = r.Bottom - r.Top;
    return ok && width > 0 && height > 0;
  }

  // ---------- scan ----------

  sealed class Found { public int X, Y; public string Json; }

  static string Scan(string id, string[] a, CacheRequest cache, Condition wanted) {
    Stopwatch watch = Stopwatch.StartNew();
    IntPtr w = Handle64(a[2]);
    string refused = Refuse(w, false);
    if (refused != null) return Fail(id, refused);
    IntPtr foreground = GetAncestor(GetForegroundWindow(), GA_ROOT);
    string window = WindowJson(w, w == foreground);
    if (window == null) return Fail(id, "gone");
    uint pid;
    GetWindowThreadProcessId(w, out pid);
    List<Found> found = new List<Found>();
    int total = 0;
    // An admin window's elements are not read at all: nothing could be done with them anyway.
    if (!Above(pid)) {
      AutomationElementCollection all;
      using (cache.Activate()) all = AutomationElement.FromHandle(w).FindAll(TreeScope.Descendants, wanted);
      foreach (AutomationElement c in all) {
        if (total >= MAX_SCAN_ITEMS) break;
        AutomationElement.AutomationElementInformation info = c.Cached;
        if (info.IsOffscreen) continue;
        System.Windows.Rect b = info.BoundingRectangle;
        if (b.IsEmpty || b.Width < 1 || b.Height < 1) continue;
        bool editable = IsEditable(c, info);
        string name = info.Name;
        if (!editable && String.IsNullOrWhiteSpace(name)) continue;
        total++;
        Found f = new Found();
        f.X = Round(b.X); f.Y = Round(b.Y);
        f.Json = "{\"type\":\"" + TypeName(info.ControlType) + "\",\"name\":" + Quote(name, MAX_NAME) + ",\"rect\":" + RectJson(f.X, f.Y, Round(b.Width), Round(b.Height)) +
          ",\"enabled\":" + Bool(info.IsEnabled) + ",\"editable\":" + Bool(editable) + ",\"password\":" + Bool(info.IsPassword) + ",\"cut\":" + Bool(name != null && name.Length > MAX_NAME) + "}";
        found.Add(f);
      }
    }
    // Reading order: top to bottom, then left to right.
    found.Sort(delegate (Found p, Found q) { int c = p.Y.CompareTo(q.Y); return c != 0 ? c : p.X.CompareTo(q.X); });
    StringBuilder items = new StringBuilder();
    for (int k = 0; k < found.Count && k < MAX_ELEMENTS; k++) {
      if (k > 0) items.Append(',');
      items.Append(found[k].Json);
    }
    return "{\"id\":" + id + ",\"ok\":true,\"window\":" + window + ",\"elements\":[" + items + "],\"truncated\":" + Bool(found.Count > MAX_ELEMENTS) +
      ",\"ms\":" + watch.ElapsedMilliseconds.ToString(CultureInfo.InvariantCulture) + "}";
  }

  static bool IsEditable(AutomationElement e, AutomationElement.AutomationElementInformation info) {
    if (info.ControlType == ControlType.Edit || info.ControlType == ControlType.Document) return true;
    return info.IsKeyboardFocusable && (bool)e.GetCachedPropertyValue(AutomationElement.IsValuePatternAvailableProperty);
  }

  static string TypeName(ControlType t) {
    string name = t.ProgrammaticName;
    return name.StartsWith(CONTROL_TYPE_PREFIX, StringComparison.Ordinal) ? name.Substring(CONTROL_TYPE_PREFIX.Length) : "Unknown";
  }

  // ---------- pointer ----------

  static string Pos(string id) {
    POINT now;
    if (!GetCursorPos(out now)) return Fail(id, "blocked");
    return "{\"id\":" + id + ",\"ok\":true,\"x\":" + now.X.ToString(CultureInfo.InvariantCulture) + ",\"y\":" + now.Y.ToString(CultureInfo.InvariantCulture) + "}";
  }

  // "click <x> <y> <button> <hwnd>": only while the window at the point is still <hwnd>, the one the launcher looked
  // at when it chose the target. If another window has come over that spot the click is refused with "changed".
  static string Click(string id, string[] a) {
    POINT at; at.X = Int(a[2]); at.Y = Int(a[3]);
    INPUT[] inputs = ButtonInputs(a[4]);
    IntPtr expect = Handle64(a[5]);
    if (inputs == null) return Fail(id, "bad");
    string refused = Refuse(expect, true) ?? PointRefuse(at);
    if (refused != null) return Fail(id, refused);
    if (RootAt(at) != expect) return Fail(id, "changed");
    if (!SetCursorPos(at.X, at.Y)) return Fail(id, "blocked");
    return Send(id, inputs);
  }

  // "find <word>...": files and folders whose names hold every word, newest first, from the Windows Search index.
  // Reads only; opening is the launcher's job (and only for the types it allows). The words are checked to be
  // a-z0-9 here as well, so nothing but plain words can reach the query.
  static string Find(string id, string[] a) {
    if (a.Length < 3 || a.Length > 2 + MAX_FIND_WORDS) return Fail(id, "bad");
    List<string> terms = new List<string>();
    for (int i = 2; i < a.Length; i++) {
      string w = a[i];
      if (w.Length < 2 || w.Length > 30) return Fail(id, "bad");
      foreach (char c in w) if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9'))) return Fail(id, "bad");
      terms.Add("\"" + w + "*\"");
    }
    string sql = "SELECT TOP " + (MAX_FIND * 2).ToString(CultureInfo.InvariantCulture) +
      " System.ItemPathDisplay, System.ItemType FROM SystemIndex WHERE CONTAINS(System.FileName, '" + String.Join(" AND ", terms.ToArray()) +
      "') AND System.ItemPathDisplay NOT LIKE '%\\AppData\\%' ORDER BY System.DateModified DESC";
    StringBuilder items = new StringBuilder();
    int count = 0;
    try {
      using (OleDbConnection conn = new OleDbConnection("Provider=Search.CollatorDSO;Extended Properties='Application=Windows';")) {
        conn.Open();
        using (OleDbCommand cmd = new OleDbCommand(sql, conn))
        using (OleDbDataReader r = cmd.ExecuteReader()) {
          while (count < MAX_FIND && r.Read()) {
            string path = r.IsDBNull(0) ? null : r.GetValue(0) as string;
            string type = r.IsDBNull(1) ? "" : (r.GetValue(1) as string ?? "");
            if (String.IsNullOrEmpty(path) || path.Length > MAX_PATH_TEXT) continue;
            if (count > 0) items.Append(',');
            items.Append("{\"path\":").Append(Quote(path, MAX_PATH_TEXT)).Append(",\"folder\":").Append(Bool(type == "Directory")).Append('}');
            count++;
          }
        }
      }
    } catch (Exception) {
      // The index is off or refused the query: no list rather than a guess.
      return Fail(id, "blocked");
    }
    return "{\"id\":" + id + ",\"ok\":true,\"items\":[" + items + "]}";
  }

  // "hit <x> <y>": what a click at the point would reach right now. The launcher asks this just before it clicks
  // and runs its risky-name rule again on the names, so a page that changed after it was read cannot get an
  // unconfirmed click on something else. Names: the element at the point, then the clickable things it sits in.
  static string Hit(string id, string[] a) {
    POINT at; at.X = Int(a[2]); at.Y = Int(a[3]);
    IntPtr root = RootAt(at);
    string refused = Refuse(root, true);
    if (refused != null) return Fail(id, refused);
    uint rootPid;
    GetWindowThreadProcessId(root, out rootPid);
    StringBuilder names = new StringBuilder();
    bool cut = false;
    int count = 0;
    try {
      AutomationElement e = AutomationElement.FromPoint(new System.Windows.Point(at.X, at.Y));
      TreeWalker walker = TreeWalker.ControlViewWalker;
      bool ended = false;
      for (int depth = 0; depth < MAX_HIT_DEPTH; depth++) {
        if (e == null) { ended = true; break; }
        AutomationElement.AutomationElementInformation info = e.Current;
        if (info.ProcessId == (int)ownerPid || info.ProcessId == (int)ownPid) return Fail(id, "blocked");
        // UI Automation may answer for a window RootAt skipped (a click-through window on top): an element that is
        // not tied to the window the click reaches is not proof of what is clicked, so the launcher asks first.
        // Another process alone is not enough: Calculator's buttons belong to Calculator inside ApplicationFrameHost.
        if (info.ProcessId != (int)rootPid && !InRoot(e, root)) cut = true;
        if (info.ControlType == ControlType.Window) { ended = true; break; }
        string name = info.Name;
        if ((depth == 0 || Activates(e, info)) && !String.IsNullOrWhiteSpace(name)) {
          if (count >= MAX_HIT_NAMES) break;
          if (name.Length > MAX_NAME) cut = true;
          if (count > 0) names.Append(',');
          names.Append(Quote(name, MAX_NAME));
          count++;
        }
        e = walker.GetParent(e);
      }
      // The walk stopped before it reached the window (too deep, or more names than fit): what was not read may
      // be risky, so the launcher is told the names are incomplete and asks before it clicks.
      if (!ended) cut = true;
    } catch (Exception) {
      // What is there could not be read: the launcher must not click on a guess.
      return Fail(id, "blocked");
    }
    return "{\"id\":" + id + ",\"ok\":true,\"hwnd\":" + root.ToInt64().ToString(CultureInfo.InvariantCulture) + ",\"names\":[" + names + "],\"cut\":" + Bool(cut) + "}";
  }

  // Whether an element sits in the top-level window `root`: its own window handle, or else its nearest ancestor's,
  // has `root` as its top-level window. Reads only. No handle within MAX_HIT_DEPTH steps is not tied (fail closed).
  static bool InRoot(AutomationElement e, IntPtr root) {
    TreeWalker raw = TreeWalker.RawViewWalker;
    for (int depth = 0; depth < MAX_HIT_DEPTH && e != null; depth++) {
      int handle = e.Current.NativeWindowHandle;
      if (handle != 0) return GetAncestor(new IntPtr(handle), GA_ROOT) == root;
      e = raw.GetParent(e);
    }
    return false;
  }

  // Something a click inside it can activate: the kinds a scan lists as clickable, a text box, or anything that
  // can be invoked. Panes, groups and documents are left out (a page's title is not what gets clicked).
  static bool Activates(AutomationElement e, AutomationElement.AutomationElementInformation info) {
    if (ClickableTypes.Contains(info.ControlType) || info.ControlType == ControlType.Edit) return true;
    return (bool)e.GetCurrentPropertyValue(AutomationElement.IsInvokePatternAvailableProperty);
  }

  // The top-level window a click at the point would reach. The launcher's click-through overlays cover every
  // screen; if Windows reports a click-through window, the answer is the first visible window under it instead.
  static IntPtr RootAt(POINT at) {
    IntPtr window = GetAncestor(WindowFromPoint(at), GA_ROOT);
    if (window == IntPtr.Zero || !ClickThrough(window)) return window;
    IntPtr found = IntPtr.Zero;
    EnumWindows(delegate (IntPtr w, IntPtr p) {
      if (!IsWindowVisible(w) || IsIconic(w) || ClickThrough(w)) return true;
      int cloaked;
      if (DwmGetWindowAttribute(w, DWMWA_CLOAKED, out cloaked, 4) == 0 && cloaked != 0) return true;
      RECT r;
      if (!GetWindowRect(w, out r) || at.X < r.Left || at.X >= r.Right || at.Y < r.Top || at.Y >= r.Bottom) return true;
      found = w;
      return false;
    }, IntPtr.Zero);
    return found;
  }

  static bool ClickThrough(IntPtr w) { return (GetWindowLong(w, GWL_EXSTYLE) & WS_EX_TRANSPARENT) != 0; }

  static string ClickHere(string id, string[] a) {
    INPUT[] inputs = ButtonInputs(a[2]);
    if (inputs == null) return Fail(id, "bad");
    POINT at;
    if (!GetCursorPos(out at)) return Fail(id, "blocked");
    string refused = PointRefuse(at);
    if (refused != null) return Fail(id, refused);
    return Send(id, inputs);
  }

  // "scroll <x> <y> <notches>" or "scroll - <notches>".
  static string Scroll(string id, string[] a) {
    POINT at;
    int notches;
    bool move = a[2] != "-";
    if (move) { at.X = Int(a[2]); at.Y = Int(a[3]); notches = Int(a[4]); }
    else { at.X = 0; at.Y = 0; notches = Int(a[3]); }
    if (notches == 0 || Math.Abs(notches) > MAX_NOTCHES) return Fail(id, "bad");
    if (!move && !GetCursorPos(out at)) return Fail(id, "blocked");
    string refused = PointRefuse(at);
    if (refused != null) return Fail(id, refused);
    if (move && !SetCursorPos(at.X, at.Y)) return Fail(id, "blocked");
    return Send(id, new INPUT[] { Mouse(MOUSEEVENTF_WHEEL, notches * WHEEL_DELTA) });
  }

  static INPUT[] ButtonInputs(string button) {
    switch (button) {
      case "left": return Presses(MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, 1);
      case "double": return Presses(MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, 2);
      case "right": return Presses(MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, 1);
      default: return null;
    }
  }

  // ---------- typing and keys ----------

  // "type <base64-utf8> <hwnd>": the text goes only to the window that was in front when the command was chosen.
  static string Type(string id, string[] a) {
    string text = new UTF8Encoding(false, true).GetString(Convert.FromBase64String(a[2]));
    IntPtr w = Handle64(a[3]);
    if (text.Length == 0 || text.Length > MAX_TYPE_CHARS) return Fail(id, "bad");
    foreach (char c in text) if (c < 0x20 || (c >= 0x7F && c <= 0x9F)) return Fail(id, "bad");
    string refused = Refuse(w, false) ?? InputBlock(w);
    if (refused != null) return Fail(id, refused);
    INPUT[] inputs = new INPUT[text.Length * 2];
    for (int k = 0; k < text.Length; k++) {
      inputs[2 * k] = Key(0, text[k], KEYEVENTF_UNICODE);
      inputs[2 * k + 1] = Key(0, text[k], KEYEVENTF_UNICODE | KEYEVENTF_KEYUP);
    }
    return Send(id, inputs);
  }

  // "keys <chord> <hwnd>|-": a chord from the allowlist; "-" skips the which-window check, not the others.
  static string Keys(string id, string[] a) {
    if (!AllowedChordSet.Contains(a[2])) return Fail(id, "bad");
    IntPtr expect = a[3] == "-" ? IntPtr.Zero : Handle64(a[3]);
    string refused = expect == IntPtr.Zero ? InputBlock(IntPtr.Zero) : (Refuse(expect, false) ?? InputBlock(expect));
    if (refused != null) return Fail(id, refused);
    List<ushort> mods = new List<ushort>();
    string[] parts = a[2].Split('+');
    for (int k = 0; k < parts.Length - 1; k++) mods.Add(Modifiers[parts[k]]);
    string name = parts[parts.Length - 1];
    ushort vk;
    if (NamedKeys.ContainsKey(name)) vk = NamedKeys[name];
    else if (name.Length == 1 && name[0] >= 'a' && name[0] <= 'z') vk = (ushort)('A' + (name[0] - 'a'));
    else return Fail(id, "bad");
    uint keyFlags = ExtendedKeys.Contains(name) ? KEYEVENTF_EXTENDEDKEY : 0;
    List<INPUT> inputs = new List<INPUT>();
    foreach (ushort m in mods) inputs.Add(Key(m, 0, 0));
    inputs.Add(Key(vk, 0, keyFlags));
    inputs.Add(Key(vk, 0, keyFlags | KEYEVENTF_KEYUP));
    for (int k = mods.Count - 1; k >= 0; k--) inputs.Add(Key(mods[k], 0, KEYEVENTF_KEYUP));
    return Send(id, inputs.ToArray());
  }

  // Refuses text and keys that would land somewhere other than where the command was meant to: another window
  // in front ("changed"), a window of a higher integrity level ("elevated"), a password box ("password"), the
  // launcher's own windows or no window at all ("blocked").
  static string InputBlock(IntPtr expect) {
    IntPtr front = GetAncestor(GetForegroundWindow(), GA_ROOT);
    if (front == IntPtr.Zero) return "blocked";
    if (expect != IntPtr.Zero && front != expect) return "changed";
    uint pid;
    GetWindowThreadProcessId(front, out pid);
    if (pid == ownerPid || pid == ownPid) return "blocked";
    if (Above(pid)) return "elevated";
    // Fails closed: typing goes ahead only when the focused element was read and is not a password box. UI
    // Automation often throws or answers nothing for a moment while focus moves, so it is asked a few times.
    for (int attempt = 0; attempt < FOCUS_READ_TRIES; attempt++) {
      try {
        AutomationElement focused = AutomationElement.FocusedElement;
        if (focused != null) return focused.Current.IsPassword ? "password" : null;
      } catch (Exception) { }
      Thread.Sleep(FOCUS_READ_RETRY_MS);
    }
    return "blocked";
  }

  // ---------- windows: focus, close, minimise, move ----------

  static string Focus(string id, string[] a) {
    IntPtr w = Handle64(a[2]);
    string refused = Refuse(w, true);
    if (refused != null) return Fail(id, refused);
    if (IsIconic(w)) ShowWindow(w, SW_RESTORE);
    SetForegroundWindow(w);
    if (!IsFront(w)) {
      // Windows only lets the foreground process steal focus; a tap of Alt counts as input and lifts the lock.
      Send(id, new INPUT[] { Key(VK_MENU, 0, 0), Key(VK_MENU, 0, KEYEVENTF_KEYUP) });
      SetForegroundWindow(w);
    }
    Thread.Sleep(FOCUS_SETTLE_MS);
    return IsFront(w) ? Ok(id) : Fail(id, "blocked");
  }

  static bool IsFront(IntPtr w) { return GetAncestor(GetForegroundWindow(), GA_ROOT) == w; }

  static string WinOp(string id, string[] a) {
    IntPtr w = Handle64(a[2]);
    string refused = Refuse(w, true);
    if (refused != null) return Fail(id, refused);
    switch (a[3]) {
      case "close": return PostMessage(w, WM_CLOSE, IntPtr.Zero, IntPtr.Zero) ? Ok(id) : Fail(id, "blocked");
      case "minimize": ShowWindowAsync(w, SW_MINIMIZE); return Ok(id);
      case "maximize": ShowWindowAsync(w, SW_MAXIMIZE); return Ok(id);
      case "restore": ShowWindowAsync(w, SW_RESTORE); return Ok(id);
      default: return Fail(id, "bad");
    }
  }

  static string MoveWin(string id, string[] a) {
    IntPtr w = Handle64(a[2]);
    int x = Int(a[3]), y = Int(a[4]), width = Int(a[5]), height = Int(a[6]);
    if (width < 1 || height < 1 || width > MAX_WINDOW_SIDE || height > MAX_WINDOW_SIDE) return Fail(id, "bad");
    string refused = Refuse(w, true);
    if (refused != null) return Fail(id, refused);
    // A maximised or minimised window is restored to be placed, and maximised again afterwards so it keeps its
    // state on the new screen.
    bool maximized = IsZoomed(w);
    if (maximized || IsIconic(w)) ShowWindow(w, SW_RESTORE);
    bool moved = SetWindowPos(w, IntPtr.Zero, x, y, width, height, SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS);
    if (maximized) ShowWindowAsync(w, SW_MAXIMIZE);
    return moved ? Ok(id) : Fail(id, "blocked");
  }

  // ---------- checks ----------

  // Null when `w` may be acted on; otherwise the failure word. `elevatedToo` also refuses an admin window.
  static string Refuse(IntPtr w, bool elevatedToo) {
    if (w == IntPtr.Zero || !IsWindow(w)) return "gone";
    uint pid;
    GetWindowThreadProcessId(w, out pid);
    if (pid == ownerPid || pid == ownPid) return "blocked";
    if (elevatedToo && Above(pid)) return "elevated";
    return null;
  }

  // UIPI: Windows silently drops input sent to a window of a higher integrity level (an admin window), so it is
  // refused here instead, where the launcher can say so.
  // The mouse's gate, to match Refuse and InputBlock for the keyboard: null when a click or scroll may go to what
  // is at `at`. The launcher's own windows (the home window with its AI switch, the launcher bar) are "blocked", so
  // neither speech nor the AI can change the launcher's settings by clicking them. Its click-through overlays cover
  // every screen and pass the mouse on: they are not what is at the point, so one that turns up here is let through.
  static string PointRefuse(POINT at) {
    IntPtr window = GetAncestor(WindowFromPoint(at), GA_ROOT);
    if (window == IntPtr.Zero) return null;
    uint pid;
    GetWindowThreadProcessId(window, out pid);
    if (pid == ownerPid || pid == ownPid) return (GetWindowLong(window, GWL_EXSTYLE) & WS_EX_TRANSPARENT) != 0 ? null : "blocked";
    return Above(pid) ? "elevated" : null;
  }

  static bool Above(uint pid) {
    int theirs = IntegrityOf(pid);
    // A process we may not even query (protected, or another user's) counts as above us.
    return theirs == UNKNOWN_INTEGRITY || theirs > ownIntegrity;
  }

  static int IntegrityOf(uint pid) {
    IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
    if (process == IntPtr.Zero) return UNKNOWN_INTEGRITY;
    try {
      IntPtr token;
      if (!OpenProcessToken(process, TOKEN_QUERY, out token)) return UNKNOWN_INTEGRITY;
      try {
        IntPtr label = Marshal.AllocHGlobal(TOKEN_LABEL_BYTES);
        try {
          int returned;
          if (!GetTokenInformation(token, TOKEN_INTEGRITY_LEVEL_CLASS, label, TOKEN_LABEL_BYTES, out returned)) return UNKNOWN_INTEGRITY;
          IntPtr sid = Marshal.ReadIntPtr(label);
          int count = Marshal.ReadByte(GetSidSubAuthorityCount(sid));
          return Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)(count - 1)));
        } finally { Marshal.FreeHGlobal(label); }
      } finally { CloseHandle(token); }
    } finally { CloseHandle(process); }
  }

  // ---------- input building ----------

  static INPUT Mouse(uint flags, int data) {
    INPUT input = new INPUT();
    input.type = INPUT_MOUSE;
    input.u.mi.dwFlags = flags;
    input.u.mi.mouseData = data;
    return input;
  }

  static INPUT Key(ushort vk, ushort scan, uint flags) {
    INPUT input = new INPUT();
    input.type = INPUT_KEYBOARD;
    input.u.ki.wVk = vk;
    input.u.ki.wScan = scan;
    input.u.ki.dwFlags = flags;
    return input;
  }

  static INPUT[] Presses(uint down, uint up, int count) {
    INPUT[] list = new INPUT[count * 2];
    for (int k = 0; k < count; k++) { list[2 * k] = Mouse(down, 0); list[2 * k + 1] = Mouse(up, 0); }
    return list;
  }

  // One SendInput call: a double click's presses reach the app back to back, well inside the double-click time.
  static string Send(string id, INPUT[] inputs) {
    uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
    return sent == inputs.Length ? Ok(id) : Fail(id, "blocked");
  }

  // ---------- replies ----------

  static int Int(string s) { return int.Parse(s, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture); }
  static int Round(double v) { return (int)Math.Round(v); }

  // A window handle is a positive 32-bit-significant number on 64-bit Windows too.
  static IntPtr Handle64(string s) {
    long value = long.Parse(s, NumberStyles.None, CultureInfo.InvariantCulture);
    if (value <= 0 || value > 0xFFFFFFFFL) throw new FormatException();
    return new IntPtr(value);
  }

  static string Bool(bool v) { return v ? "true" : "false"; }

  static string RectJson(int x, int y, int w, int h) {
    return String.Format(CultureInfo.InvariantCulture, "{{\"x\":{0},\"y\":{1},\"w\":{2},\"h\":{3}}}", x, y, w, h);
  }

  // A JSON string literal, cut to MAX_TEXT characters, ASCII only: anything outside 0x20-0x7E, the quote and the
  // backslash become \uXXXX, so the line can neither break out of its string nor carry raw control characters.
  static string Quote(string s) { return Quote(s, MAX_TEXT); }

  static string Quote(string s, int max) {
    if (s == null) s = "";
    if (s.Length > max) s = s.Substring(0, max);
    StringBuilder q = new StringBuilder("\"");
    foreach (char c in s) {
      if (c < 0x20 || c > 0x7E || c == '"' || c == '\\') q.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
      else q.Append(c);
    }
    return q.Append('"').ToString();
  }

  static void Write(string json) {
    lock (OutputLock) { Console.Out.WriteLine(json); Console.Out.Flush(); }
  }

  static string Ok(string id) { return "{\"id\":" + id + ",\"ok\":true}"; }
  static string Fail(string id, string reason) { return "{\"id\":" + id + ",\"ok\":false,\"reason\":\"" + reason + "\"}"; }
  // An exception's type name is an identifier: safe inside JSON quotes, and it carries no user data.
  static string Fail(string id, string reason, string error) { return "{\"id\":" + id + ",\"ok\":false,\"reason\":\"" + reason + "\",\"error\":\"" + error + "\"}"; }
}
'@
[ControlHelper]::Run($OwnerPid)
