using System.Runtime.InteropServices;

namespace Patina.Runner;

internal static partial class ProcessGroup
{
    private static bool s_created;

    /// <summary>
    /// Puts this process in a group of its own, before any generated code is loaded, so that the worker can measure and
    /// stop everything the model starts. Windows has no process groups.
    /// </summary>
    public static void Create()
    {
        if (!OperatingSystem.IsWindows())
            s_created = setsid() >= 0;
    }

    /// <summary>Ends this process and everything the model started.</summary>
    public static void Stop(int exitCode)
    {
        const int sigkill = 9;
        if (s_created)
            _ = kill(0, sigkill); // 0 means our own group.
        Environment.Exit(exitCode);
    }

    [LibraryImport("libc")]
    private static partial int setsid();

    [LibraryImport("libc")]
    private static partial int kill(int id, int signal);
}
