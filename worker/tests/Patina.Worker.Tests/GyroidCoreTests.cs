using System.Numerics;
using Patina.Checks;
using Patina.Geometry;
using Patina.Sdk;
using PicoGK;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>
/// The core of a gyroid heat exchanger (#72): two fluids that stay apart, each with its own headers. What Patina measures on it is
/// compared with the function that draws it, integrated on a grid of its own. The limit of 3% was set before the first result.
/// </summary>
[Collection(typeof(UsesPicoGKDirectly))]
public sealed class GyroidCoreTests : IDisposable
{
    // Channels of these cores are 18 voxels across or more, from where the limit holds.
    private const float Voxel = 0.15f;

    private readonly string _folder = Directory.CreateTempSubdirectory("patina-test-").FullName;

    public void Dispose() => TemporaryFolder.Delete(_folder);

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(0)]
    public void Two_fluids_stay_apart_and_get_through_and_their_sizes_are_right(int seed)
    {
        var random = new Random(seed);
        float Pick(float from, float to) => from + ((to - from) * random.NextSingle());
        var (cell, wall) = (Pick(7, 9), Pick(0.6f, 0.9f));
        var min = new Vector3(Pick(0, 1), Pick(0, 1), Pick(0, 1));
        var max = min + new Vector3(Pick(32, 36), Pick(12, 14), Pick(17, 19));
        // Every flat face lies exactly on the grid of the voxels.
        if (seed == 0)
            (cell, wall, min, max) = (8, 0.75f, Vector3.Zero, new(36, 13.5f, 18));
        var core = new GyroidCore(min, max, cell, wall) { Rim = 1.5f, Header = 3, Window = seed == 0 ? 6 : Pick(6, 7), Port = seed == 0 ? 4.5f : Pick(4, 5) };

        var (vdb, marks) = (Path.Combine(_folder, "part.vdb"), Path.Combine(_folder, "marks.vdb"));
        (double Volume, double Area) first, second;
        using (var library = KernelLibrary.Open(Voxel))
        {
            var fluids = new Fluids();
            using var solid = core.Build(library);
            foreach (var isFirst in new[] { true, false })
            {
                var name = isFirst ? "hot" : "cold";
                fluids.Fill(name, core.Space(library, isFirst));
                // Counterflow.
                fluids.Open($"{name}_in", name, core.Mouth(library, isFirst, atEnd: !isFirst));
                fluids.Open($"{name}_out", name, core.Mouth(library, isFirst, atEnd: isFirst));
            }
            solid.SaveToVdbFile(vdb);
            fluids.Save(library, marks);
            (first, second) = (Exact(core.Drawn(library, true), min, max), Exact(core.Drawn(library, false), min, max));
        }

        using var part = PicoGKPart.Open(vdb, Voxel);
        Assert.Single(part.FindPieces());
        var found = part.FindFluidPaths(marks, [new("hot", "hot_in", "hot_out"), new("cold", "cold_in", "cold_out")], TestContext.Current.CancellationToken, sizes: true);
        var paths = RequirementChecks.Paths(found);
        var separate = FluidChecks.SeparateFluids(paths, Voxel);
        Assert.True(separate.Outcome == Checks.Outcome.Pass, separate.Explanation);
        Assert.InRange(found.Thinnest!.ThicknessMm, wall * 0.93, wall * 1.03);

        foreach (var (it, exact) in found.Channels!.Zip([first, second]))
        {
            Assert.Equal((ChannelOutline.Lattice, ChannelDoubt.NotStraight), (it.Outline, it.Doubt));
            Near(exact.Area, it.WettedAreaMm2, $"{it.Fluid} wetted area");
            Near(exact.Volume, it.FlowAreaMm2 * it.LengthMm, $"{it.Fluid} volume");
            Near(4 * exact.Volume / exact.Area, it.HydraulicDiameterMm, $"{it.Fluid} hydraulic diameter");
        }
        Assert.True(Vector3.Dot(found.Channels![0].Along, found.Channels[1].Along) < -0.99f);
    }

    private static void Near(double expected, double found, string what) =>
        Assert.True(Math.Abs(found / expected - 1) <= 0.03, $"{what}: {found:0.####} instead of {expected:0.####}, {100 * (found / expected - 1):0.0}% off");

    /// <summary>
    /// The volume where a function is below 0, and the area where it is 0, inside a box. The area is that of a thin layer around it
    /// divided by its thickness (the coarea formula), so nothing here depends on voxels or triangles.
    /// </summary>
    internal static (double Volume, double Area) Exact(Func<Vector3, float> function, Vector3 min, Vector3 max)
    {
        const float step = 0.125f, reach = 0.2f, small = 0.01f;
        var size = (max - min) / step;
        var (countX, countY, countZ) = ((int)size.X, (int)size.Y, (int)size.Z);
        var steps = new Vector3((max.X - min.X) / countX, (max.Y - min.Y) / countY, (max.Z - min.Z) / countZ);
        var rows = new (double Volume, double Area)[countZ];
        Parallel.For(0, countZ, k =>
        {
            var (volume, area) = (0.0, 0.0);
            for (var j = 0; j < countY; j++)
            {
                for (var i = 0; i < countX; i++)
                {
                    var p = min + (new Vector3(i + 0.5f, j + 0.5f, k + 0.5f) * steps);
                    var value = function(p);
                    if (value > reach)
                        continue;
                    if (value < -reach)
                    {
                        volume++;
                        continue;
                    }
                    var slope = new Vector3(
                        function(p + new Vector3(small, 0, 0)) - function(p - new Vector3(small, 0, 0)),
                        function(p + new Vector3(0, small, 0)) - function(p - new Vector3(0, small, 0)),
                        function(p + new Vector3(0, 0, small)) - function(p - new Vector3(0, 0, small))).Length() / (2 * small);
                    var part = value / reach;
                    area += slope * (1 + Math.Cos(Math.PI * part)) / (2 * reach);
                    volume += 0.5 * (1 - part - (Math.Sin(Math.PI * part) / Math.PI));
                }
            }
            rows[k] = (volume, area);
        });
        var each = (double)steps.X * steps.Y * steps.Z;
        return (rows.Sum(it => it.Volume) * each, rows.Sum(it => it.Area) * each);
    }

    [Fact]
    public void The_exact_sizes_of_a_ball_are_known()
    {
        var (volume, area) = Exact(p => p.Length() - 5, new(-6), new(6));
        Assert.Equal(1, volume / (Math.PI * 500 / 3), 0.005);
        Assert.Equal(1, area / (Math.PI * 100), 0.005);
    }

    [Fact]
    public void Sizes_that_cant_be_built_say_what_to_change()
    {
        using var library = KernelLibrary.Open(0.5f);
        var (min, max) = (Vector3.Zero, new Vector3(50, 24, 30));
        string Refused(GyroidCore core) => Assert.Throws<ArgumentException>(() => core.Build(library)).Message;
        Assert.Contains("wall of a gyroid core needs to be at least 1.5 mm", Refused(new(min, max, 10, 1)));
        Assert.Contains("room for one 25 mm cell", Refused(new(min, max, 25, 2)));
        Assert.Contains("channels close", Refused(new(min, max, 5, 2)));
        Assert.Contains("with a wall between them", Refused(new(min, max, 10, 1.5f) { Window = 16.9f }));
        Assert.Contains("Window has to be between", Refused(new(min, max, 10, 1.5f) { Window = 30 }));
        Assert.Contains("ports have to fit in their headers", Refused(new(min, max, 10, 1.5f) { Port = 9 }));
        Assert.Contains("rim", Refused(new(min, max, 10, 1.5f) { Rim = float.NaN }));
        Assert.Contains("cell above 0", Refused(new(min, max, float.NaN, 1.5f)));
    }
}
