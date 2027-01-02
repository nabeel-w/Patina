using Patina.Checks.Fluids;
using Patina.Checks.Formulas;
using Xunit;

namespace Patina.Checks.Tests;

/// <summary>
/// The exchangers of García-Hernando and others against the formulas (#76), at their published sizes, because their channels are too
/// fine to build from voxels here. The maintainer approved both limits on 2026-12-30, before anything was calculated. Never raise
/// them: a miss is published in docs/verification.md. The formulas for a flow that is still settling came later, because the first ones
/// missed most of these, so for them this is no blind test. They have no number that was fitted to it. The first reference design is in ReferenceDesignTests of Patina.Worker.Tests.
/// </summary>
/// <remarks>
/// J. I. García-Hernando, A. Acosta-Iborra, U. Ruiz-Rivas and M. Izquierdo, "Experimental investigation of fluid flow and heat transfer
/// in a single-phase liquid flow micro-heat exchanger", International Journal of Heat and Mass Transfer 52 (2009), 5433-5446.
/// </remarks>
public sealed class ReferenceDesignTests
{
    private const double MostOffPressureDrop = 0.20, MostOffHeat = 0.15;

    private const double LengthMm = 16, PlateMm = 4, PlateAreaMm2 = 20 * 16;

    // Both plates have channels over half of their width. If they lie exactly opposite, this is the metal straight between them, which is
    // all that a check counts where it can't work out how heat spreads.
    private const double StraightAreaMm2 = PlateAreaMm2 / 2;

    // The paper gives neither the steel nor this. It follows from the plate's resistance in its figure 17: 0.423 K/W behind the
    // channels of 0.2 mm, and 0.447 K/W behind those of 0.1 mm.
    private const double SteelWPerMK = 26.6;

    /// <param name="HotInlet">Not in the paper. Worked out from its figure 11, where flow and Reynolds number give a viscosity, and so a temperature.</param>
    private sealed record Plate(double SideMm, int Count, double HotInlet, double ColdInlet)
    {
        public double WallMm => PlateMm - (2 * SideMm);

        /// <summary>A plastic plate closes the fourth side, and lets hardly any heat through.</summary>
        public FlowChannels Channels => new(ChannelKind.Rectangular, Count, SideMm * SideMm, 3 * SideMm * LengthMm, SideMm, LengthMm, 1);

        /// <summary>For a square channel, Re = m / (N D μ).</summary>
        public double MassFlow(double reynolds, double meanCelsius) => reynolds * Count * SideMm / 1000 * LiquidWater.At(meanCelsius).ViscosityPaS;
    }

    private static readonly Plate Wide = new(0.2, 50, 53.3, 33.8), Fine = new(0.1, 100, 54.1, 31.7);

    // Figures 9a and 10, read by a script that finds the middle of each marker: within about 3 in the cold Reynolds number, 6 in
    // the hot one and 20 W/(m² K). Where markers cover each other, they are left out.
    private static readonly (double Cold, double Hot, double Coefficient)[] WideCases =
    [
        (24, 29, 2460), (39, 36, 2220), (53, 45, 2890), (64, 60, 3070), (80, 71, 3230), (92, 82, 3180), (105, 97, 3240), (118, 108, 3390),
        (132, 119, 3530), (146, 135, 3680), (157, 147, 3700), (173, 163, 3830), (182, 174, 3870), (207, 203, 3980), (219, 208, 4030), (229, 239, 3960),
        (243, 248, 3980), (263, 258, 3960), (275, 276, 4030), (283, 290, 4070), (289, 359, 4120), (329, 414, 4330), (361, 462, 4380), (382, 508, 4390),
        (416, 543, 4460), (436, 590, 4600), (482, 665, 4760), (534, 702, 4460), (557, 749, 4350), (602, 795, 4660), (621, 840, 4370), (653, 888, 4530),
        (667, 935, 4420), (698, 998, 4810), (734, 1045, 4640), (764, 1109, 4680), (815, 1147, 4770), (850, 1193, 4590), (882, 1230, 4830), (919, 1258, 4850),
        (948, 1296, 4550), (984, 1350, 4680), (1016, 1398, 4850), (1050, 1444, 4920), (1133, 1553, 4760), (1169, 1592, 4940),
    ];

