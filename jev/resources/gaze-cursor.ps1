# Gaze cursor mode's pointer helper. While gaze cursor mode is on the launcher runs this and writes one command
# per line to its stdin; it answers one JSON line per command on stdout:
#   <id> near <x> <y> <r>         clickable items near (x, y): UI Automation control type and bounding
#                                 rectangle only. Never a name, value or any other text.
#   <id> move <x> <y> <ex> <ey>   put the pointer at (x, y) if it is still at (ex, ey) ("-" instead of
#                                 <ex> <ey>: regardless); replies whether it moved and where the pointer is
#   <id> pos                      where the pointer is
#   <id> act click|double|right   press at the pointer; "act scroll <notches>" turns the wheel (+ is up)
# Coordinates are physical pixels on the virtual desktop. Input goes only through SetCursorPos and SendInput;
# nothing is written into another process's memory (the approach antivirus blocked in the spike).
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File gaze-cursor.ps1 <launcher pid>
# This file stays ASCII: Windows PowerShell reads a script without a BOM in the ANSI code page.
param([Parameter(Mandatory = $true)][int]$OwnerPid)
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = "Stop"
# The UI Automation client ships with .NET Framework (WPF); HashSet is in System.Core. The compiler needs full paths.
$references = "UIAutomationClient", "UIAutomationTypes", "WindowsBase", "System.Core" | ForEach-Object { [System.Reflection.Assembly]::LoadWithPartialName($_).Location }
Add-Type -ReferencedAssemblies $references -TypeDefinition @'
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

