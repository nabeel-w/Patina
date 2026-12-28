using System.Globalization;
using System.Runtime.CompilerServices;
using Xunit;

namespace Patina.Solver.Tests;

/// <summary>That the table in docs/simulation.md is true, and that every case is within the error allowed for it.</summary>
public sealed class ValidationTests
{
    // The answers are the same on every computer, except for rounding.
    private const double MostDrift = 0.0006;

    // Patina doesn't trust a stress if voxels of twice the size give one that differs by more.
    private const double MostDifference = 0.1;

    private sealed record Case(string Name, double Limit, Func<int, double> Error, bool IsPeak = false);

    // The limits are from docs/decisions.md, row 32. Never raise one.
    private static readonly Case[] Cases =
    [
        new("Patch test, stress", 0.0001, ValidationCases.Patch),
        new("Cantilever, movement", 0.05, it => ValidationCases.Cantilever(it).Movement),
        new("Cantilever, stress", 0.05, it => ValidationCases.Cantilever(it).Stress),
        new("Plate with a hole, highest stress", 0.1, ValidationCases.PlateWithHole, IsPeak: true),
        new("Thick cylinder, highest stress", 0.1, ValidationCases.ThickCylinder, IsPeak: true),
        new("Flat wall, temperature", 0.01, ValidationCases.FlatWall),
    ];

    public static TheoryData<string, int[], double[], double[]> Published()
    {
        var found = new TheoryData<string, int[], double[], double[]>();
        var rows = File.ReadAllLines(Path.GetFullPath(Path.Combine(Path.GetDirectoryName(ThisFile())!, "../../../docs/simulation.md")))
            .SkipWhile(it => it != "## Validation cases").Skip(1).TakeWhile(it => !it.StartsWith("## ", StringComparison.Ordinal))
            .Select(it => it.Split('|', StringSplitOptions.TrimEntries)).Where(it => it.Length == 7 && it[5].EndsWith('%'));
        foreach (var it in rows.GroupBy(it => it[1]))
            found.Add(it.Key, [.. it.Select(row => int.Parse(row[2].Split(' ')[0], CultureInfo.InvariantCulture))],
                [.. it.Select(row => Share(row[3]))], [.. it.Select(row => row[4] == "" ? 0 : Share(row[4]))]);
        return found;
    }

    [Fact]
    public void Every_case_is_published() => Assert.Equal(Cases.Select(it => it.Name), Published().Select(it => it.Data.Item1));

    [Theory]
    [MemberData(nameof(Published))]
    public void The_published_errors_are_true_and_within_their_limits(string name, int[] voxels, double[] errors, double[] differences)
    {
        var it = Cases.Single(it => it.Name == name);
        Assert.True(voxels.Length >= 2, "One voxel size doesn't show what smaller voxels do.");
        var found = voxels.Select(it.Error).ToArray();
        for (var i = 0; i < voxels.Length; i++)
        {
            Assert.True(Math.Abs(found[i] - errors[i]) <= MostDrift, $"With {voxels[i]} voxels it is {found[i] * 100:0.00}% off, and docs/simulation.md says {errors[i] * 100:0.0}%.");
            if (!it.IsPeak)
            {
                Assert.InRange(Math.Abs(found[i]), 0, it.Limit);
                continue;
            }
            var larger = i > 0 && voxels[i - 1] * 2 == voxels[i] ? found[i - 1] : it.Error(voxels[i] / 2);
            var difference = Math.Abs(found[i] - larger) / (1 + found[i]);
            Assert.True(Math.Abs(difference - differences[i]) <= MostDrift, $"With {voxels[i]} voxels the two sizes differ by {difference * 100:0.00}%, and docs/simulation.md says {differences[i] * 100:0.0}%.");
            Assert.True(difference > MostDifference || Math.Abs(found[i]) <= it.Limit, $"With {voxels[i]} voxels it is {found[i] * 100:0.0}% off, and both sizes agree.");
        }
        // The last row has to be one that Patina would trust, or the limit would never apply.
        Assert.True(!it.IsPeak || differences[^1] <= MostDifference);
    }

    private static double Share(string percent) =>
        percent.StartsWith("Under ", StringComparison.Ordinal) ? 0 : double.Parse(percent.TrimEnd('%').Replace('−', '-'), CultureInfo.InvariantCulture) / 100;

    private static string ThisFile([CallerFilePath] string path = "") => path;
}
