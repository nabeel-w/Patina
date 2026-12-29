using Patina.Protocol;
using Xunit;

namespace Patina.Worker.Tests;

// Some of these start other programs, which the sandbox refuses, so they use the unprotected worker. Limits have to
// hold on their own too.
public class LimitTests
{
    private static readonly string Good = Models.WithBuild("return Sphere(lib);");

    [Fact]
    public async Task An_endless_loop_is_stopped_and_the_next_build_works()
    {
        await using var worker = await WorkerProcess.Start();
        await AssertWorks(worker); // The first compile is slow. On a busy computer it used up the 3 s before the model started.
        worker.Limits = worker.Limits with { TimeSeconds = 3 };

        var error = await worker.FailToBuild(Models.WithBuild("Console.WriteLine(\"step 1\"); while (true) { }"));

        Assert.Equal(FailureKind.TimedOut, error.Data!.Kind);
        Assert.StartsWith("step 1", error.Data.Log);
        Assert.Contains("longer than 3 s", error.Message);
        await AssertWorks(worker);
    }

    // The first is .NET's memory. The others are native memory, which only watching the process can catch.
    [Theory]
    [InlineData("var all = new List<byte[]>(); while (true) { var next = new byte[10_000_000]; Array.Fill(next, (byte)1); all.Add(next); }")]
    [InlineData("unsafe_fill: var block = System.Runtime.InteropServices.Marshal.AllocHGlobal(10_000_000); for (var i = 0; i < 10_000_000; i += 1024) System.Runtime.InteropServices.Marshal.WriteByte(block, i, 1); goto unsafe_fill;")]
    [InlineData("var all = new List<Voxels>(); while (true) all.Add(Voxels.voxSphere(lib, Vector3.Zero, 200f));")]
    public async Task A_model_that_uses_too_much_memory_is_stopped_and_the_next_build_works(string body)
    {
        await using var worker = await WorkerProcess.Start(unscreened: true);
        worker.Limits = worker.Limits with { MemoryMb = 512 };

        var error = await worker.FailToBuild(Models.WithBuild(body));

        Assert.Equal(FailureKind.OutOfMemory, error.Data!.Kind);
        Assert.Contains("512 MB", error.Message);
        await AssertWorks(worker);
    }

    /// <summary>Memory that a program could share with others isn't its own, so Windows counts it apart.</summary>
    [Theory]
    [InlineData("")]
    [InlineData("UnmapViewOfFile(place);")] // It stays in use while the program keeps the handle.
    public async Task Shared_memory_counts(string after)
    {
        Assert.SkipUnless(OperatingSystem.IsWindows(), "Uses Windows' own functions.");
        await using var worker = await WorkerProcess.Start(unscreened: true);
        worker.Limits = worker.Limits with { MemoryMb = 512, TimeSeconds = 30 };

        var error = await worker.FailToBuild(Models.WithBuild($$"""
            [System.Runtime.InteropServices.DllImport("kernel32")] static extern nint CreateFileMappingW(nint file, nint a, uint kind, uint high, uint low, nint name);
            [System.Runtime.InteropServices.DllImport("kernel32")] static extern nint MapViewOfFile(nint map, uint access, uint high, uint low, nint size);
            [System.Runtime.InteropServices.DllImport("kernel32")] static extern bool UnmapViewOfFile(nint place);
            for (var used = 0; used < 3000; used += 50)
            {
                var place = MapViewOfFile(CreateFileMappingW(-1, 0, 4, 0, 50 << 20, 0), 2, 0, 0, 0);
                for (var i = 0; i < 50 << 20; i += 4096) System.Runtime.InteropServices.Marshal.WriteByte(place, i, 1);
                {{after}}
                System.Threading.Thread.Sleep(20);
            }
            Console.WriteLine("ESCAPED");
            return Sphere(lib);
            """));

        Assert.Equal(FailureKind.OutOfMemory, error.Data!.Kind);
    }

