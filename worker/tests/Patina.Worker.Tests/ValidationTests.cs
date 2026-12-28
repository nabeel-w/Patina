using System.Globalization;
using System.Runtime.CompilerServices;
using Patina.Protocol;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>
/// Two parts with a known stress, from a PicoGK model to the result that a user sees. The solver's own cases are in
/// Patina.Solver.Tests. The limit is the one in docs/decisions.md, row 32.
/// </summary>
public sealed class ValidationTests
{
    private const double Limit = 0.1;

    // From what docs/simulation.md says, in case PicoGK builds the part a little differently somewhere.
    private const double MostDrift = 0.002;

    /// <summary>A plate of 144 × 72 × 2 mm with a hole of 24 mm, held at one end and pulled at the other. A shorter one feels its ends.</summary>
    private const string Plate = """
        [MaxSize(150, 80, 20)]
        public sealed class PlateWithHole : IDesign
        {
            public Regions Regions { get; } = new();

            public Voxels Build(Library lib)
            {
                var plate = new Plate(new(0, 0, 0), new(144, 72, 2));
                Regions.Mark("root", plate.Face(lib, -Vector3.UnitX));
                Regions.Mark("tip", plate.Face(lib, Vector3.UnitX));
                var part = plate.Build(lib);
                part.BoolSubtract(new BoltHole(new(72, 36, 0), Vector3.UnitZ, 24, 2).Build(lib));
                return part;
            }
        }
        """;

    /// <summary>A pipe with radii of 8 and 16 mm, 40 mm long and held at its foot.</summary>
    private const string Pipe = """
        [MaxSize(50, 50, 60)]
        public sealed class Pipe : IDesign
        {
            public Regions Regions { get; } = new();

            public Voxels Build(Library lib)
            {
                var bore = new BoltHole(new(0, 0, 0), Vector3.UnitZ, 16, 40);
                Regions.Mark("foot", new Plate(new(-20, -20, -1), new(20, 20, 0.5f)).Build(lib));
                Regions.Mark("bore", bore.Wall(lib));
                Regions.Mark("middle", new BoltHole(new(0, 0, 10), Vector3.UnitZ, 16, 20).Wall(lib));
                var part = new BoltHole(new(0, 0, 0), Vector3.UnitZ, 32, 40).Build(lib);
                part.IntersectImplicit(new Slab());
                part.BoolSubtract(bore.Build(lib));
                return part;
            }

            private sealed class Slab : IImplicit
            {
                public float fSignedDistance(in Vector3 p) => MathF.Abs(p.Z - 20) - 20;
            }
        }
        """;

    [Fact]
    public async Task A_plate_with_a_hole_has_the_stress_of_the_handbook()
    {
        const double wide = 72, hole = 24, thick = 2, force = 1440;
        // Peterson's Stress Concentration Factors, chart 4.1.
        const double left = 1 - (hole / wide);
        var expected = force / ((wide - hole) * thick) * (2 + (0.284 * left) - (0.600 * left * left) + (1.32 * left * left * left));
        var pull = new Load { Name = "pull", Region = "tip", ForceN = [force, 0, 0] };
        // Nothing here is sharp, and the two sizes agree, so limits on either side of the handbook's stress are decided.
        Requirement Most(double times) => new() { Check = "max_stress", Max = [expected * times], Load = pull.Name };
        Requirement Factor(double times) => new() { Check = "safety_factor", Min = [1120 / expected * times], Load = pull.Name };
        var checks = await Check(Plate, pull, "root", expected, more: [Most(1.2), Most(0.8), Most(1), Factor(0.8), Factor(1.2), Factor(1)]);
        Assert.Equal(
            [Outcome.Pass, Outcome.Fail, Outcome.Inconclusive, Outcome.Pass, Outcome.Fail, Outcome.Inconclusive], checks.Skip(1).Select(it => it.Outcome));
    }

    [Fact]
    public async Task A_thick_pipe_under_pressure_has_the_stress_of_Lame()
    {
        const double inner = 8, outer = 16, pressure = 10;
        var around = pressure * ((outer * outer) + (inner * inner)) / ((outer * outer) - (inner * inner));
        // Nothing holds it along its length, except at the foot.
        var expected = Math.Sqrt((around * around) + (around * pressure) + (pressure * pressure));
        await Check(Pipe, new Load { Name = "burst", Region = "bore", PressureMpa = pressure }, "foot", expected, on: "middle");
    }

    private static async Task<IReadOnlyList<RequirementResult>> Check(
        string model, Load load, string held, double expectedMPa, string? on = null, Requirement[]? more = null, [CallerFilePath] string here = "")
    {
        await using var worker = await WorkerProcess.Start();
        worker.Limits = worker.Limits with { TimeSeconds = 600 }; // This is about accuracy. CI's computers are slow, and run other tests at the same time.
        worker.Requirements = new()
        {
            Material = "ti-6al-4v-lpbf-as-built",
            Loads = [load],
            Supports = [new Support { Region = held, Fixed = [Axis.X, Axis.Y, Axis.Z] }],
            List = [new() { Check = "max_stress", Max = [1000], Load = load.Name, Region = on }, .. more ?? []],
        };
        var checks = (await worker.Build(model, 0.5)).Checks;
        var found = checks[0];
        Assert.True(found.Values.Count == 1, found.Explanation);
        var off = (found.Values[0] / expectedMPa) - 1;
        Assert.True(Math.Abs(off) <= Limit, $"{found.Values[0]:0.00} MPa instead of {expectedMPa:0.00}. {found.Explanation}");
        // The row in docs/simulation.md: the part, its voxels, how far off it is, and whether the two sizes agree.
        var name = model == Plate ? "Plate, " : "Pipe, ";
        var row = File.ReadAllLines(Path.GetFullPath(Path.Combine(Path.GetDirectoryName(here)!, "../../../docs/simulation.md")))
            .SkipWhile(it => it != "## Validation cases").Single(it => it.StartsWith($"| {name}", StringComparison.Ordinal))
            .Trim('|').Split('|', StringSplitOptions.TrimEntries);
        Assert.Equal(double.Parse(row[2].TrimEnd('%').Replace('−', '-'), CultureInfo.InvariantCulture) / 100, off, MostDrift);
        // Either they agree or they don't, but they were compared. And nothing sharp is near.
        Assert.Equal(row[3] == "Yes" ? Outcome.Pass : Outcome.Inconclusive, found.Outcome);
        Assert.Equal(row[3] != "Yes", found.Explanation.Contains("depends too much on the voxels"));
        Assert.DoesNotContain("can't be trusted", found.Explanation);
        return checks;
    }
}
