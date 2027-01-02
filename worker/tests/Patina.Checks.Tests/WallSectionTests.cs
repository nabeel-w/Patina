using Patina.Checks.Formulas;
using Xunit;

namespace Patina.Checks.Tests;

/// <summary>
/// The conduction between two fluids through a cut of the part, against exact answers (#247). The limit was committed before the first
/// result. Never raise it.
/// </summary>
public sealed class WallSectionTests
{
    private const double MostOff = 0.03;

    /// <param name="shape">The distance to the surface in mm, negative in solid, and what lies there if it isn't solid.</param>
    internal static WallSection Section(double wide, double high, double spacing, Func<double, double, (double Distance, SectionPlace Place)> shape)
    {
        var (width, height) = ((int)Math.Ceiling((wide / spacing) - 1e-6) + 1, (int)Math.Ceiling((high / spacing) - 1e-6) + 1);
        var (distances, places) = (new float[width * height], new SectionPlace[width * height]);
        for (var at = 0; at < distances.Length; at++)
        {
            var (distance, place) = shape(at % width * spacing, at / width * spacing);
            distances[at] = (float)distance;
            places[at] = distances[at] < 0 ? SectionPlace.Solid : place;
        }
        return new(width, height, spacing, distances, places);
    }

    private static void Near(double exact, WallSection section, double firstFilm = double.PositiveInfinity, double secondFilm = double.PositiveInfinity)
    {
        var found = section.Conductance(firstFilm, secondFilm, TestContext.Current.CancellationToken);
        Assert.NotNull(found);
        Assert.InRange(found.Value / exact, 1 - MostOff, 1 + MostOff);
    }

    // A wall whose sides don't lie on samples. The samples at the edge stand for half a spacing less than their share.
    [Theory]
    [InlineData(1.25, 0.125)]
    [InlineData(1.31, 0.25)]
    [InlineData(0.77, 0.25)]
    public void A_flat_wall_conducts_its_width_over_its_thickness(double thick, double spacing)
    {
        const double wide = 20;
        var section = Section(wide, 4, spacing, (_, y) => (Math.Max(1.07 - y, y - 1.07 - thick), y < 1.07 ? SectionPlace.First : SectionPlace.Second));

        Near((wide + spacing) / thick, section);
    }

    /// <summary>One pipe inside another, not in its middle: 2π / arcosh((D² + d² − 4 z²) / (2 D d)). With z = 0 that is 2π / ln(D / d).</summary>
    /// <remarks>F. P. Incropera and others, Fundamentals of Heat and Mass Transfer, 7th edition, table 4.1, case 7.</remarks>
    [Theory]
    [InlineData(0, 0.25)]
    [InlineData(1.3, 0.25)]
    [InlineData(1.3, 0.125)]
    [InlineData(2.2, 0.125)]
    public void A_pipe_inside_another_conducts_what_the_textbook_says(double off, double spacing)
    {
        const double outer = 5, inner = 2;
        var section = Section(12, 12, spacing, (x, y) =>
        {
            var (fromOuter, fromInner) = (outer - Math.Sqrt(Math.Pow(x - 6.03, 2) + Math.Pow(y - 5.96, 2)), inner - Math.Sqrt(Math.Pow(x - 6.03 - off, 2) + Math.Pow(y - 5.96, 2)));
            return fromOuter < 0 ? (-fromOuter, SectionPlace.Second) : fromInner > 0 ? (fromInner, SectionPlace.First) : (-Math.Min(fromOuter, -fromInner), SectionPlace.Solid);
        });

        Near(2 * Math.PI / Math.Acosh((Math.Pow(2 * outer, 2) + Math.Pow(2 * inner, 2) - (4 * off * off)) / (8 * outer * inner)), section);
    }

    // From here to the strips, with films of fluid on the surfaces (#295). The limit is the one above, and was kept before the first result.
    [Theory]
    [InlineData(0.05, 0.05)]
    [InlineData(2, 0.1)]
    [InlineData(1, double.PositiveInfinity)]
    public void Films_on_a_flat_wall_add_their_resistance_to_it(double first, double second)
    {
        const double wide = 20, thick = 1.25, spacing = 0.125;
        var section = Section(wide, 4, spacing, (_, y) => (Math.Max(1.07 - y, y - 1.07 - thick), y < 1.07 ? SectionPlace.First : SectionPlace.Second));

        Near((wide + spacing) / (thick + (1 / first) + (1 / second)), section, first, second);
    }

