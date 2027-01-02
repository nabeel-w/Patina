using System.Numerics;
using Patina.Checks.Materials;
using Xunit;

namespace Patina.Checks.Tests;

public sealed class SimulationChecksTests
{
    private static readonly Material Easy = new("easy", "Easy metal") { YieldStrength = new SourcedValue(200, "MPa", "none", "our example") };

    private static readonly PeakStress Peak = new(Same(50, new Vector3(5, 20, 5.5f)), 0);

    /// <summary>A part that hardly moves and is far from bending for good. Easy metal does so from 200 MPa.</summary>
    private static readonly WholePart Whole = new(50, new Vector3(5, 20, 5.5f), 0, 0.1, 100, 200, _ => []);

    private static TwoSizes Same(double value, Vector3 at = default) => new(value, value, at, 0);

    private static SimulatedLoad On() => new("shelf load", 0.5, "Test solver 1");

    [Fact]
    public void A_number_shown_without_a_requirement_has_the_doubts_of_the_checks()
    {
        var agrees = new TwoSizes(100, 95, default, 0.05);
        Assert.Null(SimulationChecks.StressDoubt(On(), new PeakStress(agrees, 0), out var usable));
        Assert.True(usable);
        Assert.Null(SimulationChecks.MovementDoubt(On(), agrees, out _));

        PeakStress[] doubtful = [
            new(agrees, 0, CornerMm: new(1, 2, 3)), new(agrees, 0, SupportMm: new(1, 2, 3)),
            new(new TwoSizes(100, 80, default, 0.2), 0), new(new TwoSizes(100, null, default, 0, "Too thin."), 0)];
        foreach (var peak in doubtful)
        {
            var doubt = SimulationChecks.StressDoubt(On(), peak, out usable);
            Assert.True(usable);
            Assert.Contains($" {doubt} ", SimulationChecks.MaxStress(On(), peak, Whole, 1000).Explanation);
        }

        // Too much unread, or no number at all. Then the check has no value either.
        foreach (var peak in new PeakStress[] { new(agrees, 0.05), new(new TwoSizes(double.NaN, 95, default, 0), 0) })
        {
            Assert.Equal(SimulationChecks.MaxStress(On(), peak, Whole, 1000).Explanation, SimulationChecks.StressDoubt(On(), peak, out usable));
            Assert.False(usable);
        }
    }

    private static SimulatedLoad Warm() =>
        On() with { Warmth = new(20, "Easy metal", new SourcedValue(16, "10^-6/K", "our condition", "our example"), "Test heat solver 1", HeldMPa: 250) };

    [Theory]
    [InlineData(0.1)]
    [InlineData(50)]
    [InlineData(5000)]
    public void Nothing_passes_or_fails_with_the_parts_temperatures_in_the_load(double megapascals)
    {
        // Decision 53. The same numbers pass or fail without them.
        var warm = Warm();
        var peak = new PeakStress(Same(megapascals), 0);
        CheckResult[] All(SimulatedLoad on) => [
            SimulationChecks.MaxStress(on, peak, Whole, 100), SimulationChecks.SafetyFactor(on, peak, Whole, Easy, 2),
            SimulationChecks.Deflection(on, Same(megapascals / 1000), Whole, 0.1), SimulationChecks.Stiffness(on, 10, 10, Same(megapascals / 1000), Whole, 100)];
        Assert.Contains(All(On()), it => it.Outcome != Outcome.Inconclusive);
        Assert.All(All(warm), it =>
        {
            Assert.Equal(Outcome.Inconclusive, it.Outcome);
            // Only says that there is no doubt about the number (decision 54).
            Assert.Equal(OpenBecause.Undecided, it.Because);
            Assert.Single(it.Values);
            Assert.Contains("stress from temperature is still being tested. Don't rely on this number.", it.Explanation);
            Assert.Contains("no stress at 20 degC. Thermal expansion of Easy metal: 16 × 10^-6/K", it.Method);
            Assert.Contains("(our condition. our example)", it.Method);
        });
    }

    [Fact]
    public void With_the_parts_temperatures_the_same_doubts_are_named_as_without_them()
    {
        var limit = 100.0;
        CheckResult Moved(WholePart whole) => SimulationChecks.Deflection(Warm(), Same(0.05), whole, limit);
        foreach (var (whole, why) in new (WholePart, string)[]
        {
            (Whole with { HighestMPa = 300 }, "the material may bend for good from 200 MPa"),
            (Whole with { YieldMPa = null }, "has no yield strength with a source"),
            (Whole with { UnreadShare = 0.3 }, "can't be read on 30% of the whole surface"),
        })
        {
            var found = Moved(whole);
            Assert.Equal((Outcome.Inconclusive, null), (found.Outcome, found.Because));
            Assert.Contains(why, found.Explanation);
            Assert.Contains("Even then the result stays inconclusive for now", found.Explanation);
        }
        Assert.Equal(OpenBecause.Undecided, Moved(Whole).Because);
        // Far over its limit, but a thin wall can get stiffer as it moves.
        limit = 0.01;
        Assert.Equal(OpenBecause.Undecided, Moved(Whole).Because);
        var thin = Moved(Whole with { WallsThinnerThan = _ => [new ThinPlace(0.1, 0.1, 0.1, new(1, 2, 3), default, default, 50, true)] });
        Assert.Equal((Outcome.Inconclusive, null), (thin.Outcome, thin.Because));
        Assert.Contains("gets stiffer as it moves", thin.Explanation);
    }

