using System.Globalization;
using System.Runtime.CompilerServices;
using Xunit;

namespace Patina.Solver.Tests;

/// <summary>
/// Compares the temperatures in one cell of a lattice with a second method, <see cref="HeatReference"/>, where no answer is published, and
/// docs/simulation.md with what it finds.
/// </summary>
public sealed class HeatCellTests
{
    // The answers are the same on every computer, except for rounding.
    private const double MostDrift = 0.0006;

    // From docs/decisions.md, row 67, with 32 voxels in a cell. Never raise it.
    private const double Limit = 0.10;
    private const int Side = 32;

    // How fast the flow carries heat, against how fast it spreads, over the hydraulic diameter.
    private const double Peclet = 50;

    private static readonly (string Name, Func<double, double, double, double> Shape)[] Cases =
    [
        ("Gyroid", (x, y, z) => -FlowCases.Gyroid(x, y, z)),
        ("Spheres 0.6 across", (x, y, z) => Sphere(x, y, z, 0.6)),
        ("Spheres 0.8 across", (x, y, z) => Sphere(x, y, z, 0.8)),
    ];

    private static readonly string[] Walls = ["One temperature", "The same heat along it"];

    public static TheoryData<string, string> Names => [.. Cases.SelectMany(it => Walls.Select(wall => (it.Name, wall)))];

    private static string[][] Known =>
    [
        .. File.ReadAllLines(Path.GetFullPath(Path.Combine(Path.GetDirectoryName(ThisFile())!, "../../../docs/simulation.md")))
            .SkipWhile(it => it != "#### One cell of a lattice").SkipWhile(it => !it.StartsWith('|')).TakeWhile(it => it.StartsWith('|'))
            .Skip(2).Select(it => it.Trim('|').Split('|', StringSplitOptions.TrimEntries)),
    ];

    [Fact]
    public void The_table_has_every_case_with_its_limit()
    {
        Assert.Equal(Cases.SelectMany(it => Walls.Select(wall => it.Name + ", " + wall)), Known.Select(it => it[0] + ", " + it[1]));
        Assert.All(Known, it => Assert.Equal(Limit, Share(it[3]), 1e-9));
    }

    [Theory]
    [MemberData(nameof(Names))]
    public void The_published_differences_are_true_and_within_their_limit(string name, string wall)
    {
        var off = Known.Single(row => row[0] == name && row[1] == wall)[2];
        var shape = Cases.Single(it => it.Name == name).Shape;
        var piece = FlowCases.Cell(Side, shape);
        var cancel = TestContext.Current.CancellationToken;
        var flow = new VoxelFlowSolver().Solve(new FlowProblem(piece, 1e-9, 1000, 0.001) { IsCreeping = true }, cancel: cancel);
        var velocities = flow.Velocities!();
        var heat = wall == Walls[0] ? WallHeat.SameTemperature : WallHeat.SameHeat;
        var found = FlowHeat.Solve(piece, velocities, Peclet / flow.AcrossVoxels, flow.AcrossVoxels, heat, cancel: cancel);
        var other = HeatReference.Conductance(piece, (x, y, z) => shape(x / Side, y / Side, z / Side), velocities, Peclet / flow.AcrossVoxels, heat);
        var differs = (found.ConductanceMm / other) - 1;
        if (off.StartsWith("Under ", StringComparison.Ordinal))
            Assert.True(Math.Abs(differs) < Share(off["Under ".Length..]), $"They differ by {differs:P3}, and docs/simulation.md says {off}.");
        else
            Assert.True(Math.Abs(differs - Share(off)) <= MostDrift, $"They differ by {differs:P2}, and docs/simulation.md says {off}.");
        Assert.True(Math.Abs(differs) <= Limit, $"They differ by {differs:P2}, which is over the limit.");
    }

    private static double Sphere(double x, double y, double z, double diameter) =>
        Math.Sqrt(((x - 0.5) * (x - 0.5)) + ((y - 0.5) * (y - 0.5)) + ((z - 0.5) * (z - 0.5))) - (diameter / 2);

    private static double Share(string percent) => double.Parse(percent.TrimEnd('%').Replace('−', '-'), CultureInfo.InvariantCulture) / 100;

    private static string ThisFile([CallerFilePath] string path = "") => path;
}