    /// <summary>A surface that faces every way: 2π / (1 / (r h) + ln(R / r) + 1 / (R H)), with h and H ÷ the conductivity.</summary>
    /// <remarks>F. P. Incropera and others, Fundamentals of Heat and Mass Transfer, 7th edition, section 3.3.1.</remarks>
    [Theory]
    [InlineData(0.05, 0.05, 0.25)]
    [InlineData(1, 0.2, 0.25)]
    [InlineData(0.2, 3, 0.125)]
    public void Films_on_a_pipe_cover_its_true_surface(double inside, double outside, double spacing)
    {
        const double outer = 5, inner = 2;
        var section = Section(12, 12, spacing, (x, y) =>
        {
            var from = Math.Sqrt(Math.Pow(x - 6.03, 2) + Math.Pow(y - 5.96, 2));
            return from > outer ? (from - outer, SectionPlace.Second) : from < inner ? (inner - from, SectionPlace.First) : (-Math.Min(outer - from, from - inner), SectionPlace.Solid);
        });

        Near(2 * Math.PI / ((1 / (inner * inside)) + Math.Log(outer / inner) + (1 / (outer * outside))), section, inside, outside);
    }

    /// <summary>
    /// A fin whose root is at one temperature, and that loses no heat through its tip, gives h × its surface × tanh(m L) / (m L). That is the
    /// textbook's fin efficiency, which HeatFormulasTests compares with the textbook's own numbers.
    /// </summary>
    [Theory]
    [InlineData(2, 0.5, 0.02)] // 99.3% as good as its root.
    [InlineData(4, 0.5, 0.06)]
    [InlineData(8, 0.5, 0.1)] // 31%
    [InlineData(6, 1, 0.1)]
    public void A_fin_is_as_good_as_the_textbook_says(double length, double thick, double film)
    {
        // Half of it, up to its line of symmetry, half a spacing outside the samples.
        const double low = 0.52;
        var spacing = thick / 2 / 8;
        var section = Section(2, low + length + 0.5, spacing, (x, y) =>
        {
            var aside = x + (spacing / 2) - (thick / 2);
            return y < low ? (low - y, SectionPlace.Second) : y > low + length ? (y - low - length, SectionPlace.Outside)
                : aside > 0 ? (aside, SectionPlace.First) : (-Math.Min(-aside, Math.Min(y - low, low + length - y)) - 1e-9, SectionPlace.Solid);
        });

        // In these formulas only the ratio of h and the conductivity counts. 1,000 turns 1/mm into 1/m.
        var efficiency = HeatFormulas.FinEfficiency(film * 1000, 1, thick, length).Value!.Value;
        Near(film * length * efficiency, section, film);
    }

    /// <summary>
    /// Patina finds the share that is left with every second sample of a large cut. The limit, 1%, was set before this test first ran. The
    /// fin has as few samples across it as Patina allows, and the cut without them gives the answer to compare with.
    /// </summary>
    [Theory]
    [InlineData(2, 0.5, 0.02)]
    [InlineData(4, 0.5, 0.06)]
    [InlineData(8, 0.5, 0.1)]
    [InlineData(6, 1, 0.1)]
    public void Every_second_sample_gives_the_same_share(double length, double thick, double film)
    {
        const double low = 0.52, middle = 1.51;
        var section = Section(3, low + length + 1, thick / 12, (x, y) =>
        {
            var aside = Math.Abs(x - middle) - (thick / 2);
            return y < low ? (low - y, SectionPlace.Second)
                : y < low + thick ? (-Math.Min(y - low, aside < 0 ? low + length - y : low + thick - y) - 1e-9, SectionPlace.Solid)
                : aside < 0 && y < low + length ? (-Math.Min(-aside, low + length - y), SectionPlace.Solid)
                : (Math.Min(y - low - thick, aside < 0 ? y - low - length : y < low + length ? aside : Math.Sqrt((aside * aside) + Math.Pow(y - low - length, 2))), SectionPlace.First);
        });

        double Share(WallSection it) => it.Left(it.Conductance(TestContext.Current.CancellationToken)!.Value, film, 10 * film, TestContext.Current.CancellationToken)!.Value;
        var (all, half) = (Share(section), Share(section.Coarser()));
        Assert.True(all < 0.99, $"With {all} there is nothing to compare.");
        Assert.InRange(half / all, 0.99, 1.01);
    }