    [Fact]
    public void A_doubtful_number_with_the_parts_temperatures_says_that_settling_the_doubt_is_not_enough()
    {
        var corner = new PeakStress(Same(50), 0, CornerMm: new(1, 2, 3));
        Assert.Contains("Even then the result stays inconclusive for now", SimulationChecks.MaxStress(Warm(), corner, Whole, 100).Explanation);
        Assert.DoesNotContain("Even then", SimulationChecks.MaxStress(On(), corner, Whole, 100).Explanation);
    }

    [Fact]
    public void A_part_that_its_warmth_does_not_stress_has_no_safety_factor()
    {
        // What the solver leaves of no stress, which can be very different at the two voxel sizes. At most 0.01% of 250 MPa.
        PeakStress[] none = [new(Same(0), 0), new(new TwoSizes(0.0001, 0.0009, Vector3.Zero, 8), 0), new(Same(0.025), 0, CornerMm: new(1, 2, 3))];
        Assert.All(none, it =>
        {
            var found = SimulationChecks.SafetyFactor(Warm(), it, Whole, Easy, 2);
            Assert.Equal(Outcome.Inconclusive, found.Outcome);
            Assert.Empty(found.Values);
            Assert.Contains("almost no stress", found.Explanation);
            // Nothing about the part or the voxels would settle it.
            Assert.Null(SimulationChecks.StressDoubt(Warm(), it, out var usable));
            Assert.True(usable);
        });
        Assert.Single(SimulationChecks.SafetyFactor(Warm(), new PeakStress(Same(0.026), 0), Whole, Easy, 2).Values);
        Assert.Contains("depends too much on the voxels", SimulationChecks.StressDoubt(On(), none[1], out _));
    }

    [Fact]
    public void Only_a_number_that_smaller_voxels_could_settle_says_that_it_depends_on_them()
    {
        TwoSizes differs = new(50, 40, Vector3.Zero, 0.2), alone = new(50, null, Vector3.Zero, 0, "No.");
        CheckResult Stress(TwoSizes mpa, Vector3? corner = null, Vector3? support = null) =>
            SimulationChecks.MaxStress(On(), new PeakStress(mpa, 0, CornerMm: corner, SupportMm: support), Whole, 100);
        Assert.All([Stress(differs), Stress(alone), SimulationChecks.Deflection(On(), differs, Whole, 100)], it =>
            Assert.Equal((Outcome.Inconclusive, null, true), (it.Outcome, it.Because, it.DependsOnVoxels)));
        // Beside a corner or a support the stress would only grow, and the others have no such doubt.
        Assert.All([Stress(differs, corner: Vector3.One), Stress(differs, support: Vector3.One), Stress(Same(50)), Stress(Same(95)), Stress(Same(200))], it =>
            Assert.False(it.DependsOnVoxels));
    }

    [Theory]
    [InlineData(1)]
    [InlineData(60)]
    [InlineData(5000)]
    public void The_stress_away_from_a_sharp_place_is_shown_and_decides_nothing(double awayMPa)
    {
        // Row 40 in docs/decisions.md: a stress beside a sharp place never passes or fails, whatever it is elsewhere.
        foreach (var highest in new[] { 1.0, 50, 9000 })
            foreach (var peak in new PeakStress[] { new(Same(highest), 0, CornerMm: new(1, 2, 3)), new(Same(highest), 0, SupportMm: new(1, 2, 3)) })
            {
                var shown = peak with { Away = Same(awayMPa, new Vector3(7, 8, 9)) };
                foreach (var (plain, more) in new[] {
                    (SimulationChecks.MaxStress(On(), peak, Whole, 50), SimulationChecks.MaxStress(On(), shown, Whole, 50)),
                    (SimulationChecks.SafetyFactor(On(), peak, Whole, Easy, 4), SimulationChecks.SafetyFactor(On(), shown, Whole, Easy, 4)) })
                {
                    Assert.Equal((Outcome.Inconclusive, null, false), (more.Outcome, more.Because, more.DependsOnVoxels));
                    Assert.Equal(plain.Values, more.Values);
                    Assert.Equal(plain.Places, more.Places);
                    Assert.StartsWith(plain.Explanation + " Away from such places the highest stress is ", more.Explanation);
                    Assert.Contains("at (7, 8, 9) mm", more.Explanation);
                    Assert.EndsWith(awayMPa > 50 ? "misses what is asked for too, so make the part stronger there as well." : "but the stress beside a sharp place can still grow past it, so it is no pass.", more.Explanation);
                }
            }
        // Without a sharp place the highest stress is the answer, and with its temperatures nothing is known well enough.
        Assert.DoesNotContain("Away from", SimulationChecks.MaxStress(On(), Peak with { Away = Same(awayMPa) }, Whole, 50).Explanation);
        Assert.DoesNotContain("Away from", SimulationChecks.MaxStress(Warm(), new PeakStress(Same(50), 0, CornerMm: Vector3.One) { Away = Same(awayMPa) }, Whole, 50).Explanation);
    }

