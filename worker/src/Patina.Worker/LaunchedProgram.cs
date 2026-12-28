using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;

namespace Patina.Worker;

/// <summary>
/// The program that patina-sandbox started on Windows. On the other systems the launcher becomes the program. Windows has no
/// way to do that, so the launcher waits beside it, and the limits have to look at the program instead.
/// </summary>
internal sealed partial class LaunchedProgram(Process launcher, string fileName) : IDisposable
{
    // Long enough for the launcher to prepare the sandbox and to clean up after it.
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(5);

    private readonly Lock _lock = new();
    private Process? _found;

    /// <summary>In bytes. 0 until the program has started.</summary>
    public long Memory() => Find() is { } program ? ProcessMemory.Used(program) : 0;

    /// <summary>
    /// Stops the program but not the launcher, which then ends by itself and takes away the permissions it gave. If that takes
    /// too long, the launcher is stopped too, and Windows ends the program with it.
    /// </summary>
    public void Kill()
    {
        for (var clock = Stopwatch.StartNew(); clock.Elapsed < Patience; Thread.Sleep(5))
        {
            if (launcher.HasExited)
                return;
            if (Find() is not { } program)
                continue;
            try
            {
                program.Kill();
            }
            catch (Exception error) when (error is InvalidOperationException or Win32Exception)
            {
                // It has already ended, or is about to.
            }
        }
        launcher.Kill(entireProcessTree: true);
    }

    public void Dispose() => _found?.Dispose();

    // The sandbox doesn't let the program start others, so there is at most one. Windows also starts one of its own for the
    // launcher, conhost.exe, so the name matters.
    private unsafe Process? Find()
    {
        lock (_lock)
        {
            if (_found is not null)
                return _found;
            using var list = CreateToolhelp32Snapshot(ProcessesOnly, 0);
            var entry = new Entry { Size = (uint)sizeof(Entry) }; // Marshal.SizeOf counts a character as one byte.
            // Never ignored: without the program there would be no memory limit.
            if (!Process32FirstW(list, ref entry))
                throw new Win32Exception();
            do
            {
                if (entry.Parent != launcher.Id || !fileName.Equals(new string(entry.File), StringComparison.OrdinalIgnoreCase))
                    continue;
                try
                {
                    var process = Process.GetProcessById((int)entry.Id);
                    // Windows gives the number of a process that has ended to another one, also when that was the parent.
                    if (process.StartTime >= launcher.StartTime)
                        return _found = process;
                    process.Dispose();
                }
                catch (Exception error) when (error is ArgumentException or InvalidOperationException or Win32Exception)
                {
                    // It has just ended.
                }
            } while (Process32NextW(list, ref entry));
            return null;
        }
    }

    private const uint ProcessesOnly = 2;

    // PROCESSENTRY32W, from tlhelp32.h.
    [StructLayout(LayoutKind.Sequential)]
    private unsafe struct Entry
    {
        public uint Size;
        public uint Usage;
        public uint Id;
        public nuint Heap;
        public uint Module;
        public uint Threads;
        public uint Parent;
        public int Priority;
        public uint Flags;
        public fixed char File[260];
    }

    [LibraryImport("kernel32")]
    private static partial Microsoft.Win32.SafeHandles.SafeFileHandle CreateToolhelp32Snapshot(uint what, uint process);

    [LibraryImport("kernel32", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool Process32FirstW(SafeHandle list, ref Entry entry);

    [LibraryImport("kernel32")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool Process32NextW(SafeHandle list, ref Entry entry);
}