public static class GazeCursorHelper {
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy, mouseData; public uint dwFlags, time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public MOUSEINPUT mi; }

  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint flags);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int infoClass, IntPtr info, int length, out int returned);
  [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
  [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);

  // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2: every coordinate in physical pixels, on every monitor.
  static readonly IntPtr PerMonitorAwareV2 = new IntPtr(-4);
  const uint INPUT_MOUSE = 0;
  const uint MOUSEEVENTF_LEFTDOWN = 0x0002, MOUSEEVENTF_LEFTUP = 0x0004, MOUSEEVENTF_RIGHTDOWN = 0x0008, MOUSEEVENTF_RIGHTUP = 0x0010, MOUSEEVENTF_WHEEL = 0x0800;
  const int WHEEL_DELTA = 120;
  const uint GA_ROOT = 2, PROCESS_QUERY_LIMITED_INFORMATION = 0x1000, TOKEN_QUERY = 0x0008;
  const int TOKEN_INTEGRITY_LEVEL_CLASS = 25;
  // TOKEN_MANDATORY_LABEL (a SID pointer and flags) followed by the SID itself: well under this.
  const int TOKEN_LABEL_BYTES = 64;
  const int UNKNOWN_INTEGRITY = -1;
  // A busy window can hold thousands of clickables: look at no more than this many before picking the nearest.
  const int MAX_SCAN_ITEMS = 2000;
  // The launcher refuses more than this per reply.
  const int MAX_ITEMS = 64;
  const string CONTROL_TYPE_PREFIX = "ControlType.";

  static readonly HashSet<ControlType> ClickableTypes = new HashSet<ControlType> {
    ControlType.Button, ControlType.Hyperlink, ControlType.TabItem, ControlType.MenuItem, ControlType.ListItem,
    ControlType.CheckBox, ControlType.RadioButton, ControlType.ComboBox, ControlType.SplitButton, ControlType.TreeItem,
    ControlType.DataItem
  };
  static readonly AutomationProperty[] ClickablePatterns = {
    AutomationElement.IsInvokePatternAvailableProperty, AutomationElement.IsTogglePatternAvailableProperty,
    AutomationElement.IsSelectionItemPatternAvailableProperty, AutomationElement.IsExpandCollapsePatternAvailableProperty
  };

  static uint ownerPid;
  static Condition clickableCondition;
  static int ownIntegrity;
  static readonly object OutputLock = new object();
  // Lookups run on their own thread, so a slow UI Automation call never holds up a pointer move.
  static readonly BlockingCollection<string[]> Lookups = new BlockingCollection<string[]>();

  public static void Run(int owner) {
    ownerPid = (uint)owner;
    SetThreadDpiAwarenessContext(PerMonitorAwareV2);
    ownIntegrity = IntegrityOf((uint)Process.GetCurrentProcess().Id);
    Thread lookups = new Thread(LookupLoop);
    lookups.IsBackground = true;
    lookups.Start();
    Write("{\"ready\":true}");
    string line;
    while ((line = Console.In.ReadLine()) != null) Handle(line.Split(' '));
    Lookups.CompleteAdding();
  }

  static void Handle(string[] a) {
    int id;
    // The launcher only ever sends a positive id; anything else cannot be answered, so it is dropped.
    if (a.Length < 2 || !int.TryParse(a[0], NumberStyles.None, CultureInfo.InvariantCulture, out id) || id <= 0) return;
    string ids = id.ToString(CultureInfo.InvariantCulture);
    try {
      switch (a[1]) {
        case "near": a[0] = ids; Lookups.Add(a); return;
        case "move": Write(Move(ids, a)); return;
        case "pos": Write(Pos(ids)); return;
        case "act": Write(Act(ids, a)); return;
        default: Write(Fail(ids, "bad")); return;
      }
    } catch (FormatException) { Write(Fail(ids, "bad")); }
    catch (IndexOutOfRangeException) { Write(Fail(ids, "bad")); }
    catch (OverflowException) { Write(Fail(ids, "bad")); }
    catch (Exception e) { Write(Fail(ids, "error", e.GetType().Name)); }
  }

  static void LookupLoop() {
    SetThreadDpiAwarenessContext(PerMonitorAwareV2);
    CacheRequest cache = new CacheRequest();
    cache.Add(AutomationElement.ControlTypeProperty);
    cache.Add(AutomationElement.BoundingRectangleProperty);
    cache.Add(AutomationElement.ProcessIdProperty);
    cache.Add(AutomationElement.IsOffscreenProperty);
    foreach (AutomationProperty p in ClickablePatterns) cache.Add(p);
    List<Condition> any = new List<Condition>();
    foreach (ControlType t in ClickableTypes) any.Add(new PropertyCondition(AutomationElement.ControlTypeProperty, t));
    any.Add(new PropertyCondition(AutomationElement.IsInvokePatternAvailableProperty, true));
    clickableCondition = new OrCondition(any.ToArray());
    foreach (string[] taken in Lookups.GetConsumingEnumerable()) {
      // After a stuck UI Automation call, only the newest request still has a waiting client (one lookup is in
      // flight at a time; older ones already timed out there), so the older ones are skipped unanswered.
      string[] a = taken;
      string[] newer;
      while (Lookups.TryTake(out newer)) a = newer;
      string ids = a[0];
      try { Write(Near(ids, Int(a[2]), Int(a[3]), Int(a[4]), cache)); }
      catch (FormatException) { Write(Fail(ids, "bad")); }
      catch (IndexOutOfRangeException) { Write(Fail(ids, "bad")); }
      catch (OverflowException) { Write(Fail(ids, "bad")); }
      catch (Exception e) { Write(Fail(ids, "error", e.GetType().Name)); }
    }
  }

  // Every clickable under the top-level window at (x, y) whose rectangle is within r of the point, nearest first
  // (the spike's "near2": it found all of them where sampling points around the pointer found 37 percent).
  static string Near(string id, int x, int y, int r, CacheRequest cache) {
    Stopwatch watch = Stopwatch.StartNew();
    List<KeyValuePair<double, string>> found = new List<KeyValuePair<double, string>>();
    AutomationElement e;
    AutomationElement root = AutomationElement.RootElement;
    using (cache.Activate()) {
      e = AutomationElement.FromPoint(new System.Windows.Point(x, y));
      while (e != null) {
        AutomationElement parent = TreeWalker.ControlViewWalker.GetParent(e, cache);
        if (parent == null || Automation.Compare(parent, root)) break;
        e = parent;
      }
    }
    // The launcher's own overlays are click-through, but never offer them as targets.
    if (e != null && (uint)e.Cached.ProcessId != ownerPid) {
      AutomationElementCollection all;
      using (cache.Activate()) all = e.FindAll(TreeScope.Descendants, clickableCondition);
      foreach (AutomationElement c in all) {
        if (found.Count >= MAX_SCAN_ITEMS) break;
        AutomationElement.AutomationElementInformation info = c.Cached;
        if ((uint)info.ProcessId == ownerPid || info.IsOffscreen) continue;
        System.Windows.Rect b = info.BoundingRectangle;
        if (b.IsEmpty || b.Width < 1 || b.Height < 1) continue;
        double dx = Math.Max(Math.Max(b.Left - x, 0), x - b.Right), dy = Math.Max(Math.Max(b.Top - y, 0), y - b.Bottom);
        double distance = Math.Sqrt(dx * dx + dy * dy);
        if (distance > r) continue;
        found.Add(new KeyValuePair<double, string>(distance, String.Format(CultureInfo.InvariantCulture, "{{\"t\":\"{0}\",\"x\":{1},\"y\":{2},\"w\":{3},\"h\":{4}}}",
          TypeName(info.ControlType), Round(b.X), Round(b.Y), Round(b.Width), Round(b.Height))));
      }
    }
    found.Sort((p, q) => p.Key.CompareTo(q.Key));
    StringBuilder items = new StringBuilder();
    for (int k = 0; k < found.Count && k < MAX_ITEMS; k++) {
      if (k > 0) items.Append(',');
      items.Append(found[k].Value);
    }
    return String.Format(CultureInfo.InvariantCulture, "{{\"id\":{0},\"ok\":true,\"items\":[{1}],\"ms\":{2}}}", id, items, watch.ElapsedMilliseconds);
  }

  static string TypeName(ControlType t) {
    string name = t.ProgrammaticName;
    return name.StartsWith(CONTROL_TYPE_PREFIX, StringComparison.Ordinal) ? name.Substring(CONTROL_TYPE_PREFIX.Length) : "Unknown";
  }

  static string Move(string id, string[] a) {
    int x = Int(a[2]), y = Int(a[3]);
    POINT now;
    if (!GetCursorPos(out now)) return Fail(id, "blocked");
    // The hand moved the pointer since gaze last put it there: leave it alone and say where it is.
    if (a[4] != "-" && (now.X != Int(a[4]) || now.Y != Int(a[5]))) return PointerReply(id, false, now);
    if (!SetCursorPos(x, y) || !GetCursorPos(out now)) return Fail(id, "blocked");
    return PointerReply(id, true, now);
  }

  static string Pos(string id) {
    POINT now;
    return GetCursorPos(out now) ? PointerReply(id, false, now) : Fail(id, "blocked");
  }

  static string Act(string id, string[] a) {
    POINT at;
    if (!GetCursorPos(out at)) return Fail(id, "blocked");
    if (AboveUs(at)) return Fail(id, "elevated");
    INPUT[] inputs;
    switch (a[2]) {
      case "click": inputs = Presses(MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, 1); break;
      case "double": inputs = Presses(MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, 2); break;
      case "right": inputs = Presses(MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, 1); break;
      case "scroll": inputs = new INPUT[] { Mouse(MOUSEEVENTF_WHEEL, Int(a[3]) * WHEEL_DELTA) }; break;
      default: return Fail(id, "bad");
    }
    // One SendInput call: a double click's presses reach the app back to back, well inside the double-click time.
    uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
    return sent == inputs.Length ? Ok(id) : Fail(id, "blocked");
  }

  static INPUT Mouse(uint flags, int data) {
    INPUT input = new INPUT();
    input.type = INPUT_MOUSE;
    input.mi.dwFlags = flags;
    input.mi.mouseData = data;
    return input;
  }

  static INPUT[] Presses(uint down, uint up, int count) {
    INPUT[] list = new INPUT[count * 2];
    for (int k = 0; k < count; k++) { list[2 * k] = Mouse(down, 0); list[2 * k + 1] = Mouse(up, 0); }
    return list;
  }

  // UIPI: Windows silently drops input sent to a window of a higher integrity level (an admin window), so it is
  // refused here instead, where the launcher can say so.
  static bool AboveUs(POINT at) {
    IntPtr window = GetAncestor(WindowFromPoint(at), GA_ROOT);
    if (window == IntPtr.Zero) return false;
    uint pid;
    GetWindowThreadProcessId(window, out pid);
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

  static int Int(string s) { return int.Parse(s, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture); }
  static int Round(double v) { return (int)Math.Round(v); }

  static void Write(string json) {
    lock (OutputLock) { Console.Out.WriteLine(json); Console.Out.Flush(); }
  }

  static string Ok(string id) { return "{\"id\":" + id + ",\"ok\":true}"; }
  static string Fail(string id, string reason) { return "{\"id\":" + id + ",\"ok\":false,\"reason\":\"" + reason + "\"}"; }
  // An exception's type name is an identifier: safe inside JSON quotes, and it carries no user data.
  static string Fail(string id, string reason, string error) { return "{\"id\":" + id + ",\"ok\":false,\"reason\":\"" + reason + "\",\"error\":\"" + error + "\"}"; }
  static string PointerReply(string id, bool moved, POINT p) {
    return String.Format(CultureInfo.InvariantCulture, "{{\"id\":{0},\"ok\":true,\"moved\":{1},\"x\":{2},\"y\":{3}}}", id, moved ? "true" : "false", p.X, p.Y);
  }
}
'@
[GazeCursorHelper]::Run($OwnerPid)
