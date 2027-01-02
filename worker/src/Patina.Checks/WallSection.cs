namespace Patina.Checks;

/// <summary>What a sample of a cut across the channels lies in.</summary>
public enum SectionPlace : byte
{
    /// <summary>In solid.</summary>
    Solid,

    /// <summary>In the first fluid.</summary>
    First,

    /// <summary>In the second fluid.</summary>
    Second,

    /// <summary>In anything else, such as the air around the part. No heat goes there.</summary>
    Outside,
}

/// <summary>
/// How well the solid of a part lets heat through from one fluid's channels to the other's, from a cut across both (#247). It solves
/// steady heat conduction in the cut, so the metal between neighbouring channels counts as far as heat really spreads into it. All of the
/// surface that a fluid touches has one temperature, or exchanges heat with a fluid of one temperature (#295). Then a channel's sides and
/// its far wall are cooler or warmer than the wall between the fluids by as much as they really are, and a fin is as good as it is.
/// </summary>
/// <param name="Width">Samples along the first side of the cut.</param>
/// <param name="Height">Samples along the other side.</param>
/// <param name="SpacingMm">Between two samples.</param>
/// <param name="DistanceMm">From each sample to the nearest surface, negative in solid. The first row comes first.</param>
/// <param name="Places">What each sample lies in. <see cref="SectionPlace.Solid"/> wherever the distance is negative, and only there.</param>
/// <remarks>
/// Each solid sample exchanges heat with the four beside it. Towards a fluid, only the part of the way that is solid counts, so a
/// surface can lie anywhere between two samples: F. Gibou, R. Fedkiw, L.-T. Cheng and M. Kang, "A second-order-accurate symmetric
/// discretization of the Poisson equation on irregular domains", Journal of Computational Physics 176 (2002), pages 205 to 227.
/// With a film of fluid on the surface, the part of its heat that flows along a link goes through both, one after the other. That part is
/// how much the surface faces along the link, which also gives a slanted or round surface its true length.
/// </remarks>
public sealed record WallSection(int Width, int Height, double SpacingMm, float[] DistanceMm, SectionPlace[] Places)
{
    private const double Settled = 1e-8;
    private const int MostSteps = 20_000;

    // A surface right on a sample would divide by zero.
    private const double LeastWay = 1e-3;

    // A surface that lies along a link gets its heat through the links across it. This only keeps the answer finite.
    private const double LeastFacing = 1e-3;

    // In mm of distance for each mm aside. Beside a round surface it changes by the spacing ÷ the radius, which is less.
    private const double CornerSlope = 0.25;

    /// <summary>
    /// The heat that goes through for each mm along the channels, for 1 K between the surfaces, ÷ the conductivity. It has no unit:
    /// for a flat wall it is the width ÷ the thickness. Null if no solid joins the two, or the answer doesn't settle.
    /// </summary>
    public double? Conductance(CancellationToken cancel = default) => Conductance(double.PositiveInfinity, double.PositiveInfinity, cancel);

