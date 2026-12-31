using Patina.Checks.Formulas;
using Xunit;
using static Patina.Checks.Formulas.HeatFormulas;

namespace Patina.Checks.Tests;

/// <summary>
/// Laminar flow that is still settling, against numerical solutions that use none of the formulas (#76). The limits are what the
/// authors of the formulas state for them, 10% for the pressure drop and 15% for the heat, and were fixed before the first result.
/// </summary>
/// <remarks>
/// Muzychka and Yovanovich, Laminar Flow Friction and Heat Transfer in Non-Circular Ducts and Channels, Parts I and II, 2002:
/// www.mhtlab.uwaterloo.ca/pdf_papers/mhtl02-11.pdf and mhtl02-12.pdf.
/// </remarks>
public sealed class SettlingFlowTests(ITestOutputHelper output)
{
    private const double MostOffFriction = 0.10, MostOffHeat = 0.15;

    /// <summary>Close to the most for a laminar flow, so that the shortest channels that the formulas take are here too.</summary>
    private const double Reynolds = 2250;

    /// <summary>L / (Re D), from just over 10 diameters to settled.</summary>
    private static readonly double[] Lengths = [0.0045, 0.007, 0.01, 0.02, 0.05, 0.1, 0.3, 1];

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void The_pressure_drop_matches_a_numerical_solution(bool isRound)
    {
        foreach (var (length, solved) in Lengths.Zip(EntryFlow.Solve(isRound, 1, Lengths)))
        {
            var found = isRound ? PressureDropRound(1000, 1e-3, Speed, Reynolds * length, 1) : PressureDropRectangular(1000, 1e-3, Speed, Reynolds * length, 1, 0);
            Close($"{(isRound ? "Pipe" : "Plates")}, L / (Re D) = {length}, pressure drop", solved.Drop, found.Value!.Value / SpeedPressure, MostOffFriction);
        }
    }

    // Water in a channel of 1 mm: the speed in m/s, and ρ v² / 2 in Pa.
    private const double Speed = Reynolds / 1000, SpeedPressure = 1000 * Speed * Speed / 2;

    // Shah and London's formula for a square channel, with their K = 1.43 and C = 0.00029, as arXiv 2502.07678 gives it and compares it
    // with a full simulation.
    [Fact]
    public void The_pressure_drop_in_a_square_channel_matches_Shah_and_London()
    {
        foreach (var x in Lengths)
        {
            var near = 3.44 / Math.Sqrt(x);
            var published = 4 * (near + (((1.43 / (4 * x)) + 14.227 - near) / (1 + (0.00029 / (x * x))))) * x;
            Close($"Square, L / (Re D) = {x}, pressure drop", published, PressureDropRectangular(1000, 1e-3, Speed, Reynolds * x, 1, 1).Value!.Value / SpeedPressure, MostOffFriction);
        }
    }

    [Theory]
    [InlineData(1)]
    [InlineData(5)]
    [InlineData(10)]
    public void The_heat_between_plates_matches_a_numerical_solution(double prandtl)
    {
        // The formula covers L / (Re Pr D) from 0.005.
        double[] lengths = [.. new[] { 0.0051, 0.01, 0.02, 0.05, 0.1, 0.3, 1 }.Select(it => it * prandtl)];
        foreach (var (length, solved) in lengths.Zip(EntryFlow.Solve(false, prandtl, lengths)))
        {
            Close(
                $"Plates, Pr = {prandtl}, L / (Re Pr D) = {length / prandtl:G3}, Nu", solved.Nusselt,
                NusseltRectangular(Reynolds, prandtl, Reynolds * length, 1, 0).Value!.Value, MostOffHeat);
        }
    }

    /// <summary>
    /// A thick oil's speed settles at once and its temperature doesn't, which is easier to solve in a square channel. A thinner
    /// fluid transfers more, and never less.
    /// </summary>
    [Fact]
    public void The_heat_in_a_square_channel_matches_a_numerical_solution_for_a_thick_oil()
    {
        double[] lengths = [0.0051, 0.01, 0.02, 0.05, 0.1, 0.3];
        foreach (var (length, solved) in lengths.Zip(SquareWithSettledFlow(lengths)))
        {
            // The thinner ones can be under 10 diameters long here, which only takes the trust from the number.
            double Formula(double prandtl)
            {
                var found = NusseltRectangular(Reynolds, prandtl, Reynolds * prandtl * length, 1, 1);
                return (found.Value ?? found.OutsideRange)!.Value;
            }
            Close($"Square, L / (Re Pr D) = {length}, Nu", solved, Formula(1000), MostOffHeat);
            Assert.True(Formula(5) >= Formula(1000) && Formula(0.7) >= Formula(5));
        }
    }