    private static readonly (double Cold, double Hot, double Coefficient)[] FineCases =
    [
        (22, 35, 2770), (33, 49, 3100), (49, 76, 3480), (59, 97, 3570), (70, 116, 3640), (76, 133, 3670), (87, 152, 3760), (97, 171, 3850),
        (104, 188, 3750), (118, 210, 3940), (133, 239, 4030), (145, 255, 4090), (192, 366, 4270), (200, 394, 4350), (231, 432, 4460), (258, 486, 4550),
        (289, 551, 4520), (316, 597, 4610), (347, 654, 4760), (371, 699, 4880), (401, 765, 4830), (432, 801, 4980), (459, 857, 5130), (486, 911, 5180),
        (517, 968, 5180), (548, 1014, 5250), (583, 1071, 5030), (607, 1126, 5120), (633, 1173, 5020), (661, 1217, 5240), (692, 1275, 5100), (719, 1339, 5160),
        (750, 1385, 5240), (784, 1423, 5270), (818, 1488, 5150), (845, 1533, 5330), (869, 1588, 5420), (879, 1618, 5420), (886, 1644, 5330),
    ];

    private static (double Error, ExchangerResult Found) Heat(Plate plate, (double Cold, double Hot, double Coefficient) it, SeparatingWall? wall = null)
    {
        // Their heat follows from their U, for these inlets. It moves the average temperatures, which move the flow.
        var (hotMean, coldMean, measured, hotFlow, coldFlow) = (plate.HotInlet, plate.ColdInlet, 0.0, 0.0, 0.0);
        for (var round = 0; round < 50; round++)
        {
            (hotFlow, coldFlow) = (plate.MassFlow(it.Hot, hotMean), plate.MassFlow(it.Cold, coldMean));
            var (hot, cold) = (hotFlow * LiquidWater.At(hotMean).HeatCapacityJPerKgK, coldFlow * LiquidWater.At(coldMean).HeatCapacityJPerKgK);
            var (least, most) = (Math.Min(hot, cold), Math.Max(hot, cold));
            measured = HeatFormulas.EffectivenessCounterflow(it.Coefficient * PlateAreaMm2 * 1e-6 / least, least / most).Value!.Value * least * (plate.HotInlet - plate.ColdInlet);
            (hotMean, coldMean) = (plate.HotInlet - (measured / hot / 2), plate.ColdInlet + (measured / cold / 2));
        }
        var found = HeatExchanger.Solve(
            new("hot", WorkingFluid.Water, hotFlow, plate.HotInlet, plate.Channels), new("cold", WorkingFluid.Water, coldFlow, plate.ColdInlet, plate.Channels),
            wall ?? new(plate.WallMm, PlateAreaMm2, SteelWPerMK), FlowDirection.Counterflow);
        return ((found.Watts / measured) - 1, found);
    }

    // Figure 7: the apparent friction factor of each side of the plate, once with hot and once with cold water, from the middle of
    // markers in an enlarged picture. Within about 5 in the Reynolds number and 2% in the factor. This is a sample over the whole
    // range where markers stand apart, which they don't below about Re = 300 for the wide channels and on the cold sides of the fine
    // ones. The authors took their estimate of the losses outside the channels off what they measured.
    private static readonly (string Side, double SideMm, (double Reynolds, double Friction)[] Points)[] Friction =
    [
        ("A, hot", 0.2, [(698, 0.091), (876, 0.0787), (1036, 0.071), (1281, 0.063), (1425, 0.0592), (1750, 0.0553), (1901, 0.0531)]),
        ("A, cold", 0.2, [(372, 0.189), (567, 0.1446), (736, 0.122), (927, 0.1074), (1159, 0.0921), (1353, 0.0836), (1585, 0.0727), (1706, 0.0698), (1924, 0.0673)]),
        ("B, hot", 0.2, [(414, 0.148), (609, 0.1102), (831, 0.0892), (1083, 0.0779), (1327, 0.0696), (1575, 0.0648), (1810, 0.0597), (1934, 0.0582)]),
        ("B, cold", 0.2, [(324, 0.152), (475, 0.105), (724, 0.077), (980, 0.0655), (1289, 0.0556), (1498, 0.0515), (1793, 0.0468), (1961, 0.0454)]),
        ("A, hot", 0.1, [(28, 1.55), (47, 1.13), (78, 0.682), (111, 0.491), (160, 0.327), (197, 0.275), (386, 0.153), (480, 0.13), (540, 0.121), (592, 0.113), (648, 0.1058), (754, 0.0958), (850, 0.0882), (959, 0.0824)]),
        ("A, cold", 0.1, [(259, 0.265), (288, 0.24), (320, 0.218), (390, 0.1825), (718, 0.1153), (880, 0.101)]),
        ("B, hot", 0.1, [(47, 1.458), (58, 1.236), (72, 1.008), (86, 0.854), (104, 0.688), (122, 0.607), (137, 0.566), (154, 0.488), (169, 0.455), (187, 0.415), (202, 0.397), (220, 0.361), (234, 0.341), (252, 0.325), (264, 0.32), (281, 0.298), (299, 0.278), (315, 0.263), (395, 0.217), (492, 0.1837), (582, 0.16), (683, 0.1397), (780, 0.127), (878, 0.1186), (972, 0.1104)]),
        ("B, cold", 0.1, [(288, 0.226), (367, 0.193), (431, 0.167), (513, 0.1446), (580, 0.133), (754, 0.1136), (843, 0.1049)]),
    ];