    [Fact]
    public void A_warm_part_that_moves_far_is_not_left_open_for_the_design_to_settle()
    {
        var far = Whole with { MovedMm = Whole.LongestSideMm / 5 };
        var (warm, other) = (SimulationChecks.MaxStress(Warm(), Peak, far, 100), SimulationChecks.MaxStress(On(), Peak, far, 100));
        Assert.Equal((Outcome.Inconclusive, null), (warm.Outcome, warm.Because));
        Assert.Contains("Even then the result stays inconclusive for now", warm.Explanation);
        Assert.Equal((Outcome.Inconclusive, OpenBecause.Bends), (other.Outcome, other.Because));
        Assert.DoesNotContain("Even then", other.Explanation);
    }

    private static ThinPlace Wall(double mm, bool isParallel = true) =>
        new(mm, mm, mm, new Vector3(1, 2, 3), Vector3.Zero, Vector3.One, 100, isParallel);

    [Fact]
    public void A_simulation_names_its_highest_stress_and_any_sharp_corner_beside_it()
    {
        var plain = SimulationChecks.MaxStress(On(), Peak, Whole, 100);
        Assert.Equal([new CheckPlace(new Vector3(5, 20, 5.5f), 1.5)], plain.Places);
        var corner = SimulationChecks.SafetyFactor(On(), Peak with { CornerMm = new Vector3(6, 20, 5) }, Whole, Easy, 2);
        Assert.Equal([new Vector3(5, 20, 5.5f), new Vector3(6, 20, 5)], corner.Places.Select(it => it.PositionMm));
        var moved = SimulationChecks.Deflection(On(), Same(0.2, new Vector3(1, 2, 3)), Whole, 0.5);
        Assert.Equal(new Vector3(1, 2, 3), Assert.Single(moved.Places).PositionMm);
        Assert.Empty(SimulationChecks.NoAnswer("max_stress", "No.").Places);
    }

    [Fact]
    public void A_stress_field_marks_what_could_be_highest_and_can_not_be_trusted()
    {
        // Highest 100: 60 is below 70% of it, so it is never marked. 90 is close to the highest, and is marked if the two sizes
        // differ by more than 10 MPa there, or it is beside something sharp.
        double[] fine = [100, 60, 90, 90, 90, double.NaN];
        double[] coarse = [95, 20, 85, 70, double.NaN, 1];
        var field = StressField.Of(fine, coarse, i => i == 0);
        Assert.Equal(100, field.HighestMPa);
        Assert.Equal([true, false, false, true, true, true], field.Unsure);
        Assert.True(float.IsNaN(field.VonMisesMPa[5]));
        Assert.Equal(90f, field.VonMisesMPa[2]);

        // Without the larger voxels, everything that could be highest is unsure.
        Assert.Equal([true, false, true, true, true, true], StressField.Of(fine, null, _ => false).Unsure);
        Assert.Throws<ArgumentException>(() => StressField.Of(fine, [1, 2], _ => false));
    }

    [Fact]
    public void A_stress_field_is_written_as_floats_then_one_byte_each()
    {
        var bytes = StressField.Of([2.5, double.NaN], [2.5, 1], _ => false).ToBytes();
        Assert.Equal(10, bytes.Length);
        Assert.Equal(2.5f, BitConverter.ToSingle(bytes, 0));
        Assert.True(float.IsNaN(BitConverter.ToSingle(bytes, 4)));
        Assert.Equal([0, 1], bytes[8..]);
        Assert.Equal(0, StressField.Of([], null, _ => false).HighestMPa);
    }

    private static CheckResult[] AllFour(double stress, double moved, WholePart whole) =>
    [
        SimulationChecks.SafetyFactor(On(), Peak with { MPa = Same(stress) }, whole, Easy, 2),
        SimulationChecks.MaxStress(On(), Peak with { MPa = Same(stress) }, whole, 100),
        SimulationChecks.Deflection(On(), Same(moved), whole, 1),
        SimulationChecks.Stiffness(On(), 100, 100, Same(moved), whole, 100), // 100 N, so 1 mm is the limit here too.
    ];