    /// <summary>The same for 1 K between the fluids themselves, which also have to give their heat to the surface and take it from there.</summary>
    /// <param name="firstFilmPerMm">The heat transfer coefficient of the first fluid ÷ the conductivity of the solid, in 1/mm.</param>
    /// <param name="secondFilmPerMm">The same for the second fluid.</param>
    public double? Conductance(double firstFilmPerMm, double secondFilmPerMm, CancellationToken cancel = default)
    {
        if (!(firstFilmPerMm > 0) || !(secondFilmPerMm > 0))
            return null;
        var size = Width * Height;
        // The links to the next sample along each side, all that a sample is linked to, and what comes from the first fluid, at 1. The second is at 0.
        var (right, up, sum, from) = (new double[size], new double[size], new double[size], new double[size]);
        for (var y = 0; y < Height; y++)
        {
            for (var x = 0; x < Width; x++)
            {
                var at = (y * Width) + x;
                if (x + 1 < Width)
                    Join(at, at + 1, right);
                if (y + 1 < Height)
                    Join(at, at + Width, up);
            }
        }
        var celsius = Solve(right, up, sum, from, cancel);
        if (celsius is null)
            return null;
        // What leaves the first fluid, and what reaches the second, which is all that a sample is linked to less the rest.
        var (gone, come) = (0.0, 0.0);
        for (var at = 0; at < size; at++)
        {
            if (sum[at] == 0)
                continue;
            gone += from[at] * (1 - celsius[at]);
            come += ToSecond(at) * celsius[at];
        }
        var found = (gone + come) / 2;
        return found > 1e-9 && Math.Abs(gone - come) <= 1e-3 * found ? found : null;

        void Join(int one, int other, double[] links)
        {
            var (a, b) = (Places[one], Places[other]);
            if (a == SectionPlace.Solid && b == SectionPlace.Solid)
            {
                var link = other == one + 1 ? (Across(one, Width) + Across(other, Width)) / 2 : (Across(one, 1) + Across(other, 1)) / 2;
                links[one] = link;
                sum[one] += link;
                sum[other] += link;
            }
            else if (a == SectionPlace.Solid)
                Touch(one, other);
            else if (b == SectionPlace.Solid)
                Touch(other, one);
        }

        void Touch(int inside, int beyond)
        {
            if (Places[beyond] == SectionPlace.Outside)
                return;
            var link = ToFluid(inside, beyond);
            sum[inside] += link;
            if (Places[beyond] == SectionPlace.First)
                from[inside] += link;
        }

        // How wide the solid is that a sample stands for, across a link. Beside the outside it goes on to the surface.
        double Across(int at, int step) => Side(at, step, forwards: false) + Side(at, step, forwards: true);

        double Side(int at, int step, bool forwards)
        {
            var place = step == 1 ? at % Width : at / Width;
            if (forwards ? place + 1 >= (step == 1 ? Width : Height) : place == 0)
                return 0.5;
            var next = forwards ? at + step : at - step;
            return Places[next] == SectionPlace.Outside ? 1 / Link(at, next) : 0.5;
        }

        double Link(int inside, int beyond)
        {
            double into = -DistanceMm[inside], outOf = Math.Max(0, DistanceMm[beyond]);
            return 1 / Math.Max(LeastWay, into / (into + outOf));
        }

        // Through the solid to the surface, and then through the film.
        double ToFluid(int inside, int beyond) =>
            1 / ((1 / Link(inside, beyond)) + (1 / ((Places[beyond] == SectionPlace.First ? firstFilmPerMm : secondFilmPerMm) * SpacingMm * Facing(inside, beyond))));

        double ToSecond(int at)
        {
            var (x, y, links) = (at % Width, at / Width, 0.0);
            if (x > 0 && Places[at - 1] == SectionPlace.Second)
                links += ToFluid(at, at - 1);
            if (x + 1 < Width && Places[at + 1] == SectionPlace.Second)
                links += ToFluid(at, at + 1);
            if (y > 0 && Places[at - Width] == SectionPlace.Second)
                links += ToFluid(at, at - Width);
            if (y + 1 < Height && Places[at + Width] == SectionPlace.Second)
                links += ToFluid(at, at + Width);
            return links;
        }
    }

    /// <summary>
    /// What is left of the heat because a fluid's surface is cooler or warmer the further it is from the other fluid, as a share: 1 if all
    /// of it were as warm as the wall between them. That is the heat with both films, ÷ what the films and the metal give one after the
    /// other, each on its own. Both come from this cut, so that corners that its samples round off hardly count (#295).
    /// </summary>
    /// <param name="conductance">From <see cref="Conductance(CancellationToken)"/>.</param>
    public double? Left(double conductance, double firstFilmPerMm, double secondFilmPerMm, CancellationToken cancel = default) =>
        Conductance(firstFilmPerMm, secondFilmPerMm, cancel)
            * ((1 / conductance) + (1 / (firstFilmPerMm * EdgeMm(SectionPlace.First))) + (1 / (secondFilmPerMm * EdgeMm(SectionPlace.Second))));

    /// <summary>
    /// The same cut with every second sample, which solves about 8 times as fast. Only for <see cref="Left"/>, with its own conductance: a
    /// share hardly depends on how fine the samples are, and a conductance does.
    /// </summary>
    public WallSection Coarser()
    {
        var (width, height) = ((Width + 1) / 2, (Height + 1) / 2);
        var (distances, places) = (new float[width * height], new SectionPlace[width * height]);
        for (var at = 0; at < distances.Length; at++)
        {
            var from = (at / width * 2 * Width) + (at % width * 2);
            (distances[at], places[at]) = (DistanceMm[from], Places[from]);
        }
        return new(width, height, 2 * SpacingMm, distances, places);
    }

    /// <summary>How much of the solid's outline a fluid touches, in mm.</summary>
    internal double EdgeMm(SectionPlace fluid)
    {
        var edge = 0.0;
        for (var at = 0; at < Places.Length; at++)
        {
            if (Places[at] != SectionPlace.Solid)
                continue;
            if (at % Width > 0)
                Add(at - 1);
            if (at % Width < Width - 1)
                Add(at + 1);
            if (at >= Width)
                Add(at - Width);
            if (at < Places.Length - Width)
                Add(at + Width);

            // A surface that doesn't lie along the samples has its links in both directions, and each has its part of the length.
            void Add(int beyond)
            {
                if (Places[beyond] == fluid)
                    edge += SpacingMm * Facing(at, beyond);
            }
        }
        return edge;
    }