    /// <summary>How far the pressure drop is off, and whether Patina says itself that the number can't be trusted.</summary>
    private static (double Error, bool Doubted) PressureDrop(double sideMm, (double Reynolds, double Friction) it)
    {
        // The water and its speed cancel out: the pressure drop is off as much as the friction factor. This goes through the pressure
        // drop to test the formula that the checks use, with its warning.
        var water = LiquidWater.At(40);
        var speed = it.Reynolds * water.ViscosityPaS / (water.DensityKgPerM3 * sideMm / 1000);
        var found = HeatFormulas.PressureDropRectangular(water.DensityKgPerM3, water.ViscosityPaS, speed, LengthMm, sideMm, 1);
        var measured = it.Friction * (LengthMm / sideMm) * water.DensityKgPerM3 * speed * speed / 2;
        return (((found.Value ?? found.OutsideRange)!.Value / measured) - 1, found.Value is null);
    }

    // These numbers are a record of what came out, as docs/verification.md gives it, and not limits. If a change moves them, look at
    // why, and correct both.
    [Theory]
    [InlineData(false, -5.8, 23.1, 1, 46)]
    [InlineData(true, -1.3, 17.8, 5, 39)]
    public void The_heat_is_off_by_what_the_documentation_says(bool fine, double lowest, double highest, int missed, int cases)
    {
        var all = (fine ? FineCases : WideCases).Select(it => Heat(fine ? Fine : Wide, it)).ToList();

        Assert.Equal((lowest, highest), (Percent(all.Min(it => it.Error)), Percent(all.Max(it => it.Error))));
        var misses = all.Where(it => Math.Abs(it.Error) > MostOffHeat).ToList();
        Assert.Equal((missed, cases), (misses.Count, all.Count));
        // All of them are too much heat, with slow flow, although what runs along the plate is counted. The result says that it matters.
        Assert.All(misses, it => Assert.True(it.Error > 0 && it.Found.AxialConduction >= HeatFormulas.SmallAxialConduction));
    }

    /// <summary>
    /// The same with only the metal straight between the channels, as before #247, and still for a part that can't be cut across its
    /// channels. Heat also spreads into the metal beside that, so this is too low, by far more than the limit. The result says so.
    /// </summary>
    [Theory]
    [InlineData(false, -39.2, 3.4, 42)]
    [InlineData(true, -42.7, -2.9, 36)]
    public void With_only_the_metal_straight_between_the_channels_the_heat_is_too_low(bool fine, double lowest, double highest, int missed)
    {
        var all = (fine ? FineCases : WideCases).Select(it => Heat(fine ? Fine : Wide, it, new((fine ? Fine : Wide).WallMm, StraightAreaMm2, SteelWPerMK)).Error).ToList();

        Assert.Equal((lowest, highest), (Percent(all.Min()), Percent(all.Max())));
        var misses = all.Where(it => Math.Abs(it) > MostOffHeat).ToList();
        Assert.Equal(missed, misses.Count);
        Assert.All(misses, it => Assert.True(it < 0));
    }