    // Every limit is 100 MPa or 1 mm, and 10% has to be left over.
    [Theory]
    [InlineData(0.01, Outcome.Pass)]
    [InlineData(0.909, Outcome.Pass)]
    [InlineData(0.910, Outcome.Inconclusive)]
    [InlineData(0.999, Outcome.Inconclusive)]
    [InlineData(1.001, Outcome.Inconclusive)]
    [InlineData(1.099, Outcome.Inconclusive)]
    [InlineData(1.101, Outcome.Fail)]
    [InlineData(100, Outcome.Fail)]
    public void A_number_passes_or_fails_only_with_a_tenth_to_spare(double share, Outcome expected)
    {
        Assert.Equal(1.1, SimulationChecks.Spare); // Decision 40.
        var results = AllFour(100 * share, share, Whole);
        Assert.Equal(["safety_factor", "max_stress", "deflection", "stiffness"], results.Select(it => it.Check));
        Assert.All(results, it => Assert.Equal(expected, it.Outcome));
        Assert.All(results, it => Assert.Single(it.Values));
        Assert.All(results, it => Assert.Contains("Test solver 1", it.Method));
        Assert.All(results, it => Assert.Null(it.FinerVoxelSizeMm)); // Patina doesn't build again only for a simulation.
        Assert.All(results, it => Assert.Contains(expected switch
        {
            Outcome.Pass => "buckling, repeated loads and impact aren't included",
            Outcome.Fail => "It misses that by more than the 10%",
            _ => "too close to call",
        }, it.Explanation));
        Assert.All(results, it => Assert.Equal(expected == Outcome.Inconclusive ? OpenBecause.Close : null, it.Because));
    }

    // The limits are met with a lot to spare, but the simulation assumes a part that springs back. Yield is 200 MPa.
    [Theory]
    [InlineData(160, true)] // 80% of it.
    [InlineData(160.1, false)]
    [InlineData(1e6, false)]
    [InlineData(double.NaN, false)]
    public void Nothing_passes_if_the_part_could_bend_for_good_anywhere(double highest, bool passes)
    {
        var results = AllFour(1, 0.01, Whole with { HighestMPa = highest });
        Assert.All(results, it => Assert.Equal(passes ? Outcome.Pass : Outcome.Inconclusive, it.Outcome));
        if (!passes)
        {
            Assert.All(results, it => Assert.Contains("the material may bend for good from 200 MPa", it.Explanation));
            Assert.All(results, it => Assert.Equal(OpenBecause.Bends, it.Because));
        }
        // It would only move further, or be stressed more, than the number says. So a fail stays one.
        Assert.All(AllFour(1000, 5, Whole with { HighestMPa = highest }), it => Assert.Equal(Outcome.Fail, it.Outcome));
    }

    [Fact]
    public void Nothing_passes_if_it_is_not_known_whether_the_part_springs_back()
    {
        var bare = AllFour(1, 0.01, Whole with { YieldMPa = null });
        Assert.All(bare, it => Assert.Equal(Outcome.Inconclusive, it.Outcome));
        Assert.All(bare, it => Assert.Contains("no yield strength with a source", it.Explanation));
        Assert.All(bare, it => Assert.Null(it.Because)); // The design can't settle that.
        Assert.All(AllFour(1, 0.01, Whole with { UnreadShare = 0.01 }), it => Assert.Equal(Outcome.Pass, it.Outcome));
        foreach (var share in new[] { 0.02, double.NaN })
        {
            var unread = AllFour(1, 0.01, Whole with { UnreadShare = share });
            Assert.All(unread, it => Assert.Equal(Outcome.Inconclusive, it.Outcome));
            Assert.All(unread, it => Assert.Contains("of the whole surface", it.Explanation));
            Assert.All(unread, it => Assert.Contains("Use 0.25 mm voxels", it.Explanation));
        }
    }

    // The part moves by 1 mm. A plate held all round then gets stiffer if it is thinner than 4 mm.
    [Theory]
    [InlineData(4, true, Outcome.Fail)]
    [InlineData(3.9, true, Outcome.Inconclusive)]
    [InlineData(3.9, false, Outcome.Fail)] // An edge, not a wall.
    [InlineData(double.NaN, true, Outcome.Inconclusive)]
    public void Nothing_fails_for_sure_if_a_wall_moves_by_much_of_its_thickness(double wallMm, bool isWall, Outcome expected)
    {
        var asked = new List<double>();
        var whole = Whole with
        {
            MovedMm = 1,
            WallsThinnerThan = mm =>
            {
                asked.Add(mm);
                return wallMm >= mm ? [] : [Wall(wallMm, isWall)];
            },
        };
        if (double.IsNaN(wallMm))
            whole = whole with { WallsThinnerThan = _ => [Wall(wallMm)] };
        Assert.All(AllFour(1000, 5, whole), it => Assert.Equal(expected, it.Outcome));
        Assert.All(asked, it => Assert.Equal(4, it));
        // It moves less than the simulation says, so a pass stays one, and nothing has to be measured for it.
        asked.Clear();
        Assert.All(AllFour(1, 0.01, whole), it => Assert.Equal(Outcome.Pass, it.Outcome));
        Assert.Empty(asked);
    }

    // The longest side is 100 mm.
    [Theory]
    [InlineData(10, true)]
    [InlineData(10.01, false)]
    public void Nothing_passes_or_fails_if_the_part_moves_too_far(double moved, bool isDecided)
    {
        CheckResult[] results = [.. AllFour(1, 0.01, Whole with { MovedMm = moved }), .. AllFour(1000, 5, Whole with { MovedMm = moved })];
        Assert.All(results, it => Assert.Equal(isDecided, it.Outcome != Outcome.Inconclusive));
        if (!isDecided)
            Assert.All(results, it => Assert.Contains("more than 10% of its longest side of 100 mm", it.Explanation));
        foreach (var unknown in new[] { Whole with { MovedMm = double.NaN }, Whole with { LongestSideMm = 0 }, Whole with { LongestSideMm = double.NaN } })
            Assert.All(AllFour(1, 0.01, unknown), it => Assert.Equal(Outcome.Inconclusive, it.Outcome));
    }

