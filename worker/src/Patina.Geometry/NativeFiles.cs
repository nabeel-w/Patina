using System.Runtime.InteropServices;

namespace Patina.Geometry;

/// <summary>
/// The files that PicoGK's native library needs on Windows, which a packaged Patina keeps beside it. Windows looks for
/// them by itself, but the first time after installing it often doesn't find them there, and the build fails
/// (docs/architecture.md, "The worker's folder"). A file that is already loaded isn't looked for. patina-runner compiles
/// this file too, so that models can't reach it.
/// </summary>
internal static class NativeFiles
{
    /// <summary>In an order in which each needs only the ones before it.</summary>
    private static readonly string[] Names = ["vcruntime140.dll", "vcruntime140_1.dll", "msvcp140.dll", "tbb12.dll"];

    /// <summary>Call this before anything of PicoGK. A file that isn't there is left to Windows, as in a checkout.</summary>
    public static void Load()
    {
        if (!OperatingSystem.IsWindows())
            return;
        var folder = Path.Combine(AppContext.BaseDirectory, "runtimes", "win-x64", "native");
        foreach (var path in Names.Select(it => Path.Combine(folder, it)).Where(File.Exists))
            NativeLibrary.Load(path);
    }
}