    [Theory]
    [InlineData(0.2, -31.8, 32.5, 11, 32)]
    [InlineData(0.1, -38.3, 31.8, 27, 52)]
    public void The_pressure_drop_is_off_by_what_the_documentation_says(double sideMm, double lowest, double highest, int missed, int points)
    {
        var all = Friction.Where(it => it.SideMm == sideMm).SelectMany(it => it.Points).Select(it => PressureDrop(sideMm, it)).ToList();

        Assert.Equal((lowest, highest), (Percent(all.Min(it => it.Error)), Percent(all.Max(it => it.Error))));
        var misses = all.Where(it => Math.Abs(it.Error) > MostOffPressureDrop).ToList();
        Assert.Equal((missed, points), (misses.Count, all.Count));
        // The formula covers all of these flows, so Patina has no warning for a miss. That is one reason why the check stays inconclusive.
        Assert.DoesNotContain(all, it => it.Doubted);
    }

    /// <summary>What a check of a finished plate like this counts: the conduction between square channels in both faces, from a cut across them.</summary>
    /// <param name="shifted">Whether the channels of one face lie over the metal between those of the other, instead of opposite them.</param>
    private static SeparatingWall Between(Plate plate, bool shifted)
    {
        // One channel of each face, with half of the metal on both sides, on lines of symmetry.
        var (side, pitch) = (plate.SideMm, 2 * plate.SideMm);
        double Off(double x, double middle)
        {
            var away = Math.Abs(x - middle) % pitch;
            return Math.Min(away, pitch - away) - (side / 2);
        }
        WallSection Cut(double spacing)
        {
            var low = 0.3 * spacing; // So that no surface lies on a sample.
            return WallSectionTests.Section(pitch - spacing, PlateMm + low, spacing, (x, y) =>
            {
                var there = x + (spacing / 2);
                var bottom = Math.Max(Off(there, side), y - low - side);
                var top = Math.Max(Off(there, shifted ? 0 : side), PlateMm + low - side - y);
                // Plastic closes the open sides, and lets hardly any heat through.
                return y < low ? (low - y, SectionPlace.Outside) : y > PlateMm + low ? (y - PlateMm - low, SectionPlace.Outside)
                    : bottom < 0 ? (-bottom, SectionPlace.First) : top < 0 ? (-top, SectionPlace.Second)
                    : (-Math.Min(Math.Min(bottom, top), Math.Min(y - low, PlateMm + low - y)) - 1e-9, SectionPlace.Solid);
            });
        }
        // The films need several answers for each measurement, and a cut with fewer samples gives the same to 0.1%.
        var (section, quick) = (Cut(side / 32), Cut(side / 16));
        var quickly = quick.Conductance(TestContext.Current.CancellationToken)!.Value;
        return SeparatingWall.Spread(plate.WallMm, section.Conductance(TestContext.Current.CancellationToken)!.Value * plate.Count, LengthMm, SteelWPerMK) with
        {
            Left = (first, second) => quick.Left(quickly, first / SteelWPerMK / 1000, second / SteelWPerMK / 1000, TestContext.Current.CancellationToken),
        };
    }

    [Theory]
    [InlineData(false, false, 99.1, -7.8, 22.1, 1, 1.5, 2)]
    [InlineData(false, true, 99.1, -7.8, 22.1, 1, 1.5, 2)]
    [InlineData(true, false, 99.6, -2.6, 16.8, 3, 1, 1.1)]
    [InlineData(true, true, 99.6, -2.6, 16.8, 3, 1, 1.1)]
    public void With_the_metal_that_heat_spreads_into_it_is_nearly_the_whole_plate(bool fine, bool shifted, double share, double lowest, double highest, int missed, double least, double most)
    {
        var plate = fine ? Fine : Wide;
        var wall = Between(plate, shifted);
        var found = (fine ? FineCases : WideCases).Select(it => Heat(plate, it, wall)).ToList();
        var all = found.Select(it => it.Error).ToList();

        Assert.Equal((share, lowest, highest), (Percent(wall.AreaMm2 / PlateAreaMm2), Percent(all.Min()), Percent(all.Max())));
        Assert.Equal(missed, all.Count(it => Math.Abs(it) > MostOffHeat));
        // How much the sides of the channels cost, because they are further from the other plate (#295).
        Assert.Equal((least, most), (Percent(found.Min(it => it.Found.CoolerWalls!.Value)), Percent(found.Max(it => it.Found.CoolerWalls!.Value))));
    }

    private static double Percent(double share) => Math.Round(100 * share, 1);
}
