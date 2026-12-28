using System.Numerics;
using Patina.Checks.Materials;
using Xunit;

namespace Patina.Checks.Tests;

public sealed class SimulationChecksTests
{
    private static readonly Material Easy = new("easy", "Easy metal") { YieldStrength = new SourcedValue(200, "MPa", "none", "our example") };

    private static readonly PeakStress Peak = new(50, new Vector3(5, 20, 5.5f), 0);

    private static SimulatedLoad On(params ThinPlace[] thin) => new("shelf load", 0.5, "Test solver 1", limit =>
    {
        Assert.Equal(2, limit); // Four voxels.
        return thin;
    });

    private static ThinPlace Wall(double mm, bool isParallel = true) =>
        new(mm, mm, mm, new Vector3(1, 2, 3), Vector3.Zero, Vector3.One, 100, isParallel);

    // The simulation has not been compared with known answers, so a number never decides anything, however good or bad it is.
    [Theory]
    [InlineData(1e-6)]
    [InlineData(1)]
    [InlineData(1e6)]
    public void Nothing_passes_or_fails_yet(double value)
    {
        CheckResult[] results =
        [
            SimulationChecks.SafetyFactor(On(), Peak with { VonMisesMPa = value }, Easy, 2),
            SimulationChecks.MaxStress(On(), Peak with { VonMisesMPa = value }, 100),
            SimulationChecks.Deflection(On(), value, Vector3.Zero, 1),
            SimulationChecks.Stiffness(On(), 100, 100, value, 100),
        ];
        Assert.All(results, it => Assert.Equal(Outcome.Inconclusive, it.Outcome));
        Assert.All(results, it => Assert.Contains("Don't rely on this number", it.Explanation));
        Assert.All(results, it => Assert.Single(it.Values));
        Assert.All(results, it => Assert.Contains("Test solver 1", it.Method));
        Assert.All(results, it => Assert.Null(it.FinerVoxelSizeMm)); // Smaller voxels wouldn't change it.
    }

    [Fact]
    public void Says_what_it_found_and_where()
    {
        var factor = SimulationChecks.SafetyFactor(On(), Peak, Easy, 2);
        Assert.Equal([4.0], factor.Values);
        Assert.StartsWith("Under the load \"shelf load\", the simulation gives a safety factor of 4, with a stress of 50 MPa at (5, 20, 5.5) mm. At least 2 is asked for.", factor.Explanation);
        Assert.Contains("200 MPa (our example)", factor.Method);

        var stress = SimulationChecks.MaxStress(On(), Peak, 123.456);
        Assert.Equal(("MPa", 50.0), (stress.Unit, stress.Values[0]));
        Assert.Contains("At most 123 MPa", stress.Explanation);

        var moved = SimulationChecks.Deflection(On(), 0.012345, new Vector3(60, 5, 10), 0.2);
        Assert.Equal(("mm", 0.012345), (moved.Unit, moved.Values[0]));
        Assert.Contains("a movement of 0.0123 mm at (60, 5, 10) mm. At most 0.2 mm", moved.Explanation);

        var stiffness = SimulationChecks.Stiffness(On(), 500, 510, 0.25, 1000);
        Assert.Equal(("N/mm", 2000.0), (stiffness.Unit, stiffness.Values[0]));
        Assert.Contains("500 N moves the loaded region by 0.25 mm", stiffness.Explanation);
    }

    [Fact]
    public void Gives_no_number_where_there_is_none_to_trust()
    {
        CheckResult[] results =
        [
            SimulationChecks.SafetyFactor(On(), Peak, new Material("bare", "Bare metal"), 2),
            SimulationChecks.SafetyFactor(On(), Peak with { UnreadShare = 0.02 }, Easy, 2),
            SimulationChecks.MaxStress(On(), Peak with { VonMisesMPa = double.NaN }, 100),
            SimulationChecks.Deflection(On(), double.PositiveInfinity, Vector3.Zero, 1),
            SimulationChecks.Stiffness(On(), 10, 500, 0.1, 100), // A pressure all around.
            SimulationChecks.Stiffness(On(), 100, 100, 0, 100),
            SimulationChecks.NoAnswer("max_stress", "The supports don't hold the part still."),
        ];
        Assert.All(results, it => Assert.Equal(Outcome.Inconclusive, it.Outcome));
        Assert.All(results, it => Assert.Empty(it.Values));
        Assert.Contains("Bare metal has no yield strength with a source", results[0].Explanation);
        Assert.Contains("can't be read on 2% of the surface", results[1].Explanation);
        Assert.Contains("pushes in several directions", results[4].Explanation);
        Assert.Equal("The supports don't hold the part still.", results[6].Explanation);
    }

    [Fact]
    public void A_wall_under_four_voxels_leaves_no_number()
    {
        var result = SimulationChecks.MaxStress(On(Wall(1.5), Wall(1)), Peak, 100);
        Assert.Empty(result.Values);
        Assert.Contains("a wall about 1 mm thick at (1, 2, 3) mm, which is less than 4 voxels", result.Explanation);
        Assert.Contains("Use 0.25 mm voxels or smaller", result.Explanation);
        Assert.Empty(SimulationChecks.Deflection(On(Wall(1)), 0.1, Vector3.Zero, 1).Values);
        Assert.Empty(SimulationChecks.Deflection(On(Wall(double.NaN, isParallel: false)), 0.1, Vector3.Zero, 1).Values);
        // A blade is the edge of something thicker.
        Assert.Single(SimulationChecks.MaxStress(On(Wall(1, isParallel: false)), Peak, 100).Values);
    }
}