    /// <summary>Many Linux systems keep temporary files in memory. A deleted one uses it for as long as it is open.</summary>
    [Theory]
    [InlineData("")]
    [InlineData("System.IO.File.Delete(name);")]
    public async Task Files_in_memory_count(string after)
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "Uses a folder that only Linux has.");
        var folder = Path.Combine("/dev/shm", $"patina-test-{Guid.NewGuid():N}");
        await using var worker = await WorkerProcess.Start(unscreened: true);
        worker.OutputFolder = Directory.CreateDirectory(folder).FullName;
        worker.Limits = worker.Limits with { MemoryMb = 512, TimeSeconds = 30 };
        try
        {
            var error = await worker.FailToBuild(Models.WithBuild($$"""
                var open = new List<System.IO.Stream>();
                for (var i = 0; i < 60; i++)
                {
                    var name = "file" + i;
                    var file = System.IO.File.Create(name);
                    file.Write(new byte[20 << 20]);
                    file.Flush();
                    open.Add(file);
                    {{after}}
                    System.Threading.Thread.Sleep(20);
                }
                Console.WriteLine("ESCAPED");
                return Sphere(lib);
                """));

            Assert.Equal(FailureKind.OutOfMemory, error.Data!.Kind);
        }
        finally
        {
            Directory.Delete(folder, recursive: true);
        }
    }

    // The heap limit makes each of these allocations fail long before the process is large enough to be stopped.
    [Theory]
    [InlineData("var a = new byte[600_000_000]; return a[1] == 0 ? null : null;", "line 8")]
    [InlineData("System.Threading.Tasks.Parallel.For(0, 4, i => { GC.KeepAlive(new byte[600_000_000]); }); return null;", "AggregateException")]
    [InlineData("var t = new System.Threading.Thread(() => GC.KeepAlive(new byte[600_000_000])); t.Start(); t.Join(); return null;", "")]
    public async Task Running_out_of_memory_is_recognised_wherever_it_happens(string body, string expected)
    {
        await using var worker = await WorkerProcess.Start(unscreened: true);
        worker.Limits = worker.Limits with { MemoryMb = 512 };

        var error = await worker.FailToBuild(Models.WithBuild(body));

        Assert.Equal(FailureKind.OutOfMemory, error.Data!.Kind);
        Assert.Contains(expected, error.Data.Log ?? "");
    }

    // On Windows such a crash can wait for an answer that never comes. See Crashes.cs in Patina.Runner.
    [Fact]
    public async Task A_crash_on_another_thread_ends_by_the_time_limit()
    {
        await using var worker = await WorkerProcess.Start(unscreened: true);
        await AssertWorks(worker);
        worker.Limits = worker.Limits with { TimeSeconds = 5 };

        var error = await worker.FailToBuild(Models.WithBuild(
            "new System.Threading.Thread(() => Environment.FailFast(\"stop\")).Start(); System.Threading.Thread.Sleep(-1); return null;"));

        Assert.Contains(error.Data!.Kind, new[] { FailureKind.Crashed, FailureKind.TimedOut });
        await AssertWorks(worker);
    }

    [Fact]
    public async Task A_program_that_leaves_the_group_is_still_stopped()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Uses perl.");
        await using var worker = await WorkerProcess.Start(unprotected: true);
        worker.Limits = worker.Limits with { TimeSeconds = 5 };

        var error = await worker.FailToBuild(Models.WithBuild(
            "Console.WriteLine(System.Diagnostics.Process.Start(\"/usr/bin/perl\", [\"-MPOSIX\", \"-e\", \"POSIX::setsid(); sleep 100\"]).Id); while (true) { }"));

        Assert.Equal(FailureKind.TimedOut, error.Data!.Kind);
        await AssertEnded(error.Data.Log!);
    }

    [Fact]
    public async Task Programs_started_by_a_model_are_stopped_with_it()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Uses sleep.");
        await using var worker = await WorkerProcess.Start(unprotected: true);
        const string start = "Console.WriteLine(System.Diagnostics.Process.Start(\"/bin/sleep\", \"100\").Id);";

        var finished = await worker.Build(Models.WithBuild($"{start} return Sphere(lib);"));
        worker.Limits = worker.Limits with { MemoryMb = 512 };
        var stopped = await worker.FailToBuild(Models.WithBuild(
            $"{start} var all = new List<Voxels>(); while (true) all.Add(Voxels.voxSphere(lib, Vector3.Zero, 200f));"));

        await AssertEnded(finished.Log);
        await AssertEnded(stopped.Data!.Log!);
    }

    [Fact]
    public async Task Memory_used_by_a_program_the_model_starts_counts()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Windows measures only the model's own process.");
        await using var worker = await WorkerProcess.Start(unprotected: true);
        worker.Limits = worker.Limits with { MemoryMb = 512, TimeSeconds = 30 };

        var error = await worker.FailToBuild(Models.WithBuild(
            "System.Diagnostics.Process.Start(\"/usr/bin/perl\", [\"-e\", \"$x = 'a' x 1500000000; sleep 100\"]).WaitForExit(); return Sphere(lib);"));

        Assert.Equal(FailureKind.OutOfMemory, error.Data!.Kind);
    }

    [Fact]
    public async Task Too_many_voxels_are_refused_with_a_size_that_fits()
    {
        await using var worker = await WorkerProcess.Start();

        // A 40 mm cube at 0.01 mm is 64,000 million voxels. 4096 MiB allows 8,590 million at half a byte each.
        // At 40 bytes it holds 107.4 million, and the cube root of 64,000 / 107.4 is 8.4, which suggests 0.0842 mm.
        var response = await worker.Ask(Methods.Build, worker.Request(Models.WithBuild("while (true) { }"), 0.01));

        Assert.Equal(FailureKind.TooLarge, response.Error!.Data!.Kind);
        Assert.Contains("64,000 million", response.Error.Message);
        Assert.Contains("8,590 million", response.Error.Message);
        Assert.Contains("0.085 mm or more", response.Error.Message);
    }

    [Theory]
    [InlineData(100, 0.2)] // A solid of this size needs about 1.5 GB, so it must not be refused.
    [InlineData(100, 0.15)]
    [InlineData(194, 0.25)] // The largest solid cube that we built with 4096 MiB. It needed 4085.
    [InlineData(200, 0.125)] // A sphere of this size needed 2493 MiB.
    public void Sizes_that_could_fit_are_allowed(double side, double voxelSizeMm)
    {
        SizeLimit.CheckVoxelCount(new MaxSize(side, side, side), voxelSizeMm, 4096);
    }

    [Theory]
    [InlineData(40, 0.00001)]
    [InlineData(0.5, 0.0001)]
    [InlineData(5000, 1)]
    public void The_suggested_voxel_size_is_always_accepted(double side, double voxelSizeMm)
    {
        var size = new MaxSize(side, side, side);
        var error = Assert.Throws<BuildException>(() => SizeLimit.CheckVoxelCount(size, voxelSizeMm, 4096));

        Assert.Contains($"voxel size is {(decimal)voxelSizeMm} mm", error.Message);
        var suggested = System.Text.RegularExpressions.Regex.Match(error.Message, @"voxel size of ([\d.]+) mm or more").Groups[1].Value;
        SizeLimit.CheckVoxelCount(size, double.Parse(suggested, System.Globalization.CultureInfo.InvariantCulture), 4096);
    }

    [Theory]
    [InlineData(200, 0.25, 0.43)] // At 40 bytes each, 4096 MiB holds 107.4 million voxels, and 200 / 107.4e6^(1/3) is 0.4208.
    [InlineData(40, 0.25, 0.32)] // That would be finer than the size that just failed, so a quarter more is suggested instead.
    public void A_build_that_ran_out_of_memory_is_told_a_larger_voxel_size(double side, double failedMm, double suggestedMm)
    {
        Assert.Equal(FormattableString.Invariant($"{suggestedMm}"), SizeLimit.LargerVoxelSize(new MaxSize(side, side, side), failedMm, 4096));
    }

    [Fact]
    public async Task A_part_larger_than_it_declared_is_refused()
    {
        await using var worker = await WorkerProcess.Start();

        var error = await worker.FailToBuild(Good.Replace("MaxSize(40, 40, 40)", "MaxSize(40, 15, 40)"));

        Assert.Equal(FailureKind.TooLarge, error.Data!.Kind);
        Assert.Contains("larger than the [MaxSize] of 40 × 15 × 40 mm", error.Message);
        Assert.Empty(Directory.GetFileSystemEntries(worker.OutputFolder));
    }

    [Theory]
    [InlineData(0, 4096)]
    [InlineData(1e12, 4096)]
    [InlineData(120, 10)]
    public async Task Limits_that_make_no_sense_are_refused(double timeSeconds, double memoryMb)
    {
        await using var worker = await WorkerProcess.Start();
        worker.Limits = new Limits { TimeSeconds = timeSeconds, MemoryMb = memoryMb };

        Assert.Equal(FailureKind.InvalidParameter, (await worker.FailToBuild(Good)).Data!.Kind);
    }

    private static async Task AssertWorks(WorkerProcess worker)
    {
        worker.Limits = worker.Limits with { TimeSeconds = DefaultLimits.TimeSeconds };
        Assert.True((await worker.Build(Good)).VolumeMm3 > 4000);
    }

    private static async Task AssertEnded(string log)
    {
        var id = int.Parse(log.Trim());
        for (var tries = 0; tries < 50 && IsRunning(id); tries++)
            await Task.Delay(100, TestContext.Current.CancellationToken);
        Assert.False(IsRunning(id));
    }

    private static bool IsRunning(int id)
    {
        try
        {
            using var process = System.Diagnostics.Process.GetProcessById(id);
            return !process.HasExited;
        }
        catch (ArgumentException)
        {
            return false;
        }
    }
}
