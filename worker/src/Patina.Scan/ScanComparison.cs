using System.Numerics;

namespace Patina.Scan;

/// <summary>A place where the scan differs from the part.</summary>
/// <param name="AtMm">On the part's surface, in the part's own coordinates.</param>
/// <param name="DifferenceMm">Positive where the scan has more material than the part, negative where it has less.</param>
public sealed record Difference(Vector3 AtMm, double DifferenceMm);

/// <summary>Where a scan differs from a part, and by how much (row 64 in docs/decisions.md). Data, never a result.</summary>
/// <param name="ScanTriangles">How many the scan has.</param>
/// <param name="Within">The share of the scan that is no further from the part than each of <see cref="Comparison.LimitsMm"/>.</param>
/// <param name="MeanMm">By the scan's area. Positive if the scan is larger on the whole.</param>
/// <param name="Covered">The share of the part's surface that the scan has something for.</param>
/// <param name="Outwards">The largest differences where the scan has more, the largest first, each in a place of its own.</param>
/// <param name="Inwards">The same where it has less.</param>
/// <param name="Field">The difference at the middle of each of the part's triangles, in mm. Not a number where the scan has nothing.</param>
/// <param name="Doubts">Why this may not say what it seems to. Empty if nothing looked wrong.</param>
public sealed record Comparison(
    int ScanTriangles, IReadOnlyList<double> Within, double MeanMm, double Covered,
    IReadOnlyList<Difference> Outwards, IReadOnlyList<Difference> Inwards, float[] Field, IReadOnlyList<string> Doubts)
{
    public static IReadOnlyList<double> LimitsMm { get; } = [0.1, 0.2, 0.5];
}

public static class ScanComparison
{
    private const int Points = 200_000;
    private const int MostPlaces = 3;

    // Where the nearest place on the scan lies more to the side than in front, the scan has a hole there.
    private const float AsideMm = 0.1f;

    // Beyond this share of the part's size, a place counts as not scanned at all.
    private const float FurthestShare = 0.1f;

    // Another position counts as good as the best one up to this.
    private const double AsGood = 1.2, AsGoodMm = 0.01;

