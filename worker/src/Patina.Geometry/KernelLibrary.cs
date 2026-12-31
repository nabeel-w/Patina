using System.Runtime.CompilerServices;
using PicoGK;

namespace Patina.Geometry;

/// <summary>
/// Opens PicoGK's library without its own memory timer. Every 10 s that timer counts the memory of all shapes on another
/// thread, also of one that is being changed, and now and then that ended the process (#230). The timer is there because
/// .NET doesn't see the memory of shapes, and so hardly ever frees those that nobody uses. This tells .NET about the memory
/// of the whole process instead, without touching a shape. patina-runner compiles this file too, so that models can't
/// reach it.
/// </summary>
internal static class KernelLibrary
{
    private static readonly TimeSpan Interval = TimeSpan.FromSeconds(2);
    private static readonly Lock Telling = new();
    private static readonly Timer Watch = new(_ => Tell());
    private static long _told;

    /// <summary>Use this instead of a new Library.</summary>
    public static Library Open(float voxelSizeMm)
    {
        var library = new Library(voxelSizeMm);
        // Long before it goes off for the first time.
        TimerOf(library).Dispose();
        Watch.Change(Interval, Interval);
        return library;
    }

    private static void Tell()
    {
        lock (Telling)
        {
            var own = Math.Max(GC.GetTotalMemory(false), GC.GetGCMemoryInfo().TotalCommittedBytes);
            var more = Math.Max(0, Environment.WorkingSet - own) - _told;
            if (more > 0)
                GC.AddMemoryPressure(more);
            else if (more < 0)
                GC.RemoveMemoryPressure(-more);
            _told += more;
        }
    }

    // Fails at once if another version of PicoGK has no such timer.
    [UnsafeAccessor(UnsafeAccessorKind.Field, Name = "m_oTimerMemCheck")]
    private static extern ref Timer TimerOf(Library library);
}
