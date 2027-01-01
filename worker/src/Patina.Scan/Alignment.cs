using System.Numerics;

namespace Patina.Scan;

/// <summary>Turns and moves a scan. It never stretches it.</summary>
internal readonly record struct Pose(Quaternion Turn, Vector3 Move)
{
    public Vector3 Apply(Vector3 point) => Vector3.Transform(point, Turn) + Move;
    public Vector3 Rotate(Vector3 direction) => Vector3.Transform(direction, Turn);
}

/// <summary>
/// Lays a scan over a part. It starts from many directions, because nobody says how the scan lies, and goes downhill from each: every point of
/// the scan pulls towards the plane of the part's surface nearest to it, and the turn and the move that bring them closest together are
/// solved for, again and again (Chen and Medioni, "Object modelling by registration of multiple range images", 1992).
/// </summary>
internal sealed class Alignment(Surface part, CancellationToken cancel)
{
    private const int Starts = 600, FewPoints = 400, SomePoints = 5_000, ManyPoints = 50_000;
    private const int Kept = 12;

    // The furthest points don't count at first. The scan may have parts of its table, and a wrong start puts many points far away.
    private const double Counted = 0.8;

    // No point makes a position look worse than one this far away would, as a share of the part's size.
    private const double WorstShare = 0.02;

    // Two positions are different from this on.
    private const double DegreesApart = 10;
    private const float ShareApart = 0.03f;

    /// <summary>
    /// A position, and how far the scan is from the part in it: the root of the mean square of all its points, in mm. All of them, because one
    /// small hole may be all that says which way round a part lies.
    /// </summary>
    public readonly record struct Fit(Pose Pose, double Error);

    /// <summary>The best position, and the next best one that is clearly another, if any is left.</summary>
    public (Fit Best, Fit? Next) Find(Surface scan)
    {
        var few = scan.Sample(FewPoints);
        var fits = new Fit[Starts];
        Parallel.For(0, Starts, new ParallelOptions { CancellationToken = cancel }, i =>
        {
            var turn = Direction(i);
            var start = new Pose(turn, part.Middle - Vector3.Transform(scan.Middle, turn));
            fits[i] = Settle(few, start, 30, 1e-3);
        });

        var some = scan.Sample(SomePoints);
        var different = new List<Fit>();
        foreach (var fit in fits.OrderBy(it => it.Error))
        {
            if (different.Count >= Kept)
                break;
            if (different.TrueForAll(it => AreApart(it.Pose, fit.Pose, scan.Middle)))
                different.Add(fit);
        }
        var better = new Fit[different.Count];
        Parallel.For(0, better.Length, new ParallelOptions { CancellationToken = cancel }, i =>
        {
            var near = Settle(some, different[i].Pose, 40, 1e-4);
            // Once more with every point, or nothing would turn a round part until its holes lie over each other.
            var all = Settle(some, near.Pose, 40, 1e-4, 1);
            better[i] = all.Error < near.Error ? all : near;
        });
        var sorted = better.OrderBy(it => it.Error).ToList();
        var best = new Fit(Finish(scan.Sample(ManyPoints), sorted[0].Pose), sorted[0].Error);
        var next = sorted.Skip(1).Where(it => AreApart(it.Pose, best.Pose, scan.Middle)).Select(it => (Fit?)it).FirstOrDefault();
        return (best, next);
    }

    /// <summary>Goes downhill with the nearest points, until it hardly moves.</summary>
    private Fit Settle(SurfacePoint[] points, Pose pose, int steps, double stopMm, double counted = Counted)
    {
        var (away, at, normals) = (new double[points.Length], new Vector3[points.Length], new Vector3[points.Length]);
        var weights = new double[points.Length];
        for (var step = 0; ; step++)
        {
            cancel.ThrowIfCancellationRequested();
            for (var i = 0; i < points.Length; i++)
                Look(points[i], pose, i, at, normals, away);
            var limit = Math.Sqrt(Nth(away, it => it * it, counted));
            for (var i = 0; i < points.Length; i++)
                weights[i] = Math.Abs(away[i]) <= limit ? 1 : 0;
            var worst = WorstShare * part.SizeMm;
            var error = Math.Sqrt(away.Average(it => Math.Min(it * it, worst * worst)));
            if (step >= steps)
                return new Fit(pose, error);
            var (moved, distance) = Step(pose, at, normals, away, weights);
            if (distance < stopMm)
                return new Fit(moved, error);
            pose = moved;
        }
    }

    /// <summary>The last steps, with many points. Places that differ much, such as a dent, count less and less (Tukey's weights).</summary>
    private Pose Finish(SurfacePoint[] points, Pose pose)
    {
        var (away, at, normals) = (new double[points.Length], new Vector3[points.Length], new Vector3[points.Length]);
        var weights = new double[points.Length];
        for (var step = 0; step < 60; step++)
        {
            cancel.ThrowIfCancellationRequested();
            var now = pose;
            Parallel.For(0, points.Length, i => Look(points[i], now, i, at, normals, away));
            // 1.4826 × the median is the usual spread of errors, and 4.685 times that is where a point stops counting.
            var furthest = 4.685 * Math.Max(0.01, 1.4826 * Nth(away, Math.Abs, 0.5));
            for (var i = 0; i < points.Length; i++)
            {
                var share = away[i] / furthest;
                weights[i] = Math.Abs(share) < 1 ? Math.Pow(1 - share * share, 2) : 0;
            }
            (pose, var distance) = Step(pose, at, normals, away, weights);
            if (distance < 1e-5)
                break;
        }
        return pose;
    }