    [Fact]
    public void At_the_largest_movement_the_simple_theory_of_a_bent_strip_is_a_hundredth_off()
    {
        // Bisshopp and Drucker (1945): a strip of length 1 held at one end, with a force across its other end. The force f stands for
        // F L² / (E I), so the simple theory moves it by f / 3. Exactly, θ'' = -f cos θ, with θ = 0 where it is held and θ' = 0 at its end.
        const double force = 3 * SimulationChecks.MostMovement;
        var (low, high) = (0.0, force);
        for (var i = 0; i < 60; i++)
        {
            var middle = (low + high) / 2;
            (low, high) = Bend(middle).Bending > 0 ? (low, middle) : (middle, high);
        }
        Assert.Equal(1.01, SimulationChecks.MostMovement / Bend(low).Moved, 0.001);

        static (double Bending, double Moved) Bend(double bending)
        {
            const int steps = 10_000;
            var (angle, moved) = (0.0, 0.0);
            for (var i = 0; i < steps; i++)
            {
                // The middle of each step.
                var there = angle + (bending / steps / 2);
                var halfway = bending - (force * Math.Cos(angle) / steps / 2);
                angle += halfway / steps;
                moved += Math.Sin(there) / steps;
                bending -= force * Math.Cos(there) / steps;
            }
            return (bending, moved);
        }
    }

    [Fact]
    public void Says_what_it_found_and_where()
    {
        var factor = SimulationChecks.SafetyFactor(On(), Peak, Whole, Easy, 2);
        Assert.Equal([4.0], factor.Values);
        Assert.StartsWith("Under the load \"shelf load\", the simulation gives a safety factor of 4, with a stress of 50 MPa at (5, 20, 5.5) mm. At least 2 is asked for.", factor.Explanation);
        Assert.Contains("200 MPa (our example)", factor.Method);

        var stress = SimulationChecks.MaxStress(On(), Peak, Whole, 123.456);
        Assert.Equal(("MPa", 50.0), (stress.Unit, stress.Values[0]));
        Assert.Contains("At most 123 MPa", stress.Explanation);

        var moved = SimulationChecks.Deflection(On(), Same(0.012345, new Vector3(60, 5, 10)), Whole, 0.2);
        Assert.Equal(("mm", 0.012345), (moved.Unit, moved.Values[0]));
        Assert.Contains("a movement of 0.0123 mm at (60, 5, 10) mm. At most 0.2 mm", moved.Explanation);

        var stiffness = SimulationChecks.Stiffness(On(), 500, 510, Same(0.25), Whole, 1000);
        Assert.Equal(("N/mm", 2000.0), (stiffness.Unit, stiffness.Values[0]));
        Assert.Contains("500 N moves the loaded region by 0.25 mm", stiffness.Explanation);
    }

    [Fact]
    public void Gives_no_number_where_there_is_none_to_trust()
    {
        CheckResult[] results =
        [
            SimulationChecks.SafetyFactor(On(), Peak, Whole, new Material("bare", "Bare metal"), 2),
            SimulationChecks.SafetyFactor(On(), Peak with { UnreadShare = 0.02 }, Whole, Easy, 2),
            SimulationChecks.MaxStress(On(), Peak with { MPa = Same(double.NaN) }, Whole, 100),
            SimulationChecks.Deflection(On(), new TwoSizes(1, double.PositiveInfinity, default, 0), Whole, 1),
            SimulationChecks.Stiffness(On(), 10, 500, Same(0.1), Whole, 100), // A pressure all around.
            SimulationChecks.Stiffness(On(), 100, 100, Same(0), Whole, 100),
            SimulationChecks.NoAnswer("max_stress", "The supports don't hold the part still."),
        ];
        Assert.All(results, it => Assert.Equal(Outcome.Inconclusive, it.Outcome));
        Assert.All(results, it => Assert.Empty(it.Values));
        Assert.Contains("Bare metal has no yield strength with a source", results[0].Explanation);
        Assert.Contains("can't be read on 2% of the surface", results[1].Explanation);
        Assert.Contains("pushes in several directions", results[4].Explanation);
        Assert.Equal("The supports don't hold the part still.", results[6].Explanation);
    }