    [Fact]
    public void Outside_what_the_authors_compared_it_shows_the_number_but_is_inconclusive()
    {
        // A hole that is shorter than it is wide has no channel flow in it, however slow that is.
        Outside(PressureDropRound(1000, 1e-3, 0.01, 0.1, 1), "must be more than 10");
        Outside(PressureDropRectangular(1000, 1e-3, 0.01, 10, 1, 1), "must be more than 10");
        Assert.False(PressureDropRectangular(1000, 1e-3, 0.01, 10.1, 1, 1).IsInconclusive);
        Outside(NusseltRectangular(10, 5, 10, 1, 1), "must be more than 10");
        Outside(NusseltRound(500, 5, 5, 2), "must be more than 10");
        Assert.False(NusseltRound(500, 5, 20.1, 2).IsInconclusive);
        // 0.005 × 1000 × 5 × 2 mm.
        Outside(NusseltRectangular(1000, 5, 49, 2, 1), "must be at least 50 mm long");
        Assert.False(NusseltRectangular(1000, 5, 51, 2, 1).IsInconclusive);
        Outside(NusseltRectangular(1000, 0.02, 1000, 2, 1), "Prandtl number is 0.02");
        // The largest numbers don't overflow.
        Assert.InRange(NusseltRectangular(1, 1e6, 1e5, 1, 1).Value!.Value, 2.976, 10);

        static void Outside(Estimate estimate, string reason)
        {
            Assert.Null(estimate.Value);
            Assert.NotNull(estimate.OutsideRange);
            Assert.Contains(reason, estimate.InconclusiveReason);
        }
    }

    private void Close(string what, double expected, double found, double most)
    {
        output.WriteLine(FormattableString.Invariant($"{what}: {expected:G4} solved, {found:G4} from the formula, {100 * (found / expected - 1):F1}%"));
        Assert.InRange(found / expected, 1 - most, 1 + most);
    }

    /// <summary>The average Nu along a square channel whose speed has settled, from ∇²T = w ∂T/∂z in small steps on a quarter of it.</summary>
    private static double[] SquareWithSettledFlow(double[] lengths)
    {
        const int n = 40;
        const double h = 0.5 / n;
        var speed = Relax(new double[n, n], (_, _) => 0, (_, _) => 1);
        var average = speed.Cast<double>().Average();
        var temperature = new double[n, n];
        for (var i = 0; i < n * n; i++)
            (speed[i / n, i % n], temperature[i / n, i % n]) = (speed[i / n, i % n] / average, 1);
        var (at, step, found) = (0.0, 1e-5, new List<double>());
        foreach (var length in lengths)
        {
            while (at < length - 1e-12)
            {
                var dz = Math.Min(step, length - at);
                var before = (double[,])temperature.Clone();
                temperature = Relax(temperature, (i, j) => speed[i, j] / dz, (i, j) => speed[i, j] * before[i, j] / dz);
                (at, step) = (at + dz, Math.Min(step * 1.05, 5e-4));
            }
            var mixed = 0.0;
            for (var i = 0; i < n * n; i++)
                mixed += speed[i / n, i % n] * temperature[i / n, i % n] / (n * n);
            found.Add(-Math.Log(mixed) / (4 * length));
        }
        return [.. found];

        // −∇²u + a u = b, with cell middles from the centre of the channel to its walls, where u = 0.
        static double[,] Relax(double[,] start, Func<int, int, double> a, Func<int, int, double> b)
        {
            var u = (double[,])start.Clone();
            for (var round = 0; round < 20_000; round++)
            {
                var most = 0.0;
                for (var i = 0; i < n; i++)
                {
                    for (var j = 0; j < n; j++)
                    {
                        var (sum, weight) = (0.0, 0.0);
                        Add(i == 0 ? null : u[i - 1, j], i == 0);
                        Add(i == n - 1 ? 0 : u[i + 1, j], false, i == n - 1);
                        Add(j == 0 ? null : u[i, j - 1], j == 0);
                        Add(j == n - 1 ? 0 : u[i, j + 1], false, j == n - 1);
                        var next = ((sum / (h * h)) + b(i, j)) / ((weight / (h * h)) + a(i, j));
                        // Over-relaxed, which needs far fewer rounds.
                        var change = 1.8 * (next - u[i, j]);
                        u[i, j] += change;
                        most = Math.Max(most, Math.Abs(change));

                        // Nothing crosses the middle, and a wall is half a cell away.
                        void Add(double? beside, bool isMiddle, bool isWall = false)
                        {
                            if (isMiddle)
                                return;
                            var share = isWall ? 2 : 1;
                            (sum, weight) = (sum + (share * beside!.Value), weight + share);
                        }
                    }
                }
                if (most < 1e-10)
                    return u;
            }
            throw new InvalidOperationException("The solution didn't settle.");
        }
    }

