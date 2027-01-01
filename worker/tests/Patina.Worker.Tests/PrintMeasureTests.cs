using System.Text.Json;
using Patina.Protocol;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>The print estimate through a real worker (#84). The formula and the support volume have tests of their own.</summary>
public sealed class PrintMeasureTests
{
    // A block of 10 × 10 × 10 mm with a shelf that reaches 10 mm out, 6 mm above the plate: 1400 mm³, with 600 mm³ below the shelf.
    private const string Shelf = """
        [MaxSize(40, 40, 40)]
        public sealed class Test : IDesign
        {
            public Voxels Build(Library lib)
            {
                var part = new Voxels(lib, new Box(0, 0, 0, 10, 10, 10));
                part.BoolAdd(new Voxels(lib, new Box(8, 0, 6, 12, 10, 4)));
                return part;
            }
        }

        public sealed class Box(float x, float y, float z, float dx, float dy, float dz) : IBoundedImplicit
        {
            public BBox3 oBounds => new(new Vector3(x - 1, y - 1, z - 1), new Vector3(x + dx + 1, y + dy + 1, z + dz + 1));

            public float fSignedDistance(in Vector3 p)
            {
                var half = new Vector3(dx, dy, dz) / 2;
                var q = Vector3.Abs(p - new Vector3(x, y, z) - half) - half;
                return Vector3.Max(q, Vector3.Zero).Length() + MathF.Min(MathF.Max(q.X, MathF.Max(q.Y, q.Z)), 0);
            }
        }
        """;

    private static PrintEstimateParams Ask(WorkerProcess worker, string vdb) => new()
    {
        VdbPath = vdb,
        OutputFolder = Directory.CreateDirectory(Path.Combine(worker.OutputFolder, "print")).FullName,
        VoxelSizeMm = 0.25,
        OverhangDegrees = 45,
        StripMm = 0.5,
        BridgeMm = 2,
        Copies = 1,
        Limits = worker.Limits,
    };

    private static async Task<PrintEstimateResult> Answer(WorkerProcess worker, PrintEstimateParams asked)
    {
        var response = await worker.Ask(Methods.PrintEstimate, asked);
        Assert.Null(response.Error);
        Assert.Empty(Directory.GetFileSystemEntries(asked.OutputFolder));
        return response.Result!.Value.Deserialize<PrintEstimateResult>(Wire.Options)!;
    }

    [Fact]
    public async Task Measures_the_part_and_leaves_out_what_it_would_have_to_guess()
    {
        await using var worker = await WorkerProcess.Start();
        var asked = Ask(worker, (await worker.Build(Shelf, 0.25)).VdbPath);
        var speed = new PrinterSpeed { LayerMm = 0.04, SecondsPerLayer = 10, ScanRateMm3PerS = 5, FixedSeconds = 600 };
        var prices = new PrintPrices { PerHour = 60, PowderPerKg = 50, PowderLost = 0.1, Fixed = 25 };

        var bare = await Answer(worker, asked);
        Assert.InRange(bare.VolumeMm3, 1400 * 0.99, 1400 * 1.01);
        Assert.InRange(bare.HeightMm, 9.95, 10.05);
        Assert.InRange(bare.Supports.VolumeMm3, 600 * 0.95, 600 * 1.05);
        Assert.Equal((null, null, null, null), (bare.Time, bare.Cost, bare.MeltedKg, bare.DensityKgPerMm3));

        // It needs supports, and nobody said how dense they are.
        var vague = await Answer(worker, asked with { Speed = speed, Prices = prices, Material = "alsi10mg-lpbf-as-built" });
        Assert.Equal((null, null, null), (vague.Time, vague.Cost, vague.MeltedKg));

        var full = await Answer(worker, asked with { Speed = speed, Prices = prices, Material = "alsi10mg-lpbf-as-built", SupportDensity = 0.5, Copies = 3 });
        Assert.InRange(full.Time!.Layers, 249, 252);
        Assert.Equal(full.VolumeMm3 * 3 / 5, full.Time.PartsSeconds, 6);
        Assert.Equal(full.Supports.VolumeMm3 * 3 * 0.5 / 5, full.Time.SupportsSeconds, 6);
        Assert.Equal((full.VolumeMm3 + full.Supports.VolumeMm3 / 2) * 3 * 2.67e-6, full.MeltedKg!.Value, 9);
        Assert.Equal(full.Time.TotalSeconds / 60 + full.MeltedKg.Value * 55 + 25, full.Cost!.Total, 6);

        // Without a material there is a time but no cost. Upside down, it needs no supports, so nobody has to say how dense they are.
        var turned = await Answer(worker, asked with { Speed = speed, Prices = prices, BuildDirection = new() { X = 0, Y = 0, Z = -1 } });
        Assert.Equal(0, turned.Supports.VolumeMm3);
        Assert.NotNull(turned.Time);
        Assert.Null(turned.Cost);
    }

    [Fact]
    public async Task Refuses_what_it_can_not_use()
    {
        await using var worker = await WorkerProcess.Start();
        var asked = Ask(worker, (await worker.Build(Models.WithBuild("return Sphere(lib);"), 0.5)).VdbPath) with { VoxelSizeMm = 0.5 };
        var speed = new PrinterSpeed { LayerMm = 0, SecondsPerLayer = 10, ScanRateMm3PerS = 5, FixedSeconds = 600 };
        var damaged = Path.Combine(worker.OutputFolder, "damaged.vdb");
        await File.WriteAllTextAsync(damaged, "not voxels", TestContext.Current.CancellationToken);

        foreach (var (wrong, expected) in new[]
        {
            (asked with { VdbPath = damaged }, "can't be"),
            (asked with { VdbPath = damaged + "x" }, "no voxel file"),
            (asked with { BuildDirection = new() { X = 0, Y = 0, Z = 0 } }, "points nowhere"),
            (asked with { Copies = 0 }, "copies"),
            (asked with { OverhangDegrees = 0 }, "angle"),
            (asked with { SupportDensity = 1.5 }, "from 0 to 1"),
            (asked with { Speed = speed, SupportDensity = 0.5 }, "layer height"),
        })
        {
            var response = await worker.Ask(Methods.PrintEstimate, wrong);
            Assert.Contains(expected, response.Error?.Message);
            Assert.Empty(Directory.GetFileSystemEntries(asked.OutputFolder));
        }
    }
}