    [Theory]
    [InlineData(100, 90, true)] // Exactly 10%.
    [InlineData(100, 110, true)]
    [InlineData(100, 89.9, false)]
    [InlineData(100, 110.1, false)]
    [InlineData(0, 0, true)]
    [InlineData(0, 1, false)]
    public void Two_voxel_sizes_may_differ_by_a_tenth(double fine, double coarse, bool agree)
    {
        var found = new TwoSizes(fine, coarse, default, fine == coarse ? 0 : fine == 0 ? 1 : Math.Abs(fine - coarse) / fine);
        CheckResult[] results =
        [
            SimulationChecks.MaxStress(On(), Peak with { MPa = found }, Whole, 200),
            SimulationChecks.SafetyFactor(On(), Peak with { MPa = found }, Whole, Easy, 1.2),
            SimulationChecks.Deflection(On(), found, Whole, 1),
        ];
        // Every limit is missed or met by far, so only the two sizes can leave it open.
        Assert.All(results, it => Assert.Equal(agree, it.Outcome != Outcome.Inconclusive));
        Assert.All(results, it => Assert.Equal(!agree, it.Explanation.Contains("Don't rely on this number")));
        Assert.All(results, it => Assert.Equal(!agree, it.Explanation.Contains("Use 0.25 mm voxels or smaller")));
        Assert.All(results, it => Assert.Equal(!agree, it.Explanation.Contains("with 1 mm voxels it is")));
    }

    [Fact]
    public void Two_voxel_sizes_are_compared_at_every_place_close_to_the_highest()
    {
        // About the same highest, but at the first place the stress went from 65 to 100.
        double[] fine = [100, 92, 50, double.NaN];
        Assert.Equal(0.35, TwoSizes.Compare(100, 92, default, fine, [65, 92, 50, 1]).Difference, 1e-12);
        // Lower stresses may differ, and so may places that couldn't be read.
        Assert.Equal(0.02, TwoSizes.Compare(100, 98, default, fine, [98, 92, 5, 1]).Difference, 1e-12);
        // The highest of the larger voxels is somewhere else.
        Assert.Equal(0.3, TwoSizes.Compare(100, 130, default, fine, [98, 92, 130, 1]).Difference, 1e-12);
        Assert.Equal(1, TwoSizes.Compare(0, 1, default, [0], [1]).Difference);
        Assert.Equal(0, TwoSizes.Compare(0, 0, default, [0], [0]).Difference);

        var unread = TwoSizes.Compare(100, 92, default, fine, [double.NaN, 92, 50, 1]);
        Assert.Null(unread.Coarse);
        Assert.Contains("too thin", unread.NotCompared);
    }

    [Fact]
    public void Says_so_if_there_is_nothing_to_compare_with_or_only_the_places_differ()
    {
        var alone = SimulationChecks.MaxStress(On(), Peak with { MPa = new TwoSizes(50, null, default, 0, "The region tip is too small.") }, Whole, 100);
        Assert.Equal([50.0], alone.Values);
        Assert.Contains("couldn't be compared with 1 mm voxels, to see how much it depends on them: The region tip is too small.", alone.Explanation);
        var places = SimulationChecks.MaxStress(On(), Peak with { MPa = new TwoSizes(100, 92, default, 0.35) }, Whole, 200);
        Assert.Contains("with 1 mm voxels it is 92 MPa, and they differ by up to 35%", places.Explanation);
        Assert.All([alone, places], it => Assert.Equal(Outcome.Inconclusive, it.Outcome));
    }

    [Fact]
    public void A_stress_that_keeps_growing_is_never_trusted_even_if_both_sizes_agree()
    {
        var corner = SimulationChecks.SafetyFactor(On(), Peak with { CornerMm = new Vector3(1, 2, 3) }, Whole, Easy, 2);
        Assert.Contains("at (1, 2, 3) mm it is beside an inside corner that is sharp, or has a radius under about 1.5 mm", corner.Explanation);
        Assert.Contains("Add a fillet", corner.Explanation);
        Assert.Contains("use 0.25 mm voxels", corner.Explanation); // An agent only uses smaller ones if a size is named.
        Assert.Null(corner.Because);
        var support = SimulationChecks.MaxStress(On(), Peak with { SupportMm = new Vector3(1, 2, 3) }, Whole, 100);
        Assert.Contains("at (1, 2, 3) mm it is at the edge of what a support holds", support.Explanation);
        Assert.All([corner, support], it => Assert.Contains("Don't rely on this number", it.Explanation));
        Assert.All([corner, support], it => Assert.Equal(Outcome.Inconclusive, it.Outcome));
    }

    [Fact]
    public void A_part_too_fine_for_the_voxels_is_not_simulated()
    {
        Assert.Equal(4, SimulationChecks.LeastVoxelsAcross); // From docs/verification.md.
        var wall = SimulationChecks.TooFine([Wall(1.5), Wall(1)], []);
        Assert.Contains("a wall about 1 mm thick at (1, 2, 3) mm, which is less than 4 voxels", wall);
        Assert.Contains("It needs voxels of 0.25 mm or less", wall);
        var gap = SimulationChecks.TooFine([], [Wall(0.6)]);
        Assert.Contains("a gap or hole about 0.6 mm wide at (1, 2, 3) mm, which is less than 3 voxels", gap);
        Assert.Contains("It needs voxels of 0.2 mm or less", gap);
        Assert.Contains("could not be measured", SimulationChecks.TooFine([Wall(double.NaN, isParallel: false)], []));

        Assert.Null(SimulationChecks.TooFine([], []));
        Assert.Null(SimulationChecks.TooFine([Wall(1, isParallel: false)], [Wall(1, isParallel: false)])); // An edge and a corner.
        Assert.Null(SimulationChecks.TooFine([Wall(11)], [])); // 100 mm², so a sliver.
        // A plate of 2 mm measures 1.92 mm at this size.
        Assert.InRange(SimulationChecks.WallsToFind(0.5), 1.85, 1.91);
        Assert.Equal(1.5, SimulationChecks.GapsToFind(0.5));
    }

