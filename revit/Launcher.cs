using System;
using System.Diagnostics;
using System.IO;
using System.Threading;

// Registered with one fixed year per protocol. No URI, path or model is
// accepted from the browser or passed to Revit.
internal static class Launcher
{
    static int Main(string[] args)
    {
        if (args.Length != 1 || (args[0] != "2021" && args[0] != "2024" && args[0] != "2027")) return 1;
        string exe = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            "Autodesk", "Revit " + args[0], "Revit.exe");
        if (!File.Exists(exe)) return 2;
        bool primary;
        using (var mutex = new Mutex(true, @"Local\MglReviewLaunch" + args[0], out primary))
        {
            if (!primary) return 0;
            foreach (var process in Process.GetProcessesByName("Revit"))
            {
                using (process)
                {
                    try
                    {
                        if (String.Equals(process.MainModule.FileName, exe, StringComparison.OrdinalIgnoreCase)) return 0;
                    }
                    catch (InvalidOperationException) { return 0; }
                    catch (System.ComponentModel.Win32Exception) { return 0; }
                }
            }
            using (var process = Process.Start(new ProcessStartInfo(exe) {
                UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(exe)
            })) { return process == null ? 3 : 0; }
        }
    }
}