    /// <summary>
    /// Flow that enters a pipe, or the space between two plates, with one speed and one temperature, followed along its length in small steps
    /// with the boundary layer equations. Lengths are in Re D, sizes across in D, speeds in the average speed, and pressures in ρ v².
    /// </summary>
    private static class EntryFlow
    {
        private const int Cells = 400;

        /// <returns>For each length, Δp ÷ (ρ v² / 2), and the average Nu with walls at one temperature.</returns>
        public static List<(double Drop, double Nusselt)> Solve(bool isRound, double prandtl, double[] lengths)
        {
            // From the middle to the wall is D / 2 in a pipe. Between plates D is twice the gap, so it's D / 4.
            var h = (isRound ? 0.5 : 0.25) / Cells;
            double Around(double r) => isRound ? r : 1;
            var room = Enumerable.Range(0, Cells).Select(i => Around((i + 0.5) * h)).ToArray();
            var edge = Enumerable.Range(0, Cells + 1).Select(i => Around(i * h)).ToArray();
            var total = room.Sum();
            var speed = Enumerable.Repeat(1.0, Cells).ToArray();
            var warmth = Enumerable.Repeat(1.0, Cells).ToArray();
            var (at, step, pressure, found) = (0.0, 1e-7, 0.0, new List<(double, double)>());
            foreach (var length in lengths)
            {
                while (at < length - 1e-13)
                {
                    var dx = Math.Min(step, length - at);
                    var (next, fall) = (speed, 0.0);
                    var across = new double[Cells + 1];
                    // The speed carries itself along, so each step is solved again with what it gave until that settles.
                    for (var round = 0; round < 30; round++)
                    {
                        var carried = next;
                        var still = Step(carried, across, speed, 1, 0);
                        var pushed = Step(carried, across, new double[Cells], 1, 1);
                        // The pressure falls by as much as keeps the flow the same.
                        fall = (total - Flow(still)) / Flow(pushed);
                        next = [.. still.Zip(pushed, (a, b) => a + (fall * b))];
                        for (var i = 0; i < Cells; i++)
                            across[i + 1] = across[i] - (room[i] * h * (next[i] - speed[i]) / dx);
                        across[Cells] = 0;
                        if (next.Zip(carried, (a, b) => Math.Abs(a - b)).Max() < 1e-10)
                            break;
                    }
                    warmth = Step(next, across, warmth, prandtl, 0);
                    (speed, pressure) = (next, pressure + (fall * dx));
                    (at, step) = (at + dx, Math.Min(step * 1.02, 3e-4 * prandtl));

                    // u ∂f/∂x + v ∂f/∂r = ∂²f/∂r² / Pr + push, with everything on the right at the end of the step.
                    double[] Step(double[] u, double[] v, double[] before, double pr, double push)
                    {
                        var (low, middle, high, right) = (new double[Cells], new double[Cells], new double[Cells], new double[Cells]);
                        for (var i = 0; i < Cells; i++)
                        {
                            var here = room[i] * h;
                            (middle[i], right[i]) = (here * u[i] / dx, (here * u[i] * before[i] / dx) + (here * push));
                            var inner = i == 0 ? 0 : edge[i] / (h * pr);
                            var outer = edge[i + 1] / (h * pr) * (i == Cells - 1 ? 2 : 1);
                            // Flow across a side carries the average of both cells, less what the cell itself gains or loses.
                            var (from, to) = (v[i] / 2, v[i + 1] / 2);
                            (low[i], high[i]) = (-inner - from, i == Cells - 1 ? 0 : -outer + to);
                            middle[i] += inner + outer + from - to;
                        }
                        for (var i = 1; i < Cells; i++)
                        {
                            var share = low[i] / middle[i - 1];
                            (middle[i], right[i]) = (middle[i] - (share * high[i - 1]), right[i] - (share * right[i - 1]));
                        }
                        for (var i = Cells - 1; i >= 0; i--)
                            right[i] = (right[i] - (i == Cells - 1 ? 0 : high[i] * right[i + 1])) / middle[i];
                        return right;
                    }
                }
                var mixed = warmth.Zip(speed, (t, u) => t * u).Zip(room, (a, b) => a * b).Sum() / total;
                found.Add((2 * pressure, -Math.Log(mixed) * prandtl / (4 * length)));
            }
            return found;

            double Flow(double[] u) => u.Zip(room, (a, b) => a * b).Sum();
        }
    }
}
