using Patina.Protocol;
using Xunit;

namespace Patina.Worker.Tests;

public class LimitTests
{
    private static readonly string Good = Models.WithBuild("return Sphere(lib);");

    [Fact]
    public async Task An_endless_loop_is_stopped_and_the_next_build_works()
    {
        await using var worker = await WorkerProcess.Start();
        worker.Limits = worker.Limits with { TimeSeconds = 3 };

        var error = await worker.FailToBuild(Models.WithBuild("while (true) { }"));

        Assert.Equal(FailureKind.TimedOut, error.Data!.Kind);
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
        await using var worker = await WorkerProcess.Start();
        worker.Limits = worker.Limits with { MemoryMb = 512 };

        var error = await worker.FailToBuild(Models.WithBuild(body));

        Assert.Equal(FailureKind.OutOfMemory, error.Data!.Kind);
        Assert.Contains("512 MB", error.Message);
        await AssertWorks(worker);
    }

    [Fact]
    public async Task Programs_started_by_a_model_are_stopped_with_it()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Uses sleep.");
        await using var worker = await WorkerProcess.Start();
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
        await using var worker = await WorkerProcess.Start();
        worker.Limits = worker.Limits with { MemoryMb = 512, TimeSeconds = 30 };

        var error = await worker.FailToBuild(Models.WithBuild(
            "System.Diagnostics.Process.Start(\"/usr/bin/perl\", [\"-e\", \"$x = 'a' x 1500000000; sleep 100\"]).WaitForExit(); return Sphere(lib);"));

        Assert.Equal(FailureKind.OutOfMemory, error.Data!.Kind);
    }

    [Fact]
    public async Task Too_many_voxels_are_refused_with_a_size_that_fits()
    {
        await using var worker = await WorkerProcess.Start();

        // 40 mm cube at 0.01 mm is 64,000 million voxels. 4096 MiB at 40 bytes each is 107 million.
        // The cube root of 64,000 / 107.4 is 8.4, so the smallest size that fits is 0.0842 mm.
        var response = await worker.Ask(Methods.Build, worker.Request(Models.WithBuild("while (true) { }"), 0.01));

        Assert.Equal(FailureKind.TooLarge, response.Error!.Data!.Kind);
        Assert.Contains("64,000 million", response.Error.Message);
        Assert.Contains("107 million", response.Error.Message);
        Assert.Contains("0.085 mm or more", response.Error.Message);
        SizeLimit.CheckVoxelCount(new MaxSize(40, 40, 40), 0.085, 4096);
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