    [Fact]
    public void A_temperature_field_counts_doubts_from_the_coldest_given_temperature()
    {
        // 20 degC is given. The hottest is 70, so anything from 55 up could become the hottest.
        double[] fine = [70, 60, 50, double.NaN, 21];
        double[] coarse = [69, 50, 40, 30, 21];
        var field = TemperatureField.Of(fine, coarse, 20);
        Assert.Equal([false, true, false, true, false], field.Unsure);
        Assert.Equal(21, field.LowestCelsius);
        Assert.Equal(70, field.HighestCelsius);
        Assert.True(float.IsNaN(field.Celsius[3]));
        Assert.Equal([true, true, false, true, false], TemperatureField.Of(fine, null, 20).Unsure);
        Assert.Equal(10, TemperatureField.Of([2.5, double.NaN], null, 0).ToBytes().Length);
        Assert.Throws<ArgumentException>(() => TemperatureField.Of(fine, [1, 2], 20));
        Assert.Equal((0, 0), (TemperatureField.Of([], null, 20).LowestCelsius, TemperatureField.Of([], null, 20).HighestCelsius));
        // Cooled below every given temperature, it counts from its own coldest place: 10 to 14, so 12.8 and up could be hottest.
        Assert.Equal([true, false, false], TemperatureField.Of([14, 13, 10], [12, 13, 10], 20).Unsure);
    }

    private static readonly Material Dense = Easy with { Density = new SourcedValue(4.4, "g/cm^3", "none", "our example") };

    private static CheckResult Frequency(TwoSizes hz, double min, string? carries = "nothing", IReadOnlyList<ThinPlace>? walls = null) =>
        SimulationChecks.MinFrequency(0.5, "Test solver 1", Dense, hz, carries, walls ?? [], min);

    [Fact]
    public void A_frequency_passes_or_fails_only_by_decision_57()
    {
        Assert.Equal(Outcome.Pass, Frequency(Same(110.1), 100).Outcome);
        Assert.Equal((Outcome.Inconclusive, OpenBecause.Close), (Frequency(Same(109.9), 100).Outcome, Frequency(Same(109.9), 100).Because));
        Assert.Equal((Outcome.Inconclusive, OpenBecause.Close), (Frequency(Same(91), 100).Outcome, Frequency(Same(91), 100).Because));
        Assert.Equal(Outcome.Fail, Frequency(Same(90.9), 100).Outcome);
        Assert.All([Frequency(Same(1000), 100), Frequency(Same(10), 100)], it => Assert.Contains("takes what holds the part as rigid", it.Explanation));

        ThinPlace wall = new(1.4, 1.4, 20, new Vector3(1, 2, 3), default, default, 100, true);
        foreach (var hz in new[] { 10.0, 1000 })
        {
            CheckResult[] doubtful = [
                Frequency(Same(hz), 100, carries: null), Frequency(Same(hz), 100, walls: [wall]),
                Frequency(new TwoSizes(hz, hz * 0.8, default, 0.2), 100), Frequency(new TwoSizes(hz, null, default, 0, "Too small."), 100)];
            Assert.All(doubtful, it => Assert.Equal((Outcome.Inconclusive, (OpenBecause?)null), (it.Outcome, it.Because)));
            Assert.All(doubtful, it => Assert.Equal([hz], it.Values));
            Assert.Contains("doesn't say what the part carries", doubtful[0].Explanation);
            Assert.Contains("less than 6 voxels", doubtful[1].Explanation);
            // Smaller voxels don't say what the part carries.
            Assert.Equal([false, true, true, true], doubtful.Select(it => it.DependsOnVoxels));
        }
        Assert.Empty(Frequency(Same(double.NaN), 100).Values);
        Assert.Empty(Frequency(Same(0), 100).Values);
        Assert.Contains("Density of Easy metal: 4.4 g/cm^3 (our example)", Frequency(Same(110), 100).Method);
    }

    [Fact]
    public void Buckling_can_fail_and_never_passes()
    {
        ThinPlace wall = new(2.4, 2.4, 20, new Vector3(1, 2, 3), default, default, 100, true);
        CheckResult Of(TwoSizes times, double min = 3, bool thin = false, double moved = 0.1) => SimulationChecks.Buckling(On(), times, thin ? [wall] : [], moved, 100, min);
        foreach (var times in new[] { 0.5, 2.8, 3.1, 3.4, 50, 1000 })
            foreach (var thin in new[] { false, true })
            {
                var it = Of(Same(times), thin: thin);
                Assert.Equal(times * 1.1 <= 3 ? Outcome.Fail : Outcome.Inconclusive, it.Outcome);
                Assert.Equal(thin, it.Explanation.Contains("up to a fifth too high"));
            }
        Assert.Equal(OpenBecause.Undecided, Of(Same(5)).Because);
        Assert.Equal(OpenBecause.Close, Of(Same(2.9)).Because);
        // The number can be too high, so nothing says that it meets its limit.
        Assert.Null(Of(Same(5), thin: true).Because);
        Assert.Contains("perfectly straight", Of(Same(5)).Explanation);

        Assert.Equal(Outcome.Inconclusive, Of(new TwoSizes(1, 1.3, default, 0.3)).Outcome);
        Assert.Equal((Outcome.Inconclusive, OpenBecause.Bends), (Of(Same(1), moved: 10.1).Outcome, Of(Same(1), moved: 10.1).Because));
        // It isn't looked for above 1,000 times, so nothing can miss a limit there.
        var most = Of(Same(1000), min: 5000);
        Assert.Equal((Outcome.Inconclusive, (OpenBecause?)null), (most.Outcome, most.Because));
        Assert.Contains("no buckling before 1000 times", most.Explanation);
        Assert.Empty(Of(Same(double.NaN)).Values);
    }

