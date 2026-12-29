using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;

namespace Patina.Worker;

/// <summary>Reads how much memory a process and everything it started are using.</summary>
internal static partial class ProcessMemory
{
    /// <summary>
    /// In bytes. On macOS and Linux this covers the process group that patina-runner creates for itself. On Linux it also
    /// covers whatever the process started, because the sandbox's launcher stays the parent of the program. On Windows it
    /// covers only the process itself.
    /// </summary>
    public static long Used(Process process)
    {
        try
        {
            if (OperatingSystem.IsMacOS())
                return Group(process.Id).Append(process.Id).Distinct().Sum(Footprint);
            if (OperatingSystem.IsLinux())
                return LinuxFamily(process.Id).Sum(LinuxUsed);
            return WindowsUsed(process);
        }
        catch (Exception error) when (error is InvalidOperationException or IOException or UnauthorizedAccessException)
        {
            return 0; // It has just ended.
        }
    }

    /// <summary>
    /// Its own memory, and memory that it could share with others, which counts apart. Without that, a model could fill the
    /// computer with it.
    /// </summary>
    private static unsafe long WindowsUsed(Process process)
    {
        var counters = new Counters { Size = (uint)sizeof(Counters) };
        if (K32GetProcessMemoryInfo(process.SafeHandle, ref counters, counters.Size))
            return (long)(counters.Private + counters.Shared);
        // Before version 22H2, Windows doesn't know the last two. What is in memory now includes the shared part.
        counters.Size -= 2 * sizeof(ulong);
        if (K32GetProcessMemoryInfo(process.SafeHandle, ref counters, counters.Size))
            return (long)Math.Max(counters.Private, counters.InMemory);
        var problem = new Win32Exception();
        return process.HasExited ? 0 : throw problem;
    }

    // PROCESS_MEMORY_COUNTERS_EX2, from psapi.h.
    [StructLayout(LayoutKind.Sequential)]
    private struct Counters
    {
        public uint Size;
        public uint Faults;
        public nuint PeakInMemory;
        public nuint InMemory;
        public nuint PeakPagedPool;
        public nuint PagedPool;
        public nuint PeakOtherPool;
        public nuint OtherPool;
        public nuint PageFile;
        public nuint PeakPageFile;
        public nuint Private;
        public nuint PrivateInMemory;
        public ulong Shared;
    }

    [LibraryImport("kernel32", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool K32GetProcessMemoryInfo(SafeHandle process, ref Counters counters, uint size);

    private const int BytesPerId = sizeof(int);

    private static unsafe int[] Group(int group)
    {
        var ids = stackalloc int[1024];
        var count = proc_listpgrppids(group, ids, 1024 * BytesPerId);
        return new Span<int>(ids, Math.Clamp(count, 0, 1024)).ToArray();
    }

    // The footprint is what Activity Monitor shows. Unlike resident memory, it includes memory that was compressed.
    private static unsafe long Footprint(int id)
    {
        const int footprintOffset = 72; // ri_phys_footprint in struct rusage_info_v0, from sys/resource.h.
        var info = stackalloc byte[512];
        return proc_pid_rusage(id, 0, info) == 0 ? *(long*)(info + footprintOffset) : 0;
    }

    /// <summary>The process, its group, and everything that they started.</summary>
    private static HashSet<int> LinuxFamily(int id)
    {
        var all = LinuxProcesses().ToList();
        var family = all.Where(it => it.Group == id).Select(it => it.Id).Append(id).ToHashSet();
        int before;
        do
        {
            before = family.Count;
            family.UnionWith(all.Where(it => family.Contains(it.Parent)).Select(it => it.Id).ToList());
        } while (family.Count > before);
        return family;
    }

    private static IEnumerable<(int Id, int Parent, int Group)> LinuxProcesses()
    {
        foreach (var folder in Directory.EnumerateDirectories("/proc"))
        {
            if (!int.TryParse(Path.GetFileName(folder), out var id))
                continue;
            string stat;
            try
            {
                stat = File.ReadAllText($"{folder}/stat");
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                continue; // It has just ended.
            }
            // "id (name) state parent group ...". The name can contain spaces and brackets.
            var fields = stat[(stat.LastIndexOf(')') + 2)..].Split(' ');
            yield return (id, int.Parse(fields[1]), int.Parse(fields[2]));
        }
    }

    private static readonly string[] LinuxKinds = ["VmRSS:", "VmSwap:", "HugetlbPages:", "VmPTE:"];

    // Linux counts large pages apart, and also what it needs itself to find the memory.
    private static long LinuxUsed(int id)
    {
        try
        {
            return File.ReadLines($"/proc/{id}/status")
                .Where(line => LinuxKinds.Any(line.StartsWith))
                .Sum(line => long.Parse(line.Split(':')[1].Replace("kB", "").Trim()) * 1024);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            return 0; // It has just ended.
        }
    }

    [LibraryImport("libSystem")]
    private static unsafe partial int proc_listpgrppids(int group, int* buffer, int size);

    [LibraryImport("libSystem")]
    private static unsafe partial int proc_pid_rusage(int id, int flavour, byte* buffer);
}
