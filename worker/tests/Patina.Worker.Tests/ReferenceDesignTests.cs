using Patina.Checks;
using Patina.Checks.Fluids;
using Patina.Geometry;
using Patina.Protocol;
using PicoGK;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>
/// A published heat exchanger, built from voxels, measured by Patina and compared with its experiment (#76). The maintainer approved
/// both limits on 2026-12-30. They were chosen after a first calculation with these measurements, so meeting them proves less than
/// the second exchanger does, in ReferenceDesignTests of Patina.Checks.Tests. Never raise them.
/// </summary>
/// <remarks>
/// T. T. Dang, J. T. Teng, J. C. Chu, T. Xu, S. Huang, S. Jin and J. Zheng, "Single-Phase Heat Transfer and Fluid Flow Phenomena of
/// Microchannel Heat Exchangers", in Heat Exchangers - Basics Design Applications, InTech (2012), chapter 11, open access (CC BY).
/// </remarks>
[Collection(typeof(UsesPicoGKDirectly))]
public sealed class ReferenceDesignTests : IDisposable
{
    private const double MostOffEffectiveness = 0.10, MostOffTotalPressureDrop = 0.20;

    private const double HotKgPerS = 0.2321e-3, ColdKgPerS = 0.2043e-3, ColdCelsius = 22.5, AluminiumWPerMK = 237;

    /// <summary>In mm. A channel is 6 of these deep.</summary>
    private const float Voxel = 0.05f;

    // Counterflow in figures 17a, 17c and 18a. Read to about 0.002, and 10 Pa.
    private static readonly (double HotCelsius, double Effectiveness, double HotPa, double ColdPa)[] Measured =
    [
        (45, 0.547, 700, 655), (50, 0.553, 650, 630), (55, 0.560, 625, 600), (60, 0.563, 590, 570), (65, 0.564, 550, 530), (70, 0.566, 540, 515),
    ];

    private readonly string _folder = Directory.CreateTempSubdirectory("patina-test-").FullName;

    public void Dispose() => TemporaryFolder.Delete(_folder);

    private Geometry.FluidPaths Build()
    {
        var (vdb, marks) = (Path.Combine(_folder, "part.vdb"), Path.Combine(_folder, "marks.vdb"));
        using (var library = KernelLibrary.Open(Voxel))
        {
            var design = new WaterToWater();
            using var solid = design.Build(library);
            solid.SaveToVdbFile(vdb);
            design.Fluids.Save(library, marks);
        }
        using var part = PicoGKPart.Open(vdb, Voxel);
        var found = part.FindFluidPaths(marks, [new("hot", "hot_in", "hot_out"), new("cold", "cold_in", "cold_out")], TestContext.Current.CancellationToken, sizes: true);
        Assert.Equal(Checks.Outcome.Pass, FluidChecks.SeparateFluids(RequirementChecks.Paths(found), Voxel).Outcome);
        return found;
    }

    [Fact]
    public void The_exchanger_of_Dang_and_others_does_what_they_measured()
    {
        var found = Build();
        // As a check does it, with the metal between the channels.
        var contact = found.Contact! with { Cuts = found.Contact.Cuts! with { Cuts = [.. found.Contact.Cuts.Cuts.Select(WithoutCovers)] } };
        FluidStream Stream(string name, double flow, double inlet)
        {
            var channels = FlowingFluids.Channels(found.Channels!.Single(it => it.Fluid == name), Voxel);
            Assert.Equal((ChannelKind.Rectangular, 10), (channels.Kind, channels.Count));
            // Plastic closed theirs, which lets hardly any heat through. That is 0.5 mm of an edge of 1.6 mm, and metal here.
            return new(name, WorkingFluid.Water, flow, inlet, channels with { WettedAreaMm2 = channels.WettedAreaMm2 * 1.1 / 1.6 });
        }

        var costs = new List<double>();
        var errors = Measured.Select(it =>
        {
            // Each measurement as a check of its own does it, so that none runs out of time.
            var cuts = new FlowingFluids.WallCuts(contact, TestContext.Current.CancellationToken);
            Assert.NotNull(cuts.Spread);
            var wall = FlowingFluids.Wall(contact, cuts, AluminiumWPerMK);
            var solved = HeatExchanger.Solve(
                Stream("hot", HotKgPerS, it.HotCelsius), Stream("cold", ColdKgPerS, ColdCelsius),
                wall, FlowDirection.Counterflow);
            costs.Add(solved.CoolerWalls!.Value);
            var (hot, cold) = (solved.First.PressureDropPa, solved.Second.PressureDropPa);
            return (Effectiveness: solved.Effectiveness / it.Effectiveness - 1, Hot: hot / it.HotPa - 1, Cold: cold / it.ColdPa - 1,
                Total: (hot + cold) / (it.HotPa + it.ColdPa) - 1);
        }).ToList();

        Assert.All(errors, it => Assert.InRange(it.Effectiveness, -MostOffEffectiveness, MostOffEffectiveness));
        Assert.All(errors, it => Assert.InRange(it.Total, -MostOffTotalPressureDrop, MostOffTotalPressureDrop));
        // A record of what came out, as docs/verification.md gives it, and not a limit. The cold side alone would miss 20%.
        Near((-0.036, -0.014), errors.Select(it => it.Effectiveness));
        Near((0, 0), costs);
        Near((-0.019, 0.033), errors.Select(it => it.Hot));
        Near((0.193, 0.322), errors.Select(it => it.Cold));
        Near((0.106, 0.166), errors.Select(it => it.Total));
    }

    /// <summary>A cut without the metal over the channels of both fluids, because theirs is plastic.</summary>
    private static ChannelCut WithoutCovers(ChannelCut cut)
    {
        // The two fluids lie over each other along one side of the cut.
        (int Low, int High) Range(CutPlace fluid, bool alongRow)
        {
            var at = Enumerable.Range(0, cut.Places.Length).Where(it => cut.Places[it] == fluid).Select(it => alongRow ? it % cut.Width : it / cut.Width).ToList();
            return (at.Min(), at.Max());
        }
        var overRow = Range(CutPlace.First, true) is var a && Range(CutPlace.Second, true) is var b && (a.High < b.Low || b.High < a.Low);
        var (one, other) = (Range(CutPlace.First, overRow), Range(CutPlace.Second, overRow));
        var (low, high) = (Math.Min(one.Low, other.Low), Math.Max(one.High, other.High));
        return cut with
        {
            Places = [.. cut.Places.Select((place, at) => place == CutPlace.Solid && (overRow ? at % cut.Width : at / cut.Width) is var it && (it < low || it > high) ? CutPlace.Neither : place)],
        };
    }

    /// <summary>Systems can differ a little in the voxels.</summary>
    private static void Near((double Lowest, double Highest) expected, IEnumerable<double> found)
    {
        var all = found.ToList();
        Assert.Equal(expected.Lowest, all.Min(), 0.005);
        Assert.Equal(expected.Highest, all.Max(), 0.005);
    }
}
