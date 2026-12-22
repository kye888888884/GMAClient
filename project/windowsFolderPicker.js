import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

// Windows PowerShell 5.1 uses the legacy WinForms folder tree. Request the
// Explorer dialog directly through the Windows Shell in a short-lived STA.
const picker = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class GmaFolderPicker {
    // Unused slots preserve the native COM method order through GetResult.
    [ComImport, Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IFileDialog {
        [PreserveSig] int Show(IntPtr owner);
        void SetFileTypes();
        void SetFileTypeIndex();
        void GetFileTypeIndex();
        void Advise();
        void Unadvise();
        void SetOptions(uint flags);
        void GetOptions(out uint flags);
        void SetDefaultFolder();
        void SetFolder();
        void GetFolder();
        void GetCurrentSelection();
        void SetFileName();
        void GetFileName();
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel();
        void SetFileNameLabel();
        void GetResult(out IShellItem result);
    }

    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItem {
        void BindToHandler();
        void GetParent();
        void GetDisplayName(uint format, [MarshalAs(UnmanagedType.LPWStr)] out string path);
    }

    public static string Pick() {
        const uint FOS_PICKFOLDERS = 0x20, FOS_FORCEFILESYSTEM = 0x40, FOS_PATHMUSTEXIST = 0x800;
        const uint SIGDN_FILESYSPATH = 0x80058000;
        const int CANCELLED = unchecked((int)0x800704C7);
        var type = Type.GetTypeFromCLSID(new Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7"));
        var dialog = (IFileDialog)Activator.CreateInstance(type);
        IShellItem item = null;
        try {
            uint options;
            dialog.GetOptions(out options);
            dialog.SetOptions(options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST);
            dialog.SetTitle("GMAssistant 폴더 선택");
            int hr = dialog.Show(IntPtr.Zero);
            if (hr == CANCELLED) return null;
            Marshal.ThrowExceptionForHR(hr);
            dialog.GetResult(out item);
            string path;
            item.GetDisplayName(SIGDN_FILESYSPATH, out path);
            return path;
        } finally {
            if (item != null) Marshal.ReleaseComObject(item);
            Marshal.ReleaseComObject(dialog);
        }
    }
}
'@
[Console]::Write([GmaFolderPicker]::Pick())
`;

export async function pickWindowsFolder() {
  const { stdout } = await run("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", Buffer.from(picker, "utf16le").toString("base64")
  ], { windowsHide: true, encoding: "utf8" });
  return stdout;
}