    [Fact]
    public void The_fatigue_formula_gives_the_published_example()
    {
        // Norton, "Machine Design", example 6-5, in ksi: https://www.me.psu.edu/sommer/me360/n06_fatigue.pdf. The limit is decision 59.
        Assert.Equal(1.88, Formulas.FatigueFormulas.Factor(8.71, 10.62, 21.84, 80), 1.88 * 0.01);
        Assert.Equal(2, Formulas.FatigueFormulas.Factor(50, 0, 100, 200));
        Assert.Equal(2, Formulas.FatigueFormulas.Factor(0, 100, 100, 200));
    }

    [Fact]
    public void A_load_that_repeats_never_passes_or_fails()
    {
        CheckResult Of(PeakStress peak, bool reverses, double min) => SimulationChecks.Fatigue(On(), peak, Easy, reverses, 80, "for 10,000,000 times, from requirements.yaml: our example", min);
        foreach (var min in new[] { 1, 1000 })
        {
            // 50 MPa against 80 and a yield strength of 200.
            Assert.Equal(1.6, Assert.Single(Of(Peak, true, min).Values), 1e-9);
            Assert.Equal(1 / ((25 / 80.0) + (25 / 200.0)), Assert.Single(Of(Peak, false, min).Values), 1e-9);
            Assert.All([Of(Peak, true, min), Of(Peak, false, min)], it => Assert.Equal((Outcome.Inconclusive, OpenBecause.Undecided), (it.Outcome, it.Because)));
            var corner = Of(Peak with { CornerMm = new Vector3(1, 2, 3) }, true, min);
            Assert.Equal((Outcome.Inconclusive, (OpenBecause?)null), (corner.Outcome, corner.Because));
        }
        Assert.Contains("nothing about how long the part lasts", Of(Peak, true, 1).Explanation);
        Assert.Contains("our example", Of(Peak, true, 1).Method);
        Assert.Empty(Of(Peak with { MPa = Same(0) }, true, 1).Values);
        Assert.Empty(SimulationChecks.Fatigue(On(), Peak, new Material("bare", "Bare metal"), true, 80, "", 1).Values);
    }

    [Fact]
    public void A_maximum_temperature_is_never_passed_or_failed_yet()
    {
        var on = new SimulatedHeat(0.5, "Test heat solver 1");
        var hottest = new HottestTemperature(new TwoSizes(50, 49, new Vector3(60, 5, 5), 0.02), 20, 0);
        foreach (var limit in new[] { 10.0, 1000 })
        {
            var result = SimulationChecks.MaxTemperature(on, hottest, limit);
            Assert.Equal((Outcome.Inconclusive, OpenBecause.Undecided), (result.Outcome, result.Because));
            Assert.Equal([70.0], result.Values);
            Assert.Equal("degC", result.Unit);
            Assert.Contains("a temperature of 70 degC at (60, 5, 5) mm", result.Explanation);
            Assert.Contains("simulation is still being tested", result.Explanation);
            Assert.StartsWith("Highest temperature on the surface", result.Method);
            Assert.Equal(new Vector3(60, 5, 5), Assert.Single(result.Places).PositionMm);
        }

        // How much they rise is compared, so 20 degC more or less doesn't hide a difference.
        var rough = SimulationChecks.MaxTemperature(on, hottest with { RiseK = new TwoSizes(50, 40, default, 0.2) }, 100);
        Assert.Contains("with 1 mm voxels it is 60 degC", rough.Explanation);
        Assert.Contains("differs by up to 20%", rough.Explanation);
        var alone = SimulationChecks.MaxTemperature(on, hottest with { RiseK = new TwoSizes(50, null, default, 0, "Too small.") }, 100);
        Assert.Contains("couldn't be compared with 1 mm voxels", alone.Explanation);
        Assert.Equal((null, null), (rough.Because, alone.Because));

        var thin = SimulationChecks.MaxTemperature(on, hottest with { UnreadShare = 0.2 }, 100);
        Assert.Empty(thin.Values);
        Assert.Contains("can't be read on 20% of the surface", thin.Explanation);
        Assert.Null(SimulationChecks.TemperatureDoubt(on, hottest, out var usable));
        Assert.True(usable);
    }
}