    /// <param name="part">Three corners for each triangle.</param>
    public static Comparison Compare(Vector3[] part, Vector3[] scan, CancellationToken cancel = default)
    {
        var solid = new Surface(part);
        var scanned = new Surface(scan);
        if (!(solid.AreaMm2 > 0) || !(scanned.AreaMm2 > 0))
            throw new ScanException($"The {(solid.AreaMm2 > 0 ? "scan" : "part")} has no surface to compare.");
        EnsureSameUnit(solid, scanned);

        var (best, next) = new Alignment(solid, cancel).Find(scanned);
        var doubts = new List<string>();

        // Moved once, so that both surfaces are in the part's own coordinates.
        var moved = new Vector3[scan.Length];
        Parallel.For(0, scan.Length, i => moved[i] = best.Pose.Apply(scan[i]));
        var laid = new Surface(moved);
        var points = laid.Sample(Points);

        // Some programs write a scan inside out. Which side is out then comes from the part.
        var facing = new bool[points.Length];
        Parallel.For(0, points.Length, i =>
        {
            var (_, _, triangle) = solid.Nearest(points[i].At);
            facing[i] = triangle >= 0 && Vector3.Dot(solid.Normal(triangle), points[i].Normal) > 0;
        });
        if (facing.Count(it => it) < points.Length / 2)
        {
            for (var i = 0; i < moved.Length; i += 3)
                (moved[i + 1], moved[i + 2]) = (moved[i + 2], moved[i + 1]);
            laid = new Surface(moved);
            points = laid.Sample(Points);
        }
        cancel.ThrowIfCancellationRequested();

        var away = new float[points.Length];
        var on = new Vector3[points.Length];
        Parallel.For(0, points.Length, i =>
        {
            var found = solid.Nearest(points[i].At, points[i].Normal);
            // A small triangle of a rough scan can face any way, and would otherwise find a surface across the part.
            if (found.Triangle < 0 || !BelongTogether(laid, points[i].At, solid, found.At, found.Triangle, 0))
                found = solid.Nearest(points[i].At);
            on[i] = found.At;
            away[i] = Vector3.Dot(points[i].At - found.At, solid.Normal(found.Triangle)) < 0 ? -found.Distance : found.Distance;
        });
        cancel.ThrowIfCancellationRequested();

        var field = new float[solid.Count];
        var furthest = FurthestShare * solid.SizeMm;
        Parallel.For(0, field.Length, i =>
        {
            field[i] = float.NaN;
            var normal = solid.Normal(i);
            var from = solid.MiddleOf(i);
            var (at, distance, triangle) = laid.Nearest(from, normal, furthest);
            if (triangle < 0)
                return;
            var front = normal == Vector3.Zero ? distance : Vector3.Dot(at - from, normal);
            var aside = MathF.Sqrt(MathF.Max(0, distance * distance - front * front));
            if (aside > MathF.Abs(front) + AsideMm)
                return;
            // A side that wasn't scanned would otherwise show the distance to the next surface behind it.
            if (!BelongTogether(solid, from, laid, at, triangle, AsideMm))
                return;
            field[i] = front < 0 ? -distance : distance;
        });
        var (covered, all) = (0.0, 0.0);
        for (var i = 0; i < field.Length; i++)
        {
            var area = solid.AreaOf(i);
            all += area;
            covered += float.IsNaN(field[i]) ? 0 : area;
        }

        var sizes = Array.ConvertAll(away, MathF.Abs);
        Array.Sort(sizes);
        var middle = sizes[sizes.Length / 2];
        if (middle > 0.02 * solid.SizeMm)
            doubts.Add($"Half of the scan is more than {middle:0.#} mm from the part, so it may be a scan of something else, or Patina laid it over the wrong way.");
        if (next is { } other && other.Error <= best.Error * AsGood + AsGoodMm)
            doubts.Add("The scan fits about as well in another position, as with a part that looks the same from two sides. A difference can then be shown at the wrong place.");
        if (covered < all / 2)
            doubts.Add("The scan covers less than half of the part, so its position is less certain.");

        return new Comparison(
            scanned.Count, [.. Comparison.LimitsMm.Select(limit => sizes.Count(it => it <= limit) / (double)sizes.Length)],
            away.Average(it => (double)it), covered / all, Largest(1), Largest(-1), field, doubts);

        IReadOnlyList<Difference> Largest(int side)
        {
            var places = new List<Difference>();
            var apart = 0.1f * solid.SizeMm;
            foreach (var i in Enumerable.Range(0, away.Length).Where(it => away[it] * side > 0).OrderByDescending(it => away[it] * side))
            {
                if (places.Count == MostPlaces)
                    break;
                if (places.TrueForAll(it => Vector3.Distance(it.AtMm, on[i]) > apart))
                    places.Add(new Difference(on[i], away[i]));
            }
            return places;
        }
    }

    /// <summary>
    /// Whether the place found on <paramref name="other"/> stands for this one on <paramref name="own"/>. If it is much nearer to another
    /// place there, it belongs to that one.
    /// </summary>
    private static bool BelongTogether(Surface own, Vector3 from, Surface other, Vector3 found, int triangle, float slackMm)
    {
        var half = Vector3.Distance(from, found) / 2;
        var back = own.Nearest(found, other.Normal(triangle));
        return back.Triangle < 0 || back.Distance >= half || Vector3.Distance(back.At, from) <= half + slackMm;
    }

    /// <summary>An STL file has no unit. One in inches or metres is refused instead of guessed at.</summary>
    private static void EnsureSameUnit(Surface part, Surface scan)
    {
        var ratio = scan.Spread(scan.Sample(10_000)) / part.Spread(part.Sample(10_000));
        if (ratio is >= 0.2 and <= 3)
            return;
        (double Factor, string Name)[] units = [(1 / 25.4, "inches"), (0.1, "cm"), (0.001, "metres"), (1000, "µm")];
        var unit = units.FirstOrDefault(it => ratio / it.Factor is > 0.8 and < 1.25).Name;
        var size = ratio < 1 ? $"{1 / ratio:0.#} times smaller than" : $"{ratio:0.#} times larger than";
        throw new ScanException(
            $"The scan is {size} the part{(unit is null ? "" : $", as if it were in {unit}")}. An STL file doesn't say its unit, and Patina needs mm. Export the scan in mm, without its surroundings.");
    }
}
