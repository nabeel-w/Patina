using System.Reflection;
using Patina.Geometry;
using PicoGK;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>PicoGK's memory timer reads shapes while others change them, which ended 6 of 186 repeated builds in CI (#230).</summary>
[Collection(typeof(UsesPicoGKDirectly))]
public sealed class KernelLibraryTests
{
    [Fact]
    public void PicoGK_never_counts_memory_on_its_own_timer()
    {
        using (var usual = new Library(1))
            Assert.True(TimerOf(usual).Change(Timeout.Infinite, Timeout.Infinite)); // It is there, and could still go off.
        using var library = KernelLibrary.Open(1);
        Assert.False(TimerOf(library).Change(Timeout.Infinite, Timeout.Infinite)); // It can't be started again.
    }

    [Fact]
    public async Task A_model_runs_without_that_timer_and_its_memory_can_be_read_in_the_sandbox()
    {
        await using var worker = await WorkerProcess.Start(unscreened: true);

        // Long enough for Patina to read the memory, which it does every 2 s.
        var result = await worker.Build(Models.WithBuild("""
            var timer = (System.Threading.Timer)typeof(Library).GetField("m_oTimerMemCheck", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic).GetValue(lib);
            Console.WriteLine(timer.Change(-1, -1));
            System.Threading.Thread.Sleep(3000);
            Console.WriteLine(Environment.WorkingSet > 10_000_000);
            return Sphere(lib);
            """));

        Assert.Equal(["False", "True"], result.Log.Split('\n', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries));
    }

    private static Timer TimerOf(Library library) =>
        (Timer)typeof(Library).GetField("m_oTimerMemCheck", BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(library)!;
}
