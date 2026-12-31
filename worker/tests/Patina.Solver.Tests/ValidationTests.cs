using System.Globalization;
using System.Runtime.CompilerServices;
using Patina.Checks;
using Xunit;

namespace Patina.Solver.Tests;

/// <summary>That the table in docs/simulation.md is true, and that every case is within the error allowed for it.</summary>
public sealed class ValidationTests
{
    // The answers are the same on every computer, except for rounding.
    private const double MostDrift = 0.0006;

    private sealed record Case(string Name, double Limit, Func<int, (double Off, double Difference)> Solve, bool IsPeak = false);

    // The limits are from docs/decisions.md, rows 32 and 53. Never raise one.
    private static readonly Case[] Cases =
    [
        new("Patch test, stress", 0.0001, it => (ValidationCases.Patch(it), 0)),
        new("Cantilever, movement", 0.05, it => (ValidationCases.Cantilever(it).Movement, 0)),
        new("Cantilever, stress", 0.05, it => (ValidationCases.Cantilever(it).Stress, 0)),
        new("Plate with a hole, highest stress", 0.1, ValidationCases.PlateWithHole, IsPeak: true),
        new("Thick cylinder, highest stress", 0.1, ValidationCases.ThickCylinder, IsPeak: true),
        new("Flat wall, temperature", 0.01, it => (ValidationCases.FlatWall(it), 0)),
        // Row 53.
        new("Warm bar that can't get longer, stress", 0.0001, it => (ValidationCases.HeldBar(it), 0)),
        new("Warm bar that is free, stress", 0.0001, it => (ValidationCases.FreeBar(it), 0)),
        new("Warm cylinder, highest stress", 0.1, ValidationCases.WarmCylinder, IsPeak: true),
    ];

    /// <summary>The first table under the heading, without its two header rows.</summary>
    private static string[][] Table() =>
    [
        .. File.ReadAllLines(Path.GetFullPath(Path.Combine(Path.GetDirectoryName(ThisFile())!, "../../../docs/simulation.md")))
            .SkipWhile(it => it != "## Validation cases").SkipWhile(it => !it.StartsWith('|')).TakeWhile(it => it.StartsWith('|'))
            .Skip(2).Select(it => it.Trim('|').Split('|', StringSplitOptions.TrimEntries)),
    ];

    public static TheoryData<string> Names => [.. Cases.Select(it => it.Name)];

    [Fact]
    public void The_table_has_every_case_and_its_limit()
    {
        Assert.Equal(Cases.Select(it => it.Name), Table().Select(it => it[0]).Distinct());
        Assert.All(Table(), it =>
        {
            Assert.Equal(5, it.Length);
            Assert.Equal(Cases.Single(known => known.Name == it[0]).Limit, Share(it[4]), 1e-9);
        });
    }

    [Theory]
    [MemberData(nameof(Names))]
    public void The_published_errors_are_true_and_within_their_limits(string name)
    {
        var it = Cases.Single(it => it.Name == name);
        var rows = Table().Where(row => row[0] == name).ToArray();
        Assert.True(rows.Length >= 2, "One voxel size doesn't show what smaller voxels do.");
        var isWithin = false;
        foreach (var row in rows)
        {
            var (found, difference) = it.Solve(int.Parse(row[1].Split(' ')[0], CultureInfo.InvariantCulture));
            if (row[2].StartsWith("Under ", StringComparison.Ordinal))
                Assert.True(Math.Abs(found) < Share(row[2]["Under ".Length..]), $"With {row[1]} it is {found * 100}% off, and docs/simulation.md says {row[2]}.");
            else
                Assert.True(Math.Abs(found - Share(row[2])) <= MostDrift, $"With {row[1]} it is {found * 100:0.00}% off, and docs/simulation.md says {row[2]}.");
            isWithin = Math.Abs(found) <= it.Limit;
            if (it.IsPeak)
                Assert.True(Math.Abs(difference - Share(row[3])) <= MostDrift, $"With {row[1]} the two sizes differ by {difference * 100:0.00}%, and docs/simulation.md says {row[3]}.");
            // Too few voxels can give a highest stress that is further off, but only where Patina doesn't trust it.
            Assert.True(isWithin || (it.IsPeak && difference > SimulationChecks.MostDifference), $"With {row[1]} it is {found * 100:0.00}% off, which is over the limit.");
        }
        Assert.True(isWithin, "With the smallest voxels it has to be within the limit.");
    }

    private static double Share(string percent) => double.Parse(percent.TrimEnd('%').Replace('−', '-'), CultureInfo.InvariantCulture) / 100;

    private static string ThisFile([CallerFilePath] string path = "") => path;
}
