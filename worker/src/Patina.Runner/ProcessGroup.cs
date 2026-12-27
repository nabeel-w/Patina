using System.Runtime.InteropServices;

namespace Patina.Runner;

internal static partial class ProcessGroup
{
    /// <summary>
    /// Puts this process in a group of its own, before any generated code is loaded, so that the worker can measure and
    /// stop everything the model starts. Windows has no process groups.
    /// </summary>
    public static void Create()
    {
        if (!OperatingSystem.IsWindows())
            _ = setsid();
    }

    [LibraryImport("libc")]
    private static partial int setsid();
}
