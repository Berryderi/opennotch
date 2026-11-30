# Prints the desktop icons as JSON: each item's name, full path and image centre in screen physical
# pixels. Read-only: asks the desktop's shell view (IFolderView, the documented API) for each item's
# position and name. Nothing is written into Explorer's memory (no VirtualAllocEx/WriteProcessMemory);
# that older approach (icons.ps1) got blocked on this PC, most likely by antivirus.
# Node reads stdout as UTF-8; without this powershell.exe writes in the console's code page, so a name
# with a registered sign (U+00AE) comes back with an "r" and its path no longer opens (as startApps.ts).
# This file stays ASCII: Windows PowerShell reads a script without a BOM in the ANSI code page.
[Console]::OutputEncoding = [Text.Encoding]::UTF8
# A throw inside the reader must fail the script (non-zero exit), not print nothing and exit 0: an
# empty result would pass for a desktop without icons.
$ErrorActionPreference = "Stop"
Add-Type @'
using System; using System.Runtime.InteropServices; using System.Text; using System.Collections.Generic;

[ComImport, Guid("85CB6900-4D95-11CF-960C-0080C7F4EE85"), InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
public interface IShellWindows {
  [DispId(0x60020001)] object Item(object index);
  [DispId(0x60020008)] object FindWindowSW(ref object loc, ref object root, int swClass, out int hwnd, int options);
}
[ComImport, Guid("6D5140C1-7436-11CE-8034-00AA006009FA"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IServiceProvider { [PreserveSig] int QueryService(ref Guid sid, ref Guid iid, out IntPtr obj); }
[ComImport, Guid("000214E2-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IShellBrowser {
  void GetWindow(out IntPtr h); void ContextSensitiveHelp(bool f); void InsertMenusSB(IntPtr a, IntPtr b);
  void SetMenuSB(IntPtr a, IntPtr b, IntPtr c); void RemoveMenusSB(IntPtr a); void SetStatusTextSB(IntPtr a);
  void EnableModelessSB(bool f); void TranslateAcceleratorSB(IntPtr a, short b); void BrowseObject(IntPtr a, uint b);
  void GetViewStateStream(uint a, out IntPtr b); void GetControlWindow(uint a, out IntPtr b);
  void SendControlMsg(uint a, uint b, IntPtr c, IntPtr d, out IntPtr e);
  void QueryActiveShellView([MarshalAs(UnmanagedType.IUnknown)] out object view);
}
[ComImport, Guid("cde725b0-ccc9-4519-917e-325d72fab4ce"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IFolderView {
  void GetCurrentViewMode(out uint m); void SetCurrentViewMode(uint m);
  void GetFolder(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object folder);
  void Item(int i, out IntPtr pidl); void ItemCount(uint flags, out int n);
  void Items(uint flags, ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object items);
  void GetSelectionMarkedItem(out int i); void GetFocusedItem(out int i);
  void GetItemPosition(IntPtr pidl, out POINT pt); void GetSpacing(ref POINT pt); void GetDefaultSpacing(out POINT pt);
}
[ComImport, Guid("000214E6-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IShellFolder {
  void ParseDisplayName(IntPtr a, IntPtr b, [MarshalAs(UnmanagedType.LPWStr)] string c, out uint d, out IntPtr e, ref uint f);
  void EnumObjects(IntPtr a, uint b, out IntPtr c); void BindToObject(IntPtr a, IntPtr b, ref Guid c, out IntPtr d);
  void BindToStorage(IntPtr a, IntPtr b, ref Guid c, out IntPtr d); [PreserveSig] int CompareIDs(IntPtr a, IntPtr b, IntPtr c);
  void CreateViewObject(IntPtr a, ref Guid b, out IntPtr c); void GetAttributesOf(uint a, IntPtr b, ref uint c);
  void GetUIObjectOf(IntPtr a, uint b, IntPtr c, ref Guid d, IntPtr e, out IntPtr f);
  void GetDisplayNameOf(IntPtr pidl, uint flags, IntPtr strret);
}
[StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }

public static class DeskIcons {
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr p, IntPtr c, string cls, string name);
  [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h, int m, IntPtr w, IntPtr l);
  delegate bool EnumWindowsProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder cls, int n);
  [DllImport("shlwapi.dll", CharSet=CharSet.Unicode)] static extern int StrRetToBuf(IntPtr strret, IntPtr pidl, StringBuilder buf, int n);
  [DllImport("ole32.dll")] static extern void CoTaskMemFree(IntPtr p);
  const int SWC_DESKTOP = 8, SWFO_NEEDDISPATCH = 1, SVGIO_ALLVIEW = 2, SHGDN_NORMAL = 0, SHGDN_FORPARSING = 0x8000, LVM_GETITEMSPACING = 0x1033;
  const int STRRET_BYTES = 272, MAX_PATH = 260, DEFAULT_ICON_PX = 48;
  // Longer than any window class name the desktop search compares against.
  const int CLASS_NAME_CHARS = 64;
  // Paths past MAX_PATH exist (long folder names under OneDrive); a cut-off path would not open.
  const int MAX_LONG_PATH = 32768;
  // Measured 2026-09-26 against the list view's own icon rectangle (LVIR_ICON) on all 54 icons.
  const int ICON_TOP_MARGIN_PX = 5;

  // Paths and names can hold characters JSON requires escaped; System.Web isn't loaded here, so this
  // is deliberately minimal (backslash, quote, the named escapes, and other control characters).
  static string JsonEscape(string s) {
    var sb = new StringBuilder(s.Length);
    foreach (char c in s) {
      switch (c) {
        case '\\': sb.Append("\\\\"); break;
        case '"': sb.Append("\\\""); break;
        case '\b': sb.Append("\\b"); break;
        case '\f': sb.Append("\\f"); break;
        case '\n': sb.Append("\\n"); break;
        case '\r': sb.Append("\\r"); break;
        case '\t': sb.Append("\\t"); break;
        default:
          if (c < ' ') sb.Append("\\u").Append(((int)c).ToString("x4"));
          else sb.Append(c);
          break;
      }
    }
    return sb.ToString();
  }

  // The list view inside a top-level window's SHELLDLL_DefView, or zero.
  static IntPtr ListViewUnder(IntPtr top) {
    if (top == IntPtr.Zero) return IntPtr.Zero;
    IntPtr view = FindWindowEx(top, IntPtr.Zero, "SHELLDLL_DefView", null);
    return view == IntPtr.Zero ? IntPtr.Zero : FindWindowEx(view, IntPtr.Zero, "SysListView32", null);
  }

  // The desktop's list view: usually under Progman, but under a WorkerW with a wallpaper slideshow
  // (and after "Show desktop" on some builds). Only finds windows; nothing is written to Explorer.
  static IntPtr DesktopListView() {
    IntPtr lv = ListViewUnder(FindWindowEx(IntPtr.Zero, IntPtr.Zero, "Progman", null));
    if (lv != IntPtr.Zero) return lv;
    EnumWindows((h, l) => {
      var cls = new StringBuilder(CLASS_NAME_CHARS);
      GetClassName(h, cls, cls.Capacity);
      if (cls.ToString() == "WorkerW") lv = ListViewUnder(h);
      return lv == IntPtr.Zero; // false stops the enumeration
    }, IntPtr.Zero);
    // Without it every icon would get width 0 and positions off by the view's screen origin, so the
    // wrong icon would be highlighted and opened: fail instead.
    if (lv == IntPtr.Zero) throw new InvalidOperationException("desktop list view not found");
    return lv;
  }

  public static List<string> Read() {
    SetProcessDPIAware(); // physical pixels, whatever the display scaling
    var sw = (IShellWindows)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("9BA05972-F6A8-11CF-A442-00A0C90A8F39")));
    object loc = new VariantWrapper(null), root = new VariantWrapper(null); int hwnd;
    var disp = sw.FindWindowSW(ref loc, ref root, SWC_DESKTOP, out hwnd, SWFO_NEEDDISPATCH);
    var sp = (IServiceProvider)disp;
    Guid sidTop = new Guid("4C96BE40-915C-11CF-99D3-00AA004AE837"), iidBrowser = typeof(IShellBrowser).GUID;
    IntPtr pb; Marshal.ThrowExceptionForHR(sp.QueryService(ref sidTop, ref iidBrowser, out pb));
    var browser = (IShellBrowser)Marshal.GetObjectForIUnknown(pb); Marshal.Release(pb);
    object view; browser.QueryActiveShellView(out view);
    var fv = (IFolderView)view;
    Guid iidFolder = typeof(IShellFolder).GUID; object f; fv.GetFolder(ref iidFolder, out f);
    var folder = (IShellFolder)f;

    // GetItemPosition is the icon image's top-left in the desktop list view's client area, which spans
    // every monitor. The image is IconSize square, a few pixels below the cell's top edge.
    IntPtr lv = DesktopListView();
    int cellW = (int)SendMessage(lv, LVM_GETITEMSPACING, IntPtr.Zero, IntPtr.Zero) & 0xFFFF;
    int icon = Convert.ToInt32(Microsoft.Win32.Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\Shell\Bags\1\Desktop", "IconSize", DEFAULT_ICON_PX) ?? DEFAULT_ICON_PX);
    POINT o = new POINT(); ClientToScreen(lv, ref o);

    var rows = new List<string>(); int n; fv.ItemCount(SVGIO_ALLVIEW, out n);
    IntPtr strret = Marshal.AllocCoTaskMem(STRRET_BYTES);
    for (int i = 0; i < n; i++) {
      IntPtr pidl; fv.Item(i, out pidl);
      POINT p; fv.GetItemPosition(pidl, out p);
      folder.GetDisplayNameOf(pidl, SHGDN_NORMAL, strret);
      var nameSb = new StringBuilder(MAX_PATH); StrRetToBuf(strret, pidl, nameSb, nameSb.Capacity);
      folder.GetDisplayNameOf(pidl, SHGDN_FORPARSING, strret);
      var pathSb = new StringBuilder(MAX_LONG_PATH); StrRetToBuf(strret, pidl, pathSb, pathSb.Capacity);
      CoTaskMemFree(pidl);
      int cx = o.X + p.X + icon / 2, cy = o.Y + p.Y + icon / 2 + ICON_TOP_MARGIN_PX;
      rows.Add(String.Format("{{\"name\":\"{0}\",\"path\":\"{1}\",\"x\":{2},\"y\":{3},\"w\":{4},\"h\":{5}}}",
        JsonEscape(nameSb.ToString()), JsonEscape(pathSb.ToString()), cx, cy, cellW, icon));
    }
    Marshal.FreeCoTaskMem(strret);
    return rows;
  }
}
'@
"[" + ([DeskIcons]::Read() -join ",") + "]"
