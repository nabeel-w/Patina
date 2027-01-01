using System.Buffers.Binary;
using System.Text.Json;
using Patina.Protocol;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>Comparing a scan through a real worker (#270). Patina.Scan has the known answers.</summary>
public sealed class ScanWorkTests
{
    private static CompareScanParams Ask(WorkerProcess worker, string stl, string scan) => new()
    {
        StlPath = stl,
        ScanPath = scan,
        OutputFolder = Directory.CreateDirectory(Path.Combine(worker.OutputFolder, "scan")).FullName,
        Limits = worker.Limits,
    };

    [Fact]
    public async Task A_real_part_moved_somewhere_else_is_the_same()
    {
        await using var worker = await WorkerProcess.Start();
        var built = await worker.Build(Models.WithBuild("return Sphere(lib);"));
        var bytes = await File.ReadAllBytesAsync(built.StlPath, TestContext.Current.CancellationToken);
        var count = BinaryPrimitives.ReadInt32LittleEndian(bytes.AsSpan(80));
        for (var i = 0; i < count * 3; i++)
        {
            var x = bytes.AsSpan(84 + i / 3 * 50 + 12 + i % 3 * 12);
            BinaryPrimitives.WriteSingleLittleEndian(x, BinaryPrimitives.ReadSingleLittleEndian(x) + 35);
        }
        var scan = Path.Combine(worker.OutputFolder, "a scan.stl");
        await File.WriteAllBytesAsync(scan, bytes, TestContext.Current.CancellationToken);
        var asked = Ask(worker, built.StlPath, scan);

        var response = await worker.Ask(Methods.CompareScan, asked);

        Assert.Null(response.Error);
        var found = response.Result!.Value.Deserialize<CompareScanResult>(Wire.Options)!;
        Assert.Equal((count, count), (found.Triangles, found.ScanTriangles));
        Assert.Equal([0.1, 0.2, 0.5], found.Within.Select(it => it.LimitMm));
        Assert.All(found.Within, it => Assert.Equal(1, it.Share));
        // A ball can lie in any direction.
        Assert.Contains("another position", Assert.Single(found.Doubts));
        Assert.Equal([found.FieldPath], Directory.GetFileSystemEntries(asked.OutputFolder));
        var field = await File.ReadAllBytesAsync(found.FieldPath, TestContext.Current.CancellationToken);
        Assert.Equal(count * 5, field.Length);
        Assert.InRange(Enumerable.Range(0, count).Max(i => MathF.Abs(BinaryPrimitives.ReadSingleLittleEndian(field.AsSpan(i * 4)))), 0, 0.1f);
        Assert.All(field.AsSpan(count * 4).ToArray(), it => Assert.Equal(0, it));
    }

    [Fact]
    public async Task Says_what_is_wrong_with_a_scan_and_leaves_nothing_behind()
    {
        await using var worker = await WorkerProcess.Start();
        var built = await worker.Build(Models.WithBuild("return Sphere(lib);"));
        var damaged = Path.Combine(worker.OutputFolder, "damaged.stl");
        await File.WriteAllTextAsync(damaged, "not a scan", TestContext.Current.CancellationToken);

        foreach (var (scan, expected) in new[] { (damaged, "isn't a complete STL"), (damaged + "x", "There is no scan") })
        {
            var asked = Ask(worker, built.StlPath, scan);
            var response = await worker.Ask(Methods.CompareScan, asked);
            Assert.Contains(expected, response.Error?.Message);
            Assert.Empty(Directory.GetFileSystemEntries(asked.OutputFolder));
        }
    }
}
