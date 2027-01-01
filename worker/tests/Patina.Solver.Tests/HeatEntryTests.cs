using System.Globalization;
using System.Runtime.CompilerServices;
using Xunit;

namespace Patina.Solver.Tests;

/// <summary>
/// Compares the heat that a gyroid takes from water coming in through an inlet with the simulations of Iyer and others, Applied Thermal
/// Engineering 209, 118192 (2022), and docs/simulation.md with what it finds.
/// </summary>
public sealed class HeatEntryTests
{
    // The answers are the same on every computer, except for rounding.
    private const double MostDrift = 0.0006;

    // From docs/decisions.md, row 62. Never raise it.
    private const double Limit = 0.25;

    // Their water: Prandtl number 6.97, and the gyroid's hydraulic diameter, 4 × volume ÷ surface, as a share of a cell (their table 2).
    private const double Prandtl = 6.97, Diameter = 0.65;

    // Their domain is 4 cells long, cut into 40 slices.
    private const int Cells = 4, Slices = 40;

    // Rows with more voxels take many minutes each.
    private const string Slow = "PATINA_SLOW_TESTS";

    private static string[][] Known =>
    [
        .. File.ReadAllLines(Path.GetFullPath(Path.Combine(Path.GetDirectoryName(ThisFile())!, "../../../docs/simulation.md")))
            .SkipWhile(it => it != "#### Iyer's gyroid").SkipWhile(it => !it.StartsWith('|')).TakeWhile(it => it.StartsWith('|'))
            .Skip(2).Select(it => it.Trim('|').Split('|', StringSplitOptions.TrimEntries)),
    ];

    public static TheoryData<int, int> Rows => [.. Known.Select(it => (int.Parse(it[0], CultureInfo.InvariantCulture), int.Parse(it[1], CultureInfo.InvariantCulture)))];

    [Fact]
    public void The_table_covers_their_flows()
    {
        Assert.All(Known, it => Assert.InRange(int.Parse(it[0], CultureInfo.InvariantCulture), 25, 250));
        Assert.Contains(Known, it => it[1] == "40");
    }

    [Fact]
    public void The_slices_of_the_wall_add_up_to_its_area()
    {
        // Their table 2 gives 3.10 cells² in a cell, rounded.
        Assert.Equal(3.10, Areas().Sum(), 0.015);
    }

    [Theory]
    [MemberData(nameof(Rows))]
    public void The_published_differences_are_true_and_within_their_limit(int reynolds, int side)
    {
        Assert.SkipUnless(side <= 40 || Environment.GetEnvironmentVariable(Slow) is not null, $"It takes many minutes. Set {Slow} to run it.");
        var row = Known.Single(it => it[0] == reynolds.ToString(CultureInfo.InvariantCulture) && it[1] == side.ToString(CultureInfo.InvariantCulture));
        var off = row[2];
        var found = (Nusselt(reynolds, side) / (1.48 * Math.Pow(reynolds, 0.57))) - 1;
        if (off.StartsWith("Under ", StringComparison.Ordinal))
            Assert.True(Math.Abs(found) < Share(off["Under ".Length..]), $"It is {found:P3} off, and docs/simulation.md says {off}.");
        else
            Assert.True(Math.Abs(found - Share(off)) <= MostDrift, $"It is {found:P2} off, and docs/simulation.md says {off}.");
        // The fastest flow is a miss. The limit stays, and docs/simulation.md says so. If it is ever within it, that is news.
        Assert.Equal(Math.Abs(found) <= Limit ? "Within the limit" : "**Misses it**", row[3]);
        Assert.Equal(reynolds >= 100, Math.Abs(found) > Limit);
    }