    // How much the surface between two samples faces along the line through them: 1 if it is square to it.
    private double Facing(int inside, int beyond)
    {
        var alongRow = Math.Abs(beyond - inside) == 1;
        var ((one, isCorner), (other, isOtherCorner)) = (Slope(inside, alongRow), Slope(beyond, alongRow));
        if (isCorner || isOtherCorner || Math.Abs(one - other) > CornerSlope)
        {
            // The nearest surface changes from one sample to the next, so the slopes of two surfaces are mixed up. The least one is of this one.
            var least = Math.Min(Math.Abs(one), Math.Abs(other));
            return Math.Max(LeastFacing, Math.Sqrt(Math.Max(0, 1 - (least * least))));
        }
        var along = Math.Abs(DistanceMm[beyond] - DistanceMm[inside]) / SpacingMm;
        var aside = (one + other) / 2;
        var all = Math.Sqrt((along * along) + (aside * aside));
        return all > 0 ? Math.Max(LeastFacing, along / all) : 1;
    }

    // How fast the distance changes from one sample to the next, square to a link, and whether that changes as at a sharp corner.
    private (double Slope, bool IsCorner) Slope(int at, bool alongRow)
    {
        var (place, count, step) = alongRow ? (at / Width, Height, Width) : (at % Width, Width, 1);
        double? before = place > 0 ? (DistanceMm[at] - DistanceMm[at - step]) / SpacingMm : null;
        double? after = place + 1 < count ? (DistanceMm[at + step] - DistanceMm[at]) / SpacingMm : null;
        var (one, other) = (before ?? after ?? 0, after ?? before ?? 0);
        return Math.Abs(one - other) > CornerSlope ? (Math.Abs(one) < Math.Abs(other) ? one : other, true) : ((one + other) / 2, false);
    }

    /// <summary>
    /// Conjugate gradients, with an incomplete factorisation that keeps the sum of each row (Gustafsson, BIT 18 (1978), pages 142 to
    /// 156). That takes far fewer steps than without it.
    /// </summary>
    private double[]? Solve(double[] right, double[] up, double[] sum, double[] from, CancellationToken cancel)
    {
        const double keep = 0.97; // Of what the factorisation leaves out. With all of it, a pivot can get to 0.
        var size = sum.Length;
        var pivots = new double[size]; // 1 / each.
        for (var at = 0; at < size; at++)
        {
            if (sum[at] == 0)
                continue;
            var pivot = sum[at];
            if (at % Width > 0 && right[at - 1] > 0)
                pivot -= right[at - 1] * (right[at - 1] + (keep * up[at - 1])) * pivots[at - 1];
            if (at >= Width && up[at - Width] > 0)
                pivot -= up[at - Width] * (up[at - Width] + (keep * right[at - Width])) * pivots[at - Width];
            pivots[at] = 1 / (pivot > 0.25 * sum[at] ? pivot : sum[at]);
        }
        var (found, rest, better, way, moved) = (new double[size], (double[])from.Clone(), new double[size], new double[size], new double[size]);
        var start = Dot(rest, rest);
        if (start == 0)
            return null;
        Precondition();
        better.CopyTo(way, 0);
        var before = Dot(rest, better);
        for (var step = 0; step < MostSteps; step++)
        {
            cancel.ThrowIfCancellationRequested();
            for (var at = 0; at < size; at++)
            {
                if (sum[at] == 0)
                    continue;
                var value = sum[at] * way[at];
                if (at % Width > 0)
                    value -= right[at - 1] * way[at - 1];
                if (right[at] > 0)
                    value -= right[at] * way[at + 1];
                if (at >= Width)
                    value -= up[at - Width] * way[at - Width];
                if (up[at] > 0)
                    value -= up[at] * way[at + Width];
                moved[at] = value;
            }
            var along = before / Dot(way, moved);
            if (!double.IsFinite(along))
                return null;
            for (var at = 0; at < size; at++)
            {
                found[at] += along * way[at];
                rest[at] -= along * moved[at];
            }
            if (Dot(rest, rest) <= Settled * Settled * start)
                return found;
            Precondition();
            var next = Dot(rest, better);
            var turn = next / before;
            before = next;
            for (var at = 0; at < size; at++)
                way[at] = better[at] + (turn * way[at]);
        }
        return null;

        void Precondition()
        {
            for (var at = 0; at < size; at++)
            {
                if (sum[at] == 0)
                    continue;
                var value = rest[at];
                if (at % Width > 0)
                    value += right[at - 1] * better[at - 1];
                if (at >= Width)
                    value += up[at - Width] * better[at - Width];
                better[at] = value * pivots[at];
            }
            for (var at = size - 1; at >= 0; at--)
            {
                var value = 0.0;
                if (right[at] > 0)
                    value += right[at] * better[at + 1];
                if (up[at] > 0)
                    value += up[at] * better[at + Width];
                better[at] += value * pivots[at];
            }
        }

        static double Dot(double[] one, double[] other)
        {
            var total = 0.0;
            for (var at = 0; at < one.Length; at++)
                total += one[at] * other[at];
            return total;
        }
    }
}
