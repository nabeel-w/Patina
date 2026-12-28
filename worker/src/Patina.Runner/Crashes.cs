using System.Runtime.InteropServices;

namespace Patina.Runner;

internal static partial class Crashes
{
    /// <summary>
    /// When .NET ends a program abruptly, as after a stack overflow, Windows' crash reporter is out of reach in the sandbox.
    /// Windows then asks what to do in a message box, and the program waits for an answer. On a server nobody gives one. This
    /// turns that off for the thread that builds the part. Windows ignores the same setting for the whole program here, so a
    /// crash on a thread that the model starts itself can still wait, until the time limit at the latest.
    /// </summary>
    public static void EndAtOnce()
    {
        const uint noBoxes = 0x1 | 0x2; // SEM_FAILCRITICALERRORS and SEM_NOGPFAULTERRORBOX, from errhandlingapi.h.
        if (OperatingSystem.IsWindows())
            _ = SetThreadErrorMode(noBoxes, 0);
    }

    [LibraryImport("kernel32")]
    private static partial int SetThreadErrorMode(uint mode, nint before);
}