    /// <summary>As they find it: the heat that each slice takes, for each degree between the wall and the mean of its ends' mixed temperatures, averaged over the slices.</summary>
    private static double Nusselt(int reynolds, int side)
    {
        var cancel = TestContext.Current.CancellationToken;
        var cell = FlowCases.Cell(side, (x, y, z) => -FlowCases.Gyroid(x, y, z));

        // Their Reynolds number, with the average speed along x in the fluid and their hydraulic diameter, for water in voxels of 1 mm.
        const double voxel = 0.001, density = 1000, viscosity = 0.001;
        var speed = reynolds * viscosity / (density * Diameter * side * voxel);
        var flow = new VoxelFlowSolver().Solve(new FlowProblem(cell, speed * cell.OpenVoxels / side * voxel * voxel, density, viscosity), cancel: cancel);

        // Their flow repeats along the domain, so each cell has the flow of one.
        var whole = Repeat(cell, Cells);
        var found = FlowHeat.Entry(whole, Repeat(cell, flow.Velocities!(), whole), reynolds * Prandtl / (Diameter * side), flow.AcrossVoxels, cancel: cancel);
        Assert.True(found.Balance <= 0.001, $"The heat in and out differ by {found.Balance:P3}.");
        var (areas, length) = (Areas(), Cells * side / Slices);
        var sum = 0.0;
        for (var slice = 0; slice < Slices; slice++)
        {
            var (from, to) = (slice * length, (slice + 1) * length);
            sum += (found.Heat[from] - found.Heat[to]) / (areas[slice % areas.Length] * side * side * (found.Mixed[from] + found.Mixed[to]) / 2);
        }
        return sum / Slices * Diameter * side;
    }

    /// <summary>The same voxels as <paramref name="cell"/>, <paramref name="times"/> times along x.</summary>
    internal static FlowPiece Repeat(FlowPiece cell, int times)
    {
        var depths = new float[times * cell.Depths.Length];
        for (var at = 0; at < depths.Length; at++)
        {
            var (x, rest) = (at % (times * cell.CountX), at / (times * cell.CountX));
            depths[at] = cell.Depths[(x % cell.CountX) + (cell.CountX * rest)];
        }
        return new FlowPiece(times * cell.CountX, cell.CountY, cell.CountZ, cell.SizeMm, depths) { RepeatsAcross = cell.RepeatsAcross };
    }

    /// <summary>The speeds of <paramref name="cell"/> in each of its repeats in <paramref name="whole"/>.</summary>
    internal static float[] Repeat(FlowPiece cell, float[] velocities, FlowPiece whole)
    {
        var numbers = new int[cell.Depths.Length];
        var open = 0;
        for (var at = 0; at < numbers.Length; at++)
            numbers[at] = cell.Depths[at] > 0 ? open++ : -1;
        var repeated = new List<float>();
        for (var at = 0; at < whole.Depths.Length; at++)
        {
            if (!(whole.Depths[at] > 0))
                continue;
            var (x, y, z) = (at % whole.CountX, at / whole.CountX % whole.CountY, at / whole.CountX / whole.CountY);
            var number = numbers[(x % cell.CountX) + (cell.CountX * (y + (cell.CountY * z)))];
            repeated.AddRange(velocities.AsSpan(3 * number, 3));
        }
        return [.. repeated];
    }

    /// <summary>The area of the gyroid in each tenth of a cell along x, in cells², as the integral of a narrow bell over the shape times its slope.</summary>
    private static double[] Areas()
    {
        const int count = 200;
        const double k = 2 * Math.PI, width = 0.02;
        var areas = new double[10];
        var rows = new double[count];
        Parallel.For(0, count, i =>
        {
            var x = (i + 0.5) / count;
            for (var j = 0; j < count; j++)
                for (var l = 0; l < count; l++)
                {
                    var (y, z) = ((j + 0.5) / count, (l + 0.5) / count);
                    var value = FlowCases.Gyroid(x, y, z) / width;
                    var dx = k * ((Math.Cos(k * z) * Math.Cos(k * x)) - (Math.Sin(k * x) * Math.Sin(k * y)));
                    var dy = k * ((Math.Cos(k * x) * Math.Cos(k * y)) - (Math.Sin(k * y) * Math.Sin(k * z)));
                    var dz = k * ((Math.Cos(k * y) * Math.Cos(k * z)) - (Math.Sin(k * z) * Math.Sin(k * x)));
                    rows[i] += Math.Exp(-value * value / 2) / (width * Math.Sqrt(2 * Math.PI)) * Math.Sqrt((dx * dx) + (dy * dy) + (dz * dz));
                }
        });
        for (var i = 0; i < count; i++)
            areas[i * areas.Length / count] += rows[i] / ((double)count * count * count);
        return areas;
    }

    private static double Share(string percent) => double.Parse(percent.TrimEnd('%').Replace('−', '-'), CultureInfo.InvariantCulture) / 100;

    private static string ThisFile([CallerFilePath] string path = "") => path;
}
