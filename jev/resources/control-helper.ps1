# Voice control mode's helper. While voice control is on the launcher runs this and writes one command per line to
# its stdin; it answers one JSON line per command on stdout (the id comes first on every request):
#   <id> wins                          visible top-level windows, front to back
#   <id> scan <hwnd>                   named clickable and editable elements of a window, in reading order
#   <id> pos                           where the pointer is
#   <id> hit <x> <y>                   what a click there would reach: its window and the names at the point (reads only)
#   <id> find <word> [<word>...]       files and folders whose names hold every word, newest first (Windows Search;
#                                      reads only; 1-4 words of a-z0-9; paths outside AppData, up to 400 characters)
#   <id> sysinfo disk|battery|network|volume   facts about this PC (reads only): drive letters and sizes, the
#                                      battery, adapter names and whether each is up, the speaker volume. No serial
#                                      numbers, volume labels, account names, MAC or IP addresses.
#   <id> click <x> <y> left|right|double <hwnd>   move the pointer there, then press, only while <hwnd> is at the point
#   <id> clickhere left|right|double   press where the pointer is
#   <id> scroll <x> <y> <notches>      or "scroll - <notches>": turn the wheel (+ is up), at (x, y) or where it is
#   <id> type <base64-utf8> <hwnd>     type text into the window, only while <hwnd> is in front (a classic console
#                                      gets real keys on its own layout, every other window Unicode characters)
#   <id> keys <chord> <hwnd>|-         press a chord from the allowlist below
#   <id> focus <hwnd>                  bring a window to the front
#   <id> winop <hwnd> close|minimize|maximize|restore
#   <id> movewin <hwnd> <x> <y> <w> <h>
#   <id> setvolume <0-100>|- on|off|-  the default speakers' level and/or mute; answers the volume read back
#   <id> brightness <0-100>|-          set (or with "-" only read) the brightness of screens Windows can dim itself
#                                      (a laptop panel, through WMI); null where none can (most desktop monitors)
#   <id> theme dark|light|-            set (or read) the dark/light switch in the user's own registry (HKCU only)
#   <id> elevated                      whether this helper, so the launcher, runs as administrator
#   <id> recycle <base64-utf8 path>    one file or folder to the Recycle Bin through the Shell, only where it can be
#                                      restored from there ("nobin"/"toobig" otherwise); never a link or junction
#   <id> move <base64 from> <base64 to>   move or rename one file or folder; never replaces anything ("exists")
#   <id> media play_pause|next|previous|mute   press one of the keyboard's media keys (Windows sends it to whatever
#                                      plays, so no window is checked); nothing else goes by this command
#   <id> power lock|sleep              lock the session (LockWorkStation), or sleep (SetSuspendState, never hibernate)
#                                      half a second after answering; restart and shut down are not this helper's
#   <id> radio wifi|bluetooth on|off|-   switch (or with "-" only read) the first radio of that kind through
#                                      Windows.Devices.Radios; answers its state read back, null when there is none
#   <id> smtc play|pause|next|previous|now   ask Windows' current media session (SMTC: Spotify, a browser tab...)
#                                      to play, pause or skip ("now" only reads); answers whether it took the command
#                                      and the session's app, title, artist and state (null when nothing plays)
# Coordinates are physical pixels on the virtual desktop. Unlike the old gaze-cursor.ps1 (removed), this helper returns element names,
# window titles and process names (each cut to 80 characters) so the launcher can find what the user named. They
# stay in the launcher's memory. Every string in a reply is escaped to ASCII (\uXXXX outside 0x20-0x7E).
# Input goes only through SetCursorPos, SendInput, SetForegroundWindow, ShowWindow, SetWindowPos and
# PostMessage(WM_CLOSE) (AttachThreadInput only for a moment, to read a console's Caps Lock before typing into it);
# nothing is written into another process's memory. Settings change only through Core Audio,
# WMI brightness and the user's own Personalize key; files only through SHFileOperation (undo on) and MoveFileEx. It refuses a window of a higher
# integrity level (an admin window), its own process and the launcher's, and a password box.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File control-helper.ps1 <launcher pid>
# This file stays ASCII: Windows PowerShell reads a script without a BOM in the ANSI code page.
param([Parameter(Mandatory = $true)][int]$OwnerPid)
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = "Stop"
# The UI Automation client ships with .NET Framework (WPF); HashSet is in System.Core. The compiler needs full paths.
$references = "UIAutomationClient", "UIAutomationTypes", "WindowsBase", "System.Core", "System.Data", "System.Management" | ForEach-Object { [System.Reflection.Assembly]::LoadWithPartialName($_).Location }
Add-Type -ReferencedAssemblies $references -TypeDefinition @'
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Data.OleDb;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Management;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using Microsoft.Win32;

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
  [StructLayout(LayoutKind.Sequential)] struct SYSTEM_POWER_STATUS { public byte ACLineStatus, BatteryFlag, BatteryLifePercent, SystemStatusFlag; public int BatteryLifeTime, BatteryFullLifeTime; }
  [DllImport("kernel32.dll")] static extern bool GetSystemPowerStatus(out SYSTEM_POWER_STATUS status);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr window, uint message, UIntPtr wParam, string lParam, uint flags, uint timeout, out UIntPtr result);
  [StructLayout(LayoutKind.Sequential)] struct SHQUERYRBINFO { public int cbSize; public long i64Size; public long i64NumItems; }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHQueryRecycleBin(string root, ref SHQUERYRBINFO info);
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct SHFILEOPSTRUCT { public IntPtr hwnd; public uint wFunc; public string pFrom; public string pTo; public ushort fFlags; [MarshalAs(UnmanagedType.Bool)] public bool fAnyOperationsAborted; public IntPtr hNameMappings; public string lpszProgressTitle; }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHFileOperation(ref SHFILEOPSTRUCT op);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool GetVolumeNameForVolumeMountPoint(string mountPoint, StringBuilder volume, int length);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool MoveFileEx(string from, string to, uint flags);
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct WIN32_FIND_DATA {
    public uint dwFileAttributes;
    public System.Runtime.InteropServices.ComTypes.FILETIME ftCreationTime, ftLastAccessTime, ftLastWriteTime;
    public uint nFileSizeHigh, nFileSizeLow, dwReserved0, dwReserved1;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string cFileName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)] public string cAlternateFileName;
  }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindFirstFile(string name, out WIN32_FIND_DATA data);
  [DllImport("kernel32.dll")] static extern bool FindClose(IntPtr find);

  // Core Audio, for the speaker volume: the two getters (sysinfo) and the two setters (setvolume). The other slots
  // keep the interface's method order (COM calls by position) and are never used.
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator { }
  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    [PreserveSig] int NotUsedEnumAudioEndpoints();
    [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
  }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    [PreserveSig] int Activate(ref Guid iid, int context, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object endpoint);
  }
  [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioEndpointVolume {
    [PreserveSig] int NotUsed0(); [PreserveSig] int NotUsed1(); [PreserveSig] int NotUsed2();
    [PreserveSig] int NotUsed3();
    [PreserveSig] int SetMasterVolumeLevelScalar(float level, IntPtr eventContext);
    [PreserveSig] int NotUsed5();
    [PreserveSig] int GetMasterVolumeLevelScalar(out float level);
    [PreserveSig] int NotUsed7(); [PreserveSig] int NotUsed8(); [PreserveSig] int NotUsed9();
    [PreserveSig] int NotUsed10();
    [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool muted, IntPtr eventContext);
    [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool muted);
  }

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
  // The launcher's MAX_DRIVES and MAX_ADAPTERS.
  const int MAX_DRIVES = 26;
  const int MAX_ADAPTERS = 32;
  // GetSystemPowerStatus: "no battery" and "unknown" flags, the charging flag, and an unknown percent.
  const byte BATTERY_NONE = 128, BATTERY_UNKNOWN = 255, BATTERY_CHARGING = 8, PERCENT_UNKNOWN = 255;
  const int MAX_BATTERY_MINUTES = 7 * 24 * 60;
  // Core Audio: speakers (eRender), the default console device, any server context, and "no such device".
  const int E_RENDER = 0, E_CONSOLE = 0, CLSCTX_ALL = 23;
  static readonly Guid AudioEndpointVolumeId = new Guid("5CDF2C82-841E-4546-9722-0CF74078229A");
  const string CONTROL_TYPE_PREFIX = "ControlType.";
  // An integrity level at or above this is an administrator's (HIGH_MANDATORY_LEVEL).
  const int HIGH_INTEGRITY = 0x3000;
  // Brightness through WMI: the namespace, and how long Windows may take to apply a change (seconds).
  const string WMI_SCOPE = "root\\wmi";
  const uint BRIGHTNESS_TIMEOUT_S = 1;
  // Dark/light mode: the user's own key, and the broadcast that tells open apps and the taskbar to repaint.
  const string PERSONALIZE = "Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize";
  static readonly IntPtr HWND_BROADCAST = new IntPtr(0xffff);
  const uint WM_SETTINGCHANGE = 0x001A, SMTO_ABORTIFHUNG = 0x0002, BROADCAST_TIMEOUT_MS = 1000;
  // The Recycle Bin's own settings per volume (HKCU), and the policy that turns it off.
  const string BITBUCKET_VOLUMES = "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\BitBucket\\Volume";
  const string EXPLORER_POLICIES = "Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer";
  const long MB = 1024L * 1024L;
  // When a volume's bin size can't be read, an item must be smaller than this to count as fitting (well under the
  // smallest default bin of a drive big enough to hold a user's folders).
  const long FALLBACK_BIN_MB = 1024;
  // A folder with more entries than this is not measured: it is refused rather than guessed to fit.
  const int MAX_RECYCLE_ENTRIES = 20000;
  const uint FO_DELETE = 3;
  // Silent, no "are you sure" (the launcher asked), undo on (the Recycle Bin), no error dialogs; and the warning
  // kept: if Windows would still delete for good rather than recycle, the user is asked first.
  const ushort FOF_SILENT = 0x0004, FOF_NOCONFIRMATION = 0x0010, FOF_ALLOWUNDO = 0x0040, FOF_NOERRORUI = 0x0400, FOF_WANTNUKEWARNING = 0x4000;
  // A file may be copied across drives by a move; a folder can't, and nothing is ever replaced (no replace flag).
  const uint MOVEFILE_COPY_ALLOWED = 0x0002;
  const int ERROR_NOT_SAME_DEVICE = 17, ERROR_FILE_EXISTS = 80, ERROR_ALREADY_EXISTS = 183;
  const uint FILE_ATTRIBUTE_REPARSE_POINT = 0x400, IO_REPARSE_TAG_MOUNT_POINT = 0xA0000003, IO_REPARSE_TAG_SYMLINK = 0xA000000C;
  static readonly IntPtr INVALID_HANDLE_VALUE = new IntPtr(-1);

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
  // Recycling and moving files run on a third thread (single-threaded apartment, as the Shell expects), so a big
  // folder never holds up the window lookups.
  static readonly BlockingCollection<string[]> Files = new BlockingCollection<string[]>();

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
    Thread files = new Thread(FileLoop);
    files.IsBackground = true;
    files.SetApartmentState(ApartmentState.STA);
    files.Start();
    Write("{\"ready\":true}");
    string line;
    while ((line = Console.In.ReadLine()) != null) Handle(line.Split(' '));
    Lookups.CompleteAdding();
    Inputs.CompleteAdding();
    Files.CompleteAdding();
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
      case "focused":
      case "find":
      case "sysinfo":
      case "setvolume":
      case "brightness":
      case "theme":
      case "radio":
      case "smtc":
      case "scan": Lookups.Add(a); return;
      case "type":
      case "keys":
      case "media":
      case "power":
      case "focus": Inputs.Add(a); return;
      case "recycle":
      case "move": Files.Add(a); return;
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
        case "elevated": return Elevated(ids, a);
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
      Write(Guarded(ids, delegate {
        switch (a[1]) {
          case "wins": return Windows(ids);
          case "hit": return Hit(ids, a);
          case "focused": return Focused(ids);
          case "find": return Find(ids, a);
          case "sysinfo": return SysInfo(ids, a);
          case "setvolume": return SetVolume(ids, a);
          case "brightness": return Brightness(ids, a);
          case "theme": return Theme(ids, a);
          case "radio": return Radio(ids, a);
          case "smtc": return Smtc(ids, a);
          default: return Scan(ids, a, cache, wanted);
        }
      }));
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
          case "media": return Media(ids, a);
          case "power": return Power(ids, a);
          default: return Focus(ids, a);
        }
      }));
    }
  }

  static void FileLoop() {
    foreach (string[] a in Files.GetConsumingEnumerable()) {
      string ids = a[0];
      Write(Guarded(ids, delegate {
        switch (a[1]) {
          case "recycle": return Recycle(ids, a);
          default: return Move(ids, a);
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

  // ---------- system facts ----------

  // "sysinfo <topic>": facts about this PC for the launcher's PC agent. Reads only, and only what is listed in the
  // header: drive letters and sizes (no volume labels), the battery, adapter names and whether each is up (no MAC or
  // IP addresses), the speaker volume. Nothing names the user, the PC or its hardware's serial numbers.
  static string SysInfo(string id, string[] a) {
    if (a.Length != 3) return Fail(id, "bad");
    switch (a[2]) {
      case "disk": return OkWith(id, "drives", Drives());
      case "battery": return OkWith(id, "battery", Battery());
      case "network": return OkWith(id, "adapters", Adapters());
      case "volume": return OkWith(id, "volume", Volume());
      default: return Fail(id, "bad");
    }
  }

  static string Drives() {
    StringBuilder list = new StringBuilder();
    int count = 0;
    foreach (DriveInfo d in DriveInfo.GetDrives()) {
      if (count >= MAX_DRIVES) break;
      // Network drives are left out: asking a server for its free space could wait on the network.
      if (d.DriveType != DriveType.Fixed && d.DriveType != DriveType.Removable) continue;
      long total, free;
      try {
        if (!d.IsReady) continue;
        total = d.TotalSize;
        free = d.AvailableFreeSpace;
      } catch (Exception) { continue; }
      if (total < 0 || free < 0 || free > total) continue;
      if (count > 0) list.Append(',');
      list.Append("{\"name\":").Append(Quote(d.Name)).Append(",\"kind\":\"").Append(d.DriveType == DriveType.Fixed ? "fixed" : "removable")
        .Append("\",\"total\":").Append(total.ToString(CultureInfo.InvariantCulture)).Append(",\"free\":").Append(free.ToString(CultureInfo.InvariantCulture)).Append('}');
      count++;
    }
    return "[" + list + "]";
  }

  static string Battery() {
    SYSTEM_POWER_STATUS s;
    if (!GetSystemPowerStatus(out s)) throw new InvalidOperationException();
    bool present = s.BatteryFlag != BATTERY_UNKNOWN && (s.BatteryFlag & BATTERY_NONE) == 0;
    string plugged = s.ACLineStatus == 1 ? "true" : s.ACLineStatus == 0 ? "false" : "null";
    string percent = present && s.BatteryLifePercent != PERCENT_UNKNOWN && s.BatteryLifePercent <= 100 ? s.BatteryLifePercent.ToString(CultureInfo.InvariantCulture) : "null";
    int minutesLeft = s.BatteryLifeTime / 60;
    string minutes = present && s.ACLineStatus == 0 && s.BatteryLifeTime >= 0 && minutesLeft <= MAX_BATTERY_MINUTES ? minutesLeft.ToString(CultureInfo.InvariantCulture) : "null";
    return "{\"present\":" + Bool(present) + ",\"percent\":" + percent + ",\"charging\":" + Bool(present && (s.BatteryFlag & BATTERY_CHARGING) != 0) +
      ",\"plugged\":" + plugged + ",\"minutes\":" + minutes + "}";
  }

  static string Adapters() {
    StringBuilder list = new StringBuilder();
    int count = 0;
    foreach (NetworkInterface n in NetworkInterface.GetAllNetworkInterfaces()) {
      if (count >= MAX_ADAPTERS) break;
      NetworkInterfaceType t = n.NetworkInterfaceType;
      if (t == NetworkInterfaceType.Loopback || t == NetworkInterfaceType.Tunnel) continue;
      string kind = t == NetworkInterfaceType.Wireless80211 ? "wifi" :
        t == NetworkInterfaceType.Ethernet || t == NetworkInterfaceType.GigabitEthernet || t == NetworkInterfaceType.FastEthernetT ||
        t == NetworkInterfaceType.FastEthernetFx || t == NetworkInterfaceType.Ethernet3Megabit ? "ethernet" : "other";
      // The description names the hardware model; it is only checked here, never sent.
      string description = n.Description ?? "";
      bool isVirtual = description.IndexOf("virtual", StringComparison.OrdinalIgnoreCase) >= 0 || description.IndexOf("hyper-v", StringComparison.OrdinalIgnoreCase) >= 0;
      if (count > 0) list.Append(',');
      list.Append("{\"name\":").Append(Quote(n.Name)).Append(",\"kind\":\"").Append(kind).Append("\",\"up\":").Append(Bool(n.OperationalStatus == OperationalStatus.Up))
        .Append(",\"virtual\":").Append(Bool(isVirtual)).Append('}');
      count++;
    }
    return "[" + list + "]";
  }

  // The default speakers' volume and mute, or null when there is no output device.
  static string Volume() {
    IMMDeviceEnumerator devices = (IMMDeviceEnumerator)new MMDeviceEnumerator();
    IMMDevice device = null;
    object endpoint = null;
    try {
      if (devices.GetDefaultAudioEndpoint(E_RENDER, E_CONSOLE, out device) != 0 || device == null) return "null";
      Guid iid = AudioEndpointVolumeId;
      if (device.Activate(ref iid, CLSCTX_ALL, IntPtr.Zero, out endpoint) != 0 || endpoint == null) return "null";
      IAudioEndpointVolume volume = (IAudioEndpointVolume)endpoint;
      float level;
      bool muted;
      if (volume.GetMasterVolumeLevelScalar(out level) != 0 || volume.GetMute(out muted) != 0) throw new InvalidOperationException();
      int percent = Math.Max(0, Math.Min(100, Round(level * 100)));
      return "{\"level\":" + percent.ToString(CultureInfo.InvariantCulture) + ",\"muted\":" + Bool(muted) + "}";
    } finally {
      if (endpoint != null) Marshal.ReleaseComObject(endpoint);
      if (device != null) Marshal.ReleaseComObject(device);
      Marshal.ReleaseComObject(devices);
    }
  }

  // ---------- settings: volume, brightness, dark mode ----------

  // "setvolume <0-100>|- on|off|-": the default speakers' level and/or mute, then the volume read back (null when
  // there is no output device). At least one of the two must change.
  static string SetVolume(string id, string[] a) {
    if (a.Length != 4) return Fail(id, "bad");
    bool setLevel = a[2] != "-";
    int level = setLevel ? Int(a[2]) : 0;
    if (setLevel && (level < 0 || level > 100)) return Fail(id, "bad");
    if (a[3] != "-" && a[3] != "on" && a[3] != "off") return Fail(id, "bad");
    if (!setLevel && a[3] == "-") return Fail(id, "bad");
    IMMDeviceEnumerator devices = (IMMDeviceEnumerator)new MMDeviceEnumerator();
    IMMDevice device = null;
    object endpoint = null;
    try {
      if (devices.GetDefaultAudioEndpoint(E_RENDER, E_CONSOLE, out device) != 0 || device == null) return OkWith(id, "volume", "null");
      Guid iid = AudioEndpointVolumeId;
      if (device.Activate(ref iid, CLSCTX_ALL, IntPtr.Zero, out endpoint) != 0 || endpoint == null) return OkWith(id, "volume", "null");
      IAudioEndpointVolume volume = (IAudioEndpointVolume)endpoint;
      if (setLevel && volume.SetMasterVolumeLevelScalar(level / 100f, IntPtr.Zero) != 0) return Fail(id, "blocked");
      if (a[3] != "-" && volume.SetMute(a[3] == "on", IntPtr.Zero) != 0) return Fail(id, "blocked");
    } finally {
      if (endpoint != null) Marshal.ReleaseComObject(endpoint);
      if (device != null) Marshal.ReleaseComObject(device);
      Marshal.ReleaseComObject(devices);
    }
    return OkWith(id, "volume", Volume());
  }

  // "brightness <0-100>|-": sets (with "-" only reads) the brightness of the screens Windows can dim itself, through
  // WMI (a laptop's own panel), then the level read back. Null where no screen can be dimmed that way: a desktop
  // monitor has its own buttons, and WMI answers "not supported".
  static string Brightness(string id, string[] a) {
    if (a.Length != 3) return Fail(id, "bad");
    bool set = a[2] != "-";
    int level = set ? Int(a[2]) : 0;
    if (set && (level < 0 || level > 100)) return Fail(id, "bad");
    try {
      ManagementScope scope = new ManagementScope(WMI_SCOPE);
      if (set) {
        using (ManagementObjectSearcher search = new ManagementObjectSearcher(scope, new ObjectQuery("SELECT * FROM WmiMonitorBrightnessMethods")))
        using (ManagementObjectCollection all = search.Get()) {
          foreach (ManagementObject m in all) {
            using (m) m.InvokeMethod("WmiSetBrightness", new object[] { BRIGHTNESS_TIMEOUT_S, (byte)level });
          }
        }
      }
      using (ManagementObjectSearcher search = new ManagementObjectSearcher(scope, new ObjectQuery("SELECT CurrentBrightness FROM WmiMonitorBrightness")))
      using (ManagementObjectCollection all = search.Get()) {
        foreach (ManagementObject m in all) {
          using (m) {
            int now = Math.Max(0, Math.Min(100, Convert.ToInt32(m["CurrentBrightness"], CultureInfo.InvariantCulture)));
            return OkWith(id, "brightness", "{\"level\":" + now.ToString(CultureInfo.InvariantCulture) + "}");
          }
        }
      }
    } catch (ManagementException) {
    } catch (COMException) {
    }
    return OkWith(id, "brightness", "null");
  }

  // "theme dark|light|-": sets (with "-" only reads) Windows' dark/light switches for apps and for the system (taskbar,
  // Start), in the user's own Personalize key only; nothing machine-wide and nothing that needs admin. Then tells open
  // windows the setting changed, so they repaint. A missing value reads as light, Windows' own default.
  static string Theme(string id, string[] a) {
    if (a.Length != 3 || (a[2] != "-" && a[2] != "dark" && a[2] != "light")) return Fail(id, "bad");
    bool write = a[2] != "-";
    using (RegistryKey key = Registry.CurrentUser.OpenSubKey(PERSONALIZE, write)) {
      if (key == null) return Fail(id, "blocked");
      if (write) {
        int light = a[2] == "light" ? 1 : 0;
        key.SetValue("AppsUseLightTheme", light, RegistryValueKind.DWord);
        key.SetValue("SystemUsesLightTheme", light, RegistryValueKind.DWord);
      }
      string json = "{\"apps\":" + ModeJson(key.GetValue("AppsUseLightTheme")) + ",\"system\":" + ModeJson(key.GetValue("SystemUsesLightTheme")) + "}";
      if (write) {
        UIntPtr result;
        SendMessageTimeout(HWND_BROADCAST, WM_SETTINGCHANGE, UIntPtr.Zero, "ImmersiveColorSet", SMTO_ABORTIFHUNG, BROADCAST_TIMEOUT_MS, out result);
      }
      return OkWith(id, "theme", json);
    }
  }

  // ---------- WinRT: radios and the media session (issue #35) ----------

  // Windows PowerShell's compiler can't reference WinRT metadata, so the WinRT types are found by name
  // (ContentType=WindowsRuntime, as PowerShell itself does) and called through reflection. Each async call is waited
  // for through System.Runtime.WindowsRuntime's AsTask, never longer than WINRT_TIMEOUT_MS.
  const int WINRT_TIMEOUT_MS = 5000;
  // A radio's state shows a moment after the switch; it is read back for up to this long.
  const int RADIO_SETTLE_MS = 1500;
  const int RADIO_POLL_MS = 100;
  // After a skip, the session shows the new track a moment later.
  const int MEDIA_SETTLE_MS = 400;
  // Types in full here and below (System.Type, System.Reflection.*): this class has its own Type() method (typing),
  // which hides the CLR's Type, and the file's usings stay as they were so no new name can clash with old code.
  static System.Reflection.MethodInfo asTaskOperation;

  static System.Type WinRt(string name, string assembly) {
    System.Type t = System.Type.GetType(name + ", " + assembly + ", ContentType=WindowsRuntime", false);
    if (t == null) throw new NotSupportedException();
    return t;
  }

  // Waits for an IAsyncOperation<result> and answers its result.
  static object Await(object operation, System.Type result) {
    if (operation == null) throw new NotSupportedException();
    if (asTaskOperation == null) {
      System.Reflection.Assembly runtime = System.Reflection.Assembly.Load("System.Runtime.WindowsRuntime, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089");
      foreach (System.Reflection.MethodInfo m in runtime.GetType("System.WindowsRuntimeSystemExtensions", true).GetMethods(System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static)) {
        System.Reflection.ParameterInfo[] p = m.GetParameters();
        if (m.Name == "AsTask" && m.IsGenericMethodDefinition && p.Length == 1 && p[0].ParameterType.Name == "IAsyncOperation`1") { asTaskOperation = m; break; }
      }
      if (asTaskOperation == null) throw new NotSupportedException();
    }
    System.Threading.Tasks.Task task = (System.Threading.Tasks.Task)asTaskOperation.MakeGenericMethod(result).Invoke(null, new object[] { operation });
    if (!task.Wait(WINRT_TIMEOUT_MS)) throw new TimeoutException();
    return task.GetType().GetProperty("Result").GetValue(task, null);
  }

  static object Get(System.Type t, object o, string property) { return t.GetProperty(property).GetValue(o, null); }

  // "radio wifi|bluetooth on|off|-": the PC's first radio of that kind, switched (or with "-" only read), then its
  // state read back: {"on":true|false}, or null when the PC has none. "blocked" when Windows refuses access (radio
  // control is off in Privacy settings) or the switch; a read ("-") asks no access.
  static string Radio(string id, string[] a) {
    if (a.Length != 4 || (a[2] != "wifi" && a[2] != "bluetooth") || (a[3] != "on" && a[3] != "off" && a[3] != "-")) return Fail(id, "bad");
    System.Type radioType = WinRt("Windows.Devices.Radios.Radio", "Windows.System.Devices");
    System.Type accessType = WinRt("Windows.Devices.Radios.RadioAccessStatus", "Windows.System.Devices");
    System.Type stateType = WinRt("Windows.Devices.Radios.RadioState", "Windows.System.Devices");
    // Access is asked only to switch: Windows lets apps list radios and read their state without it.
    if (a[3] != "-" && Await(radioType.GetMethod("RequestAccessAsync").Invoke(null, null), accessType).ToString() != "Allowed") return Fail(id, "blocked");
    System.Type listType = typeof(IReadOnlyList<>).MakeGenericType(radioType);
    System.Collections.IEnumerable radios = (System.Collections.IEnumerable)Await(radioType.GetMethod("GetRadiosAsync").Invoke(null, null), listType);
    string kind = a[2] == "wifi" ? "WiFi" : "Bluetooth";
    foreach (object radio in radios) {
      if (Get(radioType, radio, "Kind").ToString() != kind) continue;
      if (a[3] != "-") {
        string want = a[3] == "on" ? "On" : "Off";
        object asked = Await(radioType.GetMethod("SetStateAsync").Invoke(radio, new object[] { Enum.Parse(stateType, want) }), accessType);
        if (asked.ToString() != "Allowed") return Fail(id, "blocked");
        for (int waited = 0; waited < RADIO_SETTLE_MS && Get(radioType, radio, "State").ToString() != want; waited += RADIO_POLL_MS) Thread.Sleep(RADIO_POLL_MS);
      }
      return OkWith(id, "radio", "{\"on\":" + Bool(Get(radioType, radio, "State").ToString() == "On") + "}");
    }
    return OkWith(id, "radio", "null");
  }

  // "smtc play|pause|next|previous|now": the current media session (GlobalSystemMediaTransportControlsSessionManager),
  // asked to play, pause or skip ("now" only reads), then {"done":bool,"media":{app,title,artist,status}} with the
  // session's own strings Quote()d, or "media":null when no app shares a session.
  static string Smtc(string id, string[] a) {
    if (a.Length != 3) return Fail(id, "bad");
    string method;
    switch (a[2]) {
      case "play": method = "TryPlayAsync"; break;
      case "pause": method = "TryPauseAsync"; break;
      case "next": method = "TrySkipNextAsync"; break;
      case "previous": method = "TrySkipPreviousAsync"; break;
      case "now": method = null; break;
      default: return Fail(id, "bad");
    }
    const string NS = "Windows.Media.Control.";
    const string ASM = "Windows.Media.Control";
    System.Type managerType = WinRt(NS + "GlobalSystemMediaTransportControlsSessionManager", ASM);
    System.Type sessionType = WinRt(NS + "GlobalSystemMediaTransportControlsSession", ASM);
    System.Type propsType = WinRt(NS + "GlobalSystemMediaTransportControlsSessionMediaProperties", ASM);
    System.Type infoType = WinRt(NS + "GlobalSystemMediaTransportControlsSessionPlaybackInfo", ASM);
    object manager = Await(managerType.GetMethod("RequestAsync").Invoke(null, null), managerType);
    object session = managerType.GetMethod("GetCurrentSession").Invoke(manager, null);
    string head = "{\"id\":" + id + ",\"ok\":true,\"done\":";
    if (session == null) return head + "false,\"media\":null}";
    bool done = true;
    if (method != null) {
      done = (bool)Await(sessionType.GetMethod(method).Invoke(session, null), typeof(bool));
      if (done) Thread.Sleep(MEDIA_SETTLE_MS);
    }
    object props = Await(sessionType.GetMethod("TryGetMediaPropertiesAsync").Invoke(session, null), propsType);
    string title = props == null ? "" : (string)Get(propsType, props, "Title");
    string artist = props == null ? "" : (string)Get(propsType, props, "Artist");
    string app = (string)Get(sessionType, session, "SourceAppUserModelId");
    object info = sessionType.GetMethod("GetPlaybackInfo").Invoke(session, null);
    string status = info == null ? "" : Get(infoType, info, "PlaybackStatus").ToString();
    string state = status == "Playing" ? "playing" : status == "Paused" ? "paused" : status == "Stopped" ? "stopped" : "other";
    return head + Bool(done) + ",\"media\":{\"app\":" + Quote(app) + ",\"title\":" + Quote(title, MAX_NAME) + ",\"artist\":" + Quote(artist, MAX_NAME) +
      ",\"status\":\"" + state + "\"}}";
  }

  static string ModeJson(object value) { return value is int && (int)value == 0 ? "\"dark\"" : "\"light\""; }

  // "elevated": whether this helper runs as administrator. It runs with the launcher's own token, so this is the
  // launcher's answer too. A level that can't be read counts as elevated.
  static string Elevated(string id, string[] a) {
    if (a.Length != 2) return Fail(id, "bad");
    bool elevated = ownIntegrity == UNKNOWN_INTEGRITY || ownIntegrity >= HIGH_INTEGRITY;
    return "{\"id\":" + id + ",\"ok\":true,\"elevated\":" + Bool(elevated) + "}";
  }

  // ---------- files: recycle, move ----------

  // A path from the launcher (base64 UTF-8), checked again here: a local absolute path ("C:\..."), no network or
  // device path, no wildcard or alternate stream, no "." or ".." part, no part ending in a dot or a space (Windows
  // drops those), at most MAX_PATH_TEXT characters. Null when it fails any of these.
  static string PathArg(string base64) {
    string p = new UTF8Encoding(false, true).GetString(Convert.FromBase64String(base64));
    if (p.Length < 4 || p.Length > MAX_PATH_TEXT) return null;
    char drive = p[0];
    if (!((drive >= 'A' && drive <= 'Z') || (drive >= 'a' && drive <= 'z')) || p[1] != ':' || p[2] != '\\') return null;
    if (p.IndexOf(':', 2) >= 0) return null;
    foreach (char c in p) {
      if (c < 0x20 || (c >= 0x7F && c <= 0x9F) || c == '*' || c == '?' || c == '"' || c == '<' || c == '>' || c == '|' || c == '/') return null;
    }
    foreach (string part in p.Substring(3).Split('\\')) {
      if (part.Length == 0 || part == "." || part == ".." || part.EndsWith(".", StringComparison.Ordinal) || part.EndsWith(" ", StringComparison.Ordinal)) return null;
    }
    return p;
  }

  // A symbolic link or a junction. Other reparse points (OneDrive's cloud files and folders) are ordinary items here.
  // An item that can't be read counts as a link (fails closed).
  static bool IsLink(string p) {
    WIN32_FIND_DATA data;
    IntPtr find = FindFirstFile(p, out data);
    if (find == INVALID_HANDLE_VALUE) return true;
    FindClose(find);
    return (data.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0 && (data.dwReserved0 == IO_REPARSE_TAG_SYMLINK || data.dwReserved0 == IO_REPARSE_TAG_MOUNT_POINT);
  }

  // "recycle <base64 path>": one existing file or folder to the Recycle Bin through the Shell, so it can be restored.
  // Refused before anything happens: a link or junction ("blocked"); a drive without a Recycle Bin, a bin set to
  // delete at once, or the policy that turns it off ("nobin"); an item bigger than the bin holds or too big to measure
  // ("toobig"). In each of those Windows would delete for good instead of recycling. FOF_WANTNUKEWARNING stays on as
  // the last net: should Windows still decide to delete for good, the user is asked first, and a "no" is "nobin".
  static string Recycle(string id, string[] a) {
    if (a.Length != 3) return Fail(id, "bad");
    string p = PathArg(a[2]);
    if (p == null) return Fail(id, "bad");
    // The drive's bin first (it needs no item, so a missing drive is "nobin"), then the item, then its size.
    long capacity;
    string refused = BinRefusal(p, out capacity);
    if (refused != null) return Fail(id, refused);
    bool folder = Directory.Exists(p);
    if (!folder && !File.Exists(p)) return Fail(id, "gone");
    if (IsLink(p)) return Fail(id, "blocked");
    long size = SizeOf(p, folder);
    if (size < 0 || size >= capacity) return Fail(id, "toobig");
    SHFILEOPSTRUCT op = new SHFILEOPSTRUCT();
    op.wFunc = FO_DELETE;
    // The list of paths ends with an empty one: two nulls.
    op.pFrom = p + "\0\0";
    op.fFlags = (ushort)(FOF_SILENT | FOF_NOCONFIRMATION | FOF_ALLOWUNDO | FOF_NOERRORUI | FOF_WANTNUKEWARNING);
    int result = SHFileOperation(ref op);
    if (op.fAnyOperationsAborted) return Fail(id, "nobin");
    if (result != 0 || File.Exists(p) || Directory.Exists(p)) return Fail(id, "blocked");
    return Ok(id);
  }

  // Bytes in a file, or in everything under a folder (links are not followed, as the Shell recycles the link itself).
  // -1 when a folder holds more than MAX_RECYCLE_ENTRIES entries or part of it can't be read.
  static long SizeOf(string p, bool folder) {
    if (!folder) return new FileInfo(p).Length;
    long total = 0;
    int seen = 0;
    Stack<string> pending = new Stack<string>();
    pending.Push(p);
    try {
      while (pending.Count > 0) {
        foreach (FileSystemInfo item in new DirectoryInfo(pending.Pop()).EnumerateFileSystemInfos()) {
          if (++seen > MAX_RECYCLE_ENTRIES) return -1;
          if ((item.Attributes & FileAttributes.Directory) != 0) {
            if (!IsLink(item.FullName)) pending.Push(item.FullName);
          } else {
            total += ((FileInfo)item).Length;
          }
        }
      }
    } catch (UnauthorizedAccessException) { return -1; }
    catch (IOException) { return -1; }
    return total;
  }

  // Null when the drive of `p` has a Recycle Bin that keeps what it is given, with its size in `capacity` (an item
  // that big or bigger would be deleted for good); otherwise "nobin". A drive that is not there is not fixed: "nobin".
  static string BinRefusal(string p, out long capacity) {
    capacity = FALLBACK_BIN_MB * MB;
    string root = Path.GetPathRoot(p);
    if (new DriveInfo(root).DriveType != DriveType.Fixed) return "nobin";
    SHQUERYRBINFO info = new SHQUERYRBINFO();
    info.cbSize = Marshal.SizeOf(typeof(SHQUERYRBINFO));
    if (SHQueryRecycleBin(root, ref info) != 0) return "nobin";
    if (PolicyOn(Registry.CurrentUser) || PolicyOn(Registry.LocalMachine)) return "nobin";
    StringBuilder volume = new StringBuilder(64);
    if (GetVolumeNameForVolumeMountPoint(root, volume, volume.Capacity)) {
      string name = volume.ToString();
      int open = name.IndexOf('{'), close = name.IndexOf('}');
      if (open >= 0 && close > open) {
        using (RegistryKey key = Registry.CurrentUser.OpenSubKey(BITBUCKET_VOLUMES + "\\" + name.Substring(open, close - open + 1))) {
          if (key != null) {
            object nuke = key.GetValue("NukeOnDelete");
            if (nuke is int && (int)nuke != 0) return "nobin";
            object max = key.GetValue("MaxCapacity");
            if (max is int && (int)max > 0) capacity = (int)max * MB;
          }
        }
      }
    }
    return null;
  }

  // The "don't move files to the Recycle Bin" policy, read only.
  static bool PolicyOn(RegistryKey hive) {
    using (RegistryKey key = hive.OpenSubKey(EXPLORER_POLICIES)) {
      object value = key == null ? null : key.GetValue("NoRecycleFiles");
      return value is int && (int)value != 0;
    }
  }

  // "move <base64 from> <base64 to>": moves or renames one file or folder. Never replaces anything: "exists" when
  // something is already at `to` (checked first, and Windows refuses again at the move itself, since the replace flag
  // is never passed). A new name that differs only in case is the same item on Windows, so that rename is allowed.
  // A folder can't move to another drive ("otherdrive"); a link or junction is refused ("blocked").
  static string Move(string id, string[] a) {
    if (a.Length != 4) return Fail(id, "bad");
    string from = PathArg(a[2]), to = PathArg(a[3]);
    if (from == null || to == null) return Fail(id, "bad");
    bool folder = Directory.Exists(from);
    if (!folder && !File.Exists(from)) return Fail(id, "gone");
    if (IsLink(from)) return Fail(id, "blocked");
    bool caseOnly = String.Equals(from, to, StringComparison.OrdinalIgnoreCase);
    if (!caseOnly && (File.Exists(to) || Directory.Exists(to))) return Fail(id, "exists");
    if (MoveFileEx(from, to, folder ? 0 : MOVEFILE_COPY_ALLOWED)) return Ok(id);
    int error = Marshal.GetLastWin32Error();
    if (error == ERROR_FILE_EXISTS || error == ERROR_ALREADY_EXISTS) return Fail(id, "exists");
    if (error == ERROR_NOT_SAME_DEVICE) return Fail(id, "otherdrive");
    return Fail(id, "blocked");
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

  // What has the keyboard in the front window. Reads only; not read (or outside that window) is "blocked", and the
  // launcher then asks before it presses a key that could activate something.
  static string Focused(string id) {
    IntPtr front = GetAncestor(GetForegroundWindow(), GA_ROOT);
    if (front == IntPtr.Zero) return Fail(id, "blocked");
    try {
      AutomationElement e = AutomationElement.FocusedElement;
      if (e == null || !InRoot(e, front)) return Fail(id, "blocked");
      AutomationElement.AutomationElementInformation info = e.Current;
      if (info.ProcessId == (int)ownerPid || info.ProcessId == (int)ownPid) return Fail(id, "blocked");
      bool textKind = info.ControlType == ControlType.Edit || info.ControlType == ControlType.Document || info.ControlType == ControlType.ComboBox;
      bool editable = false;
      if (textKind) {
        object value;
        editable = e.TryGetCurrentPattern(ValuePattern.Pattern, out value) ? !((ValuePattern)value).Current.IsReadOnly : info.ControlType == ControlType.Edit;
      }
      bool page = info.ControlType == ControlType.Document && !editable;
      string name = info.Name ?? "";
      return "{\"id\":" + id + ",\"ok\":true,\"name\":" + Quote(name, MAX_NAME) + ",\"cut\":" + Bool(name.Length > MAX_NAME) + ",\"editable\":" + Bool(editable) + ",\"page\":" + Bool(page) + "}";
    } catch (Exception) {
      return Fail(id, "blocked");
    }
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
    // A classic console (conhost) drops Unicode packets, so it gets real keys when every character has one.
    bool capsUnknown = false;
    INPUT[] consoleKeys = IsConsole(w) ? ConsoleTyping(w, text, out capsUnknown) : null;
    if (capsUnknown || (consoleKeys != null && ModifierHeld())) return Fail(id, "blocked");
    string refused = Refuse(w, false) ?? InputBlock(w);
    if (refused != null) return Fail(id, refused);
    if (consoleKeys != null) return Send(id, consoleKeys);
    INPUT[] inputs = new INPUT[text.Length * 2];
    for (int k = 0; k < text.Length; k++) {
      inputs[2 * k] = Key(0, text[k], KEYEVENTF_UNICODE);
      inputs[2 * k + 1] = Key(0, text[k], KEYEVENTF_UNICODE | KEYEVENTF_KEYUP);
    }
    return Send(id, inputs);
  }

  // ---------- typing into a classic console ----------
  // conhost (Windows PowerShell 5.1, cmd) mishandles KEYEVENTF_UNICODE input (VK_PACKET; microsoft/terminal#12977),
  // so there each character goes as the real key that types it on the console's own keyboard layout, with Shift
  // around it when needed. All or nothing: if any character has no such key, the whole string goes the Unicode way,
  // so nothing is ever typed twice. Windows Terminal and every other window keep the Unicode path.

  [DllImport("user32.dll")] static extern IntPtr GetKeyboardLayout(uint thread);
  [DllImport("user32.dll", EntryPoint = "VkKeyScanExW", CharSet = CharSet.Unicode)] static extern short VkKeyScanEx(char c, IntPtr layout);
  [DllImport("user32.dll", EntryPoint = "MapVirtualKeyExW")] static extern uint MapVirtualKeyEx(uint code, uint mapType, IntPtr layout);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int ToUnicodeEx(uint vk, uint scan, byte[] state, [Out, MarshalAs(UnmanagedType.LPArray)] char[] text, int size, uint flags, IntPtr layout);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] static extern short GetKeyState(int vk);
  const string CONSOLE_CLASS = "ConsoleWindowClass";
  const ushort VK_SHIFT = 0x10, VK_CONTROL = 0x11, VK_CAPITAL = 0x14, VK_LWIN = 0x5B, VK_RWIN = 0x5C;
  const uint MAPVK_VK_TO_VSC = 0;
  // ToUnicodeEx flag (Windows 10 1607+): only look, leave the keyboard state (a pending dead key) as it is.
  const uint TOUNICODE_KEEP_STATE = 0x4;
  // VkKeyScanEx's high byte: 1 is Shift. Anything else (Ctrl, Alt, AltGr, kana keys) is not typed as keys.
  const int SCAN_SHIFT = 1;
  // In a ConsoleKeys entry: the low byte is the virtual key, this bit says Shift is held around it.
  const int CONSOLE_SHIFT = 0x100;

  static bool IsConsole(IntPtr w) {
    StringBuilder cls = new StringBuilder(64);
    return GetClassName(w, cls, cls.Capacity) > 0 && cls.ToString() == CONSOLE_CLASS;
  }

  // Ctrl, Alt or Win held on the real keyboard would turn the keys into shortcuts; a held Shift would change them
  // ("123" typed as "!@#").
  static bool ModifierHeld() {
    foreach (int vk in new int[] { VK_SHIFT, VK_CONTROL, VK_MENU, VK_LWIN, VK_RWIN })
      if ((GetAsyncKeyState(vk) & 0x8000) != 0) return true;
    return false;
  }

  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint attach, uint to, bool on);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();

  // Caps Lock as the console's own thread sees it. GetKeyState answers for the calling thread's input state, which
  // for this helper can be stale, so the helper shares the console thread's input state just long enough to read it.
  // False when that can't be done: the caller then refuses rather than guess.
  static bool ConsoleCapsLock(uint thread, out bool on) {
    on = false;
    uint own = GetCurrentThreadId();
    if (thread == 0 || thread == own || !AttachThreadInput(own, thread, true)) return false;
    try { on = (GetKeyState(VK_CAPITAL) & 1) != 0; }
    finally { AttachThreadInput(own, thread, false); }
    return true;
  }

  // The real keys for `text` on the console window's layout, or null when some character has none. `capsUnknown`
  // is set when the console's Caps Lock could not be read (nothing may be typed then).
  static INPUT[] ConsoleTyping(IntPtr w, string text, out bool capsUnknown) {
    uint pid;
    uint thread = GetWindowThreadProcessId(w, out pid);
    IntPtr layout = GetKeyboardLayout(thread);
    bool capsLock;
    capsUnknown = !ConsoleCapsLock(thread, out capsLock);
    if (capsUnknown) return null;
    int[] keys = ConsoleKeys(text, c => VkKeyScanEx(c, layout), (vk, shift) => TypedBy(vk, shift, capsLock, layout), capsLock);
    return keys == null ? null : ConsoleInputs(keys, layout);
  }

  // Pure: one entry per character (virtual key | CONSOLE_SHIFT), or null if any character can't be typed as a key.
  // `keyOf` is VkKeyScanEx (low byte the key, high byte the shift state, -1 for none); `typed` says which character
  // a key gives with or without Shift (and the current Caps Lock), '\0' for none or a dead key. A character counts
  // only with no modifier or Shift alone, and only if its key gives back exactly that character. Caps Lock on flips
  // Shift for letters, so "npm" is not typed as "NPM".
  static int[] ConsoleKeys(string text, Func<char, short> keyOf, Func<ushort, bool, char> typed, bool capsLock) {
    int[] keys = new int[text.Length];
    for (int k = 0; k < text.Length; k++) {
      char c = text[k];
      short scan = keyOf(c);
      if (scan == -1) return null;
      int mods = (scan >> 8) & 0xFF;
      if (mods != 0 && mods != SCAN_SHIFT) return null;
      ushort vk = (ushort)(scan & 0xFF);
      bool shift = mods == SCAN_SHIFT;
      if (capsLock && Char.ToUpperInvariant(c) != Char.ToLowerInvariant(c)) shift = !shift;
      if (typed(vk, shift) != c) return null;
      keys[k] = vk | (shift ? CONSOLE_SHIFT : 0);
    }
    return keys;
  }

  // The character one key gives on `layout` with this Shift and Caps Lock state; '\0' for none, several or a dead key.
  static char TypedBy(ushort vk, bool shift, bool capsLock, IntPtr layout) {
    byte[] state = new byte[256];
    if (shift) state[VK_SHIFT] = 0x80;
    if (capsLock) state[VK_CAPITAL] = 0x01;
    char[] buffer = new char[8];
    int n = ToUnicodeEx(vk, MapVirtualKeyEx(vk, MAPVK_VK_TO_VSC, layout), state, buffer, buffer.Length, TOUNICODE_KEEP_STATE, layout);
    return n == 1 ? buffer[0] : '\0';
  }

  // Each key down and up (the same builder Enter uses), with Shift down before and up after a shifted one.
  static INPUT[] ConsoleInputs(int[] keys, IntPtr layout) {
    ushort shiftScan = (ushort)MapVirtualKeyEx(VK_SHIFT, MAPVK_VK_TO_VSC, layout);
    List<INPUT> inputs = new List<INPUT>();
    foreach (int key in keys) {
      ushort vk = (ushort)(key & 0xFF);
      ushort scan = (ushort)MapVirtualKeyEx(vk, MAPVK_VK_TO_VSC, layout);
      bool shift = (key & CONSOLE_SHIFT) != 0;
      if (shift) inputs.Add(Key(VK_SHIFT, shiftScan, 0));
      inputs.Add(Key(vk, scan, 0));
      inputs.Add(Key(vk, scan, KEYEVENTF_KEYUP));
      if (shift) inputs.Add(Key(VK_SHIFT, shiftScan, KEYEVENTF_KEYUP));
    }
    return inputs.ToArray();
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

  // "media <name>": one key from this table, down then up, as the keyboard's own media keys send them.
  static readonly Dictionary<string, ushort> MediaKeys = new Dictionary<string, ushort> {
    { "play_pause", 0xB3 }, { "next", 0xB0 }, { "previous", 0xB1 }, { "mute", 0xAD }
  };

  static string Media(string id, string[] a) {
    if (a.Length != 3 || !MediaKeys.ContainsKey(a[2])) return Fail(id, "bad");
    ushort vk = MediaKeys[a[2]];
    return Send(id, new INPUT[] { Key(vk, 0, KEYEVENTF_EXTENDEDKEY), Key(vk, 0, KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP) });
  }

  [DllImport("user32.dll")] static extern bool LockWorkStation();
  [DllImport("powrprof.dll")] static extern bool SetSuspendState(bool hibernate, bool forceCritical, bool disableWakeEvent);
  // The answer goes out before the PC sleeps: SetSuspendState only returns once the PC wakes again.
  const int SLEEP_AFTER_MS = 500;

  // "power lock|sleep": the session itself. Anything else answers "bad".
  static string Power(string id, string[] a) {
    if (a.Length != 3) return Fail(id, "bad");
    if (a[2] == "lock") return LockWorkStation() ? Ok(id) : Fail(id, "blocked");
    if (a[2] != "sleep") return Fail(id, "bad");
    Thread later = new Thread(delegate () { Thread.Sleep(SLEEP_AFTER_MS); SetSuspendState(false, false, false); });
    later.IsBackground = true;
    later.Start();
    return Ok(id);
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
  // `json` is built here from numbers, fixed words and Quote()d strings only.
  static string OkWith(string id, string key, string json) { return "{\"id\":" + id + ",\"ok\":true,\"" + key + "\":" + json + "}"; }
  static string Fail(string id, string reason) { return "{\"id\":" + id + ",\"ok\":false,\"reason\":\"" + reason + "\"}"; }
  // An exception's type name is an identifier: safe inside JSON quotes, and it carries no user data.
  static string Fail(string id, string reason, string error) { return "{\"id\":" + id + ",\"ok\":false,\"reason\":\"" + reason + "\",\"error\":\"" + error + "\"}"; }
}
'@
[ControlHelper]::Run($OwnerPid)
