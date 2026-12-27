using System.Diagnostics;
using System.Runtime.InteropServices;

namespace Patina.Worker;

/// <summary>Reads how much memory a process and everything it started are using.</summary>
internal static partial class ProcessMemory
{
    /// <summary>
    /// In bytes. On macOS and Linux this covers the process group that patina-runner creates for itself. On Windows it
    /// covers only the process itself.
    /// </summary>
    public static long Used(Process process)
    {
        try
        {
            if (OperatingSystem.IsMacOS())
                return Group(process.Id).Append(process.Id).Distinct().Sum(Footprint);
            if (OperatingSystem.IsLinux())
                return LinuxGroup(process.Id).Append(process.Id).Distinct().Sum(LinuxUsed);
            process.Refresh();
            return process.PrivateMemorySize64;
        }
        catch (Exception error) when (error is InvalidOperationException or IOException or UnauthorizedAccessException)
        {
            return 0; // It has just ended.
        }
    }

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

    private static IEnumerable<int> LinuxGroup(int group)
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
            if (stat[(stat.LastIndexOf(')') + 2)..].Split(' ')[2] == group.ToString())
                yield return id;
        }
    }

    private static long LinuxUsed(int id)
    {
        try
        {
            return File.ReadLines($"/proc/{id}/status")
                .Where(line => line.StartsWith("VmRSS:") || line.StartsWith("VmSwap:"))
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