    /// <summary>
    /// Strips of a fluid along one face of a plate with nothing between them, and the other fluid over all of the other face. A map
    /// with elliptic functions turns half of one strip's share into a rectangle, so the answer is exact.
    /// </summary>
    /// <remarks>
    /// The map of a rectangle to a half plane by sn is in the Digital Library of Mathematical Functions, section 22.18(ii). With
    /// K'(m) / K(m) = thickness ÷ half pitch and s = sn²(K(m) × covered share, m), the conductance is K(m s) / K'(m s). The heat flow has
    /// a sharp peak at the edge of a strip, so this is the hardest case. With 10 samples across the strip
    /// and the plate it was 3.2% low, which misses the limit, so Patina wants at least 12.
    /// </remarks>
    [Theory]
    [InlineData(2, 4, 1, 0.0625)]
    [InlineData(2, 4, 4, 0.0625)]
    [InlineData(2, 4, 12, 0.0625)]
    [InlineData(2, 10, 3, 0.0625)]
    [InlineData(2, 4, 4, 0.125)]
    [InlineData(2, 4, 1, 1 / 12.0)] // As few samples across the thinnest place as Patina allows.
    [InlineData(1, 10, 6, 1 / 12.0)]
    public void Heat_spreads_from_strips_into_a_plate_as_far_as_the_exact_answer_says(double strip, double pitch, double thick, double spacing)
    {
        // Half a strip and half of what is beside it. The edges are lines of symmetry, half a spacing outside the samples.
        var (half, covered) = (pitch / 2, strip / 2);
        var count = (int)Math.Round(half / spacing);
        const double low = 1.03;
        var section = Section((count - 1) * spacing, thick + 2, spacing, (x, y) =>
        {
            var there = x + (spacing / 2);
            return y > low + thick ? (y - low - thick, SectionPlace.Second) : y < low ? (low - y, there < covered ? SectionPlace.First : SectionPlace.Outside) : (-Math.Min(low + thick - y, y - low) - 1e-6, SectionPlace.Solid);
        });

        Near(Exact(covered / half, thick / half), section);
    }

    [Fact]
    public void The_exact_answer_for_strips_is_a_flat_wall_when_they_cover_everything()
    {
        Assert.Equal(1 / 0.7, Exact(1, 0.7), 1e-9);
        // Far below narrow strips, each adds the known resistance of (1/π) ln(1 / sin(π share / 2)) × 2 to that of the flat wall.
        const double share = 0.2, thick = 3;
        Assert.Equal(1 / (thick + (2 / Math.PI * Math.Log(1 / Math.Sin(Math.PI * share / 2)))), Exact(share, thick), 1e-3);
    }

    [Fact]
    public void Without_solid_between_them_there_is_no_answer()
    {
        Assert.Null(Section(10, 10, 0.5, (x, _) => (1, x < 5 ? SectionPlace.First : SectionPlace.Second)).Conductance(TestContext.Current.CancellationToken));
        // Two plates that don't touch.
        Assert.Null(Section(10, 20, 0.5, (_, y) => y < 2 ? (2 - y, SectionPlace.First) : y < 5 ? (-1, SectionPlace.Solid) : y < 8 ? (1, SectionPlace.Outside) : y < 12 ? (-1, SectionPlace.Solid) : (1, SectionPlace.Second))
            .Conductance(TestContext.Current.CancellationToken));
        // Nor is there one if a fluid takes no heat, or nobody knows how much.
        var wall = Section(10, 4, 0.5, (_, y) => (Math.Max(1.1 - y, y - 2.9), y < 1.1 ? SectionPlace.First : SectionPlace.Second));
        Assert.NotNull(wall.Conductance(1, 1, TestContext.Current.CancellationToken));
        Assert.Null(wall.Conductance(0, 1, TestContext.Current.CancellationToken));
        Assert.Null(wall.Conductance(1, double.NaN, TestContext.Current.CancellationToken));
    }

    /// <summary>Of half a strip. Lengths are ÷ half the pitch.</summary>
    private static double Exact(double covered, double thick)
    {
        // K'/K falls as m grows.
        var (low, high) = (0.0, 1.0);
        for (var i = 0; i < 200; i++)
        {
            var middle = (low + high) / 2;
            (low, high) = K(1 - middle) / K(middle) > thick ? (middle, high) : (low, middle);
        }
        var m = (low + high) / 2;
        var sn = Sn(K(m) * covered, m);
        return K(m * sn * sn) / K(1 - (m * sn * sn));
    }

    /// <summary>The complete elliptic integral, by the arithmetic-geometric mean.</summary>
    private static double K(double m)
    {
        var (a, b) = (1.0, Math.Sqrt(Math.Max(1 - m, 1e-300)));
        for (var i = 0; i < 40; i++)
            (a, b) = ((a + b) / 2, Math.Sqrt(a * b));
        return Math.PI / (2 * a);
    }

    /// <summary>By descending Landen's transformation, DLMF 22.20(ii).</summary>
    private static double Sn(double u, double m)
    {
        var (a, c) = (new double[20], new double[20]);
        var b = Math.Sqrt(1 - m);
        (a[0], c[0]) = (1, Math.Sqrt(m));
        for (var n = 1; n < a.Length; n++)
            (a[n], c[n], b) = ((a[n - 1] + b) / 2, (a[n - 1] - b) / 2, Math.Sqrt(a[n - 1] * b));
        var angle = Math.Pow(2, a.Length - 1) * a[^1] * u;
        for (var n = a.Length - 1; n > 0; n--)
            angle = (angle + Math.Asin(Math.Clamp(c[n] / a[n] * Math.Sin(angle), -1, 1))) / 2;
        return Math.Sin(angle);
    }
}