    private void Look(SurfacePoint point, Pose pose, int i, Vector3[] at, Vector3[] normals, double[] away)
    {
        var here = pose.Apply(point.At);
        var (nearest, distance, triangle) = part.Nearest(here);
        at[i] = here;
        var normal = triangle < 0 ? Vector3.Zero : part.Normal(triangle);
        var front = Vector3.Dot(here - nearest, normal);
        // In front of an edge or a corner, the way there says more than the way the triangle faces.
        normals[i] = distance > 1e-4f && MathF.Abs(front) < 0.99f * distance ? (here - nearest) / distance : normal;
        away[i] = Vector3.Dot(here - nearest, normals[i]);
    }

    /// <summary>Solves for the small turn and move that bring the points closest to their planes. Also says how far that moves the scan.</summary>
    private (Pose Pose, double MovedMm) Step(Pose pose, Vector3[] at, Vector3[] normals, double[] away, double[] weights)
    {
        // Turned around the part's middle, and measured in its size, so that turning and moving weigh alike.
        double scale = Math.Max(part.SizeMm / 2, 1e-6);
        var matrix = new double[6, 7];
        Span<double> row = stackalloc double[6];
        for (var i = 0; i < at.Length; i++)
        {
            if (weights[i] == 0)
                continue;
            var turn = Vector3.Cross(at[i] - part.Middle, normals[i]);
            (row[0], row[1], row[2]) = (turn.X / scale, turn.Y / scale, turn.Z / scale);
            (row[3], row[4], row[5]) = (normals[i].X, normals[i].Y, normals[i].Z);
            for (var j = 0; j < 6; j++)
            {
                for (var k = j; k < 6; k++)
                    matrix[j, k] += weights[i] * row[j] * row[k];
                matrix[j, 6] -= weights[i] * row[j] * away[i];
            }
        }
        var trace = 0.0;
        for (var j = 0; j < 6; j++)
        {
            trace += matrix[j, j];
            for (var k = 0; k < j; k++)
                matrix[j, k] = matrix[k, j];
        }
        if (trace <= 0)
            return (pose, 0);
        // A ball can turn freely and a plate can slide. This keeps such a direction still instead of letting it run away.
        for (var j = 0; j < 6; j++)
            matrix[j, j] += 1e-9 * trace;
        if (Solve(matrix) is not { } found)
            return (pose, 0);
        var axis = new Vector3((float)(found[0] / scale), (float)(found[1] / scale), (float)(found[2] / scale));
        var angle = axis.Length();
        // No more than 30° at once, because the planes are only right close by.
        var turned = angle > 1e-12f ? Quaternion.CreateFromAxisAngle(axis / angle, MathF.Min(angle, MathF.PI / 6)) : Quaternion.Identity;
        var move = new Vector3((float)found[3], (float)found[4], (float)found[5]);
        var next = new Pose(
            Quaternion.Normalize(Quaternion.Concatenate(pose.Turn, turned)),
            Vector3.Transform(pose.Move - part.Middle, turned) + part.Middle + move);
        return (next, move.Length() + angle * scale);
    }

    /// <summary>Six equations, by elimination with the largest pivot.</summary>
    private static double[]? Solve(double[,] rows)
    {
        for (var i = 0; i < 6; i++)
        {
            var pivot = i;
            for (var j = i + 1; j < 6; j++)
            {
                if (Math.Abs(rows[j, i]) > Math.Abs(rows[pivot, i]))
                    pivot = j;
            }
            if (!(Math.Abs(rows[pivot, i]) > 0) || !double.IsFinite(rows[pivot, i]))
                return null;
            for (var k = i; k < 7; k++)
                (rows[i, k], rows[pivot, k]) = (rows[pivot, k], rows[i, k]);
            for (var j = i + 1; j < 6; j++)
            {
                var times = rows[j, i] / rows[i, i];
                for (var k = i; k < 7; k++)
                    rows[j, k] -= times * rows[i, k];
            }
        }
        var found = new double[6];
        for (var i = 5; i >= 0; i--)
        {
            var sum = rows[i, 6];
            for (var k = i + 1; k < 6; k++)
                sum -= rows[i, k] * found[k];
            found[i] = sum / rows[i, i];
        }
        return Array.TrueForAll(found, double.IsFinite) ? found : null;
    }

    /// <summary>The value that this share of them is under.</summary>
    private static double Nth(double[] values, Func<double, double> of, double share)
    {
        var sorted = Array.ConvertAll(values, it => of(it));
        Array.Sort(sorted);
        return sorted[(int)Math.Min(sorted.Length - 1, sorted.Length * share)];
    }

    private bool AreApart(Pose a, Pose b, Vector3 middle)
    {
        var turn = Math.Abs(Quaternion.Dot(a.Turn, b.Turn));
        return 2 * Math.Acos(Math.Min(1, turn)) * 180 / Math.PI > DegreesApart
            || (a.Apply(middle) - b.Apply(middle)).Length() > ShareApart * part.SizeMm;
    }

    /// <summary>
    /// Directions spread evenly over all turns, about 25° from each other (Alexa, "Super-Fibonacci spirals: fast, low-discrepancy sampling of
    /// SO(3)", 2022). The first one leaves the scan as it is.
    /// </summary>
    internal static Quaternion Direction(int i)
    {
        if (i == 0)
            return Quaternion.Identity;
        var s = i + 0.5;
        var t = s / Starts;
        var d = 2 * Math.PI * s;
        var (r, other) = (Math.Sqrt(t), Math.Sqrt(1 - t));
        var (alpha, beta) = (d / Math.Sqrt(2), d / 1.533751168755204288118041);
        return Quaternion.Normalize(new Quaternion(
            (float)(r * Math.Sin(alpha)), (float)(r * Math.Cos(alpha)), (float)(other * Math.Sin(beta)), (float)(other * Math.Cos(beta))));
    }
}
