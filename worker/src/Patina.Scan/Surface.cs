using System.Numerics;

namespace Patina.Scan;

/// <summary>A point on a surface, and the way out of the solid there, with length 1.</summary>
internal readonly record struct SurfacePoint(Vector3 At, Vector3 Normal);

/// <summary>Triangles in a tree of boxes, so that the nearest place on them is found quickly.</summary>
internal sealed class Surface
{
    private const int InLeaf = 4;
    private const int Deepest = 60;

    // Two triangles are as near as each other up to this, which is about how well a number of a few digits can say it.
    private const float SameMm = 2e-5f;

    // A surface faces the same way within about 70°. At 90°, rounding alone would decide about a side at a right angle.
    private const float LeastFacing = 0.35f;

    private const int ApartAbove = 50_000; // Smaller pieces aren't worth a thread of their own.

    private readonly Vector3[] _corners;
    private readonly Vector3[] _normals;
    private readonly int[] _order;
    private readonly Node[] _nodes;
    private int _count = 1;

    // A leaf has the triangles from First on. Any other node has its two children at First and First + 1.
    private struct Node
    {
        public Vector3 Low, High;
        public int First, Triangles;
    }

    /// <param name="corners">Three for each triangle, anticlockwise when seen from outside.</param>
    public Surface(Vector3[] corners)
    {
        _corners = corners;
        var count = corners.Length / 3;
        _normals = new Vector3[count];
        _order = new int[count];
        var middles = new Vector3[count];
        double area = 0;
        var middle = (X: 0.0, Y: 0.0, Z: 0.0);
        for (var i = 0; i < count; i++)
        {
            var (a, b, c) = Triangle(i);
            var cross = Vector3.Cross(b - a, c - a);
            var twice = cross.Length();
            _normals[i] = twice > 0 ? cross / twice : Vector3.Zero;
            _order[i] = i;
            middles[i] = (a + b + c) / 3;
            area += twice / 2;
            middle = (middle.X + middles[i].X * twice / 2, middle.Y + middles[i].Y * twice / 2, middle.Z + middles[i].Z * twice / 2);
        }
        AreaMm2 = area;
        Middle = area > 0 ? new Vector3((float)(middle.X / area), (float)(middle.Y / area), (float)(middle.Z / area)) : Vector3.Zero;
        _nodes = new Node[Math.Max(1, 2 * count)];
        Split(0, 0, count, middles, 0);
        SizeMm = count > 0 ? (_nodes[0].High - _nodes[0].Low).Length() : 0;
    }

    public int Count => _normals.Length;
    public double AreaMm2 { get; }

    /// <summary>The middle of the surface, by area.</summary>
    public Vector3 Middle { get; }

    /// <summary>The diagonal of the box around it.</summary>
    public float SizeMm { get; }

    public (Vector3 A, Vector3 B, Vector3 C) Triangle(int i) => (_corners[3 * i], _corners[3 * i + 1], _corners[3 * i + 2]);

    /// <summary>Zero for a triangle without an area.</summary>
    public Vector3 Normal(int i) => _normals[i];

    public Vector3 MiddleOf(int i) => (_corners[3 * i] + _corners[3 * i + 1] + _corners[3 * i + 2]) / 3;

    public double AreaOf(int i)
    {
        var (a, b, c) = Triangle(i);
        return Vector3.Cross(b - a, c - a).Length() / 2;
    }

    /// <summary>How far the surface lies from its middle: the root of the mean square, by area. Turning it changes nothing.</summary>
    public double Spread(IReadOnlyList<SurfacePoint> points) => Math.Sqrt(points.Average(it => (double)(it.At - Middle).LengthSquared()));

    /// <summary>Points spread evenly over the area, always the same ones, whatever the size of its triangles.</summary>
    public SurfacePoint[] Sample(int count)
    {
        var points = new SurfacePoint[count];
        var (each, passed, triangle) = (AreaMm2 / count, 0.0, -1);
        var area = 0.0;
        for (var i = 0; i < count; i++)
        {
            var wanted = (i + 0.5) * each;
            while (triangle < 0 || (passed + area < wanted && triangle + 1 < Count))
            {
                passed += area;
                area = AreaOf(++triangle);
            }
            // Two numbers that fill the unit square evenly, one after another.
            var (u, v) = ((float)(0.5 + i * 0.7548776662466927 - Math.Floor(0.5 + i * 0.7548776662466927)), (float)(0.5 + i * 0.5698402909980532 - Math.Floor(0.5 + i * 0.5698402909980532)));
            if (u + v > 1)
                (u, v) = (1 - u, 1 - v);
            var (a, b, c) = Triangle(triangle);
            points[i] = new SurfacePoint(a + (b - a) * u + (c - a) * v, _normals[triangle]);
        }
        return points;
    }

    /// <summary>The nearest place on the surface.</summary>
    /// <param name="facing">Only triangles that face this way count, within about 70°. Otherwise a point on one side of a thin wall could find the other side. Zero for any.</param>
    /// <returns>Triangle -1 if none is within <paramref name="within"/>.</returns>
    public (Vector3 At, float Distance, int Triangle) Nearest(Vector3 from, Vector3 facing = default, float within = float.PositiveInfinity)
    {
        var (best, at, found, straight) = (within * within, from, -1, 0f);
        Span<(int Node, float Distance)> waiting = stackalloc (int, float)[Deepest + 4];
        var left = 0;
        waiting[left++] = (0, ToBox(from, _nodes[0]));
        while (left > 0)
        {
            var (index, distance) = waiting[--left];
            if (distance > best)
                continue;
            ref readonly var node = ref _nodes[index];
            if (node.Triangles == 0)
            {
                var (first, second) = (node.First, node.First + 1);
                var (toFirst, toSecond) = (ToBox(from, _nodes[first]), ToBox(from, _nodes[second]));
                // The nearer one is looked at first, so it goes on top.
                if (toFirst < toSecond)
                    (first, second, toFirst, toSecond) = (second, first, toSecond, toFirst);
                if (toFirst <= best)
                    waiting[left++] = (first, toFirst);
                if (toSecond <= best)
                    waiting[left++] = (second, toSecond);
                continue;
            }
            for (var i = node.First; i < node.First + node.Triangles; i++)
            {
                var triangle = _order[i];
                var normal = _normals[triangle];
                if (normal == Vector3.Zero || (facing != Vector3.Zero && Vector3.Dot(normal, facing) < LeastFacing))
                    continue;
                var (a, b, c) = Triangle(triangle);
                var point = OnTriangle(from, a, b, c);
                var away = from - point;
                var squared = away.LengthSquared();
                // Beside an edge, several triangles are as near. The one that is seen most from the front says which side is out.
                var front = MathF.Abs(Vector3.Dot(away, normal));
                var slack = found < 0 ? 0 : 2 * SameMm * MathF.Sqrt(best);
                if (squared < best - slack || (squared <= best + slack && (found < 0 || front > straight)))
                    (best, at, found, straight) = (MathF.Min(squared, best), point, triangle, front);
            }
        }
        return (at, found < 0 ? float.PositiveInfinity : (from - at).Length(), found);
    }

    private void Split(int index, int from, int to, Vector3[] middles, int depth)
    {
        Vector3 low = new(float.PositiveInfinity), high = -low, first = low, last = high;
        for (var i = from; i < to; i++)
        {
            var (a, b, c) = Triangle(_order[i]);
            low = Vector3.Min(low, Vector3.Min(a, Vector3.Min(b, c)));
            high = Vector3.Max(high, Vector3.Max(a, Vector3.Max(b, c)));
            (first, last) = (Vector3.Min(first, middles[_order[i]]), Vector3.Max(last, middles[_order[i]]));
        }
        ref var node = ref _nodes[index];
        (node.Low, node.High) = (low, high);
        if (to - from <= InLeaf)
        {
            (node.First, node.Triangles) = (from, to - from);
            return;
        }

        var size = last - first;
        var axis = size.X >= size.Y && size.X >= size.Z ? 0 : size.Y >= size.Z ? 1 : 2;
        var half = (first[axis] + last[axis]) / 2;
        var middle = from;
        for (var i = from; i < to; i++)
        {
            if (middles[_order[i]][axis] < half)
            {
                (_order[i], _order[middle]) = (_order[middle], _order[i]);
                middle++;
            }
        }
        // Triangles in one place, or a very uneven split, as a scan with a few far ones could make on purpose.
        if (middle == from || middle == to || depth > Deepest / 2)
        {
            middle = (from + to) / 2;
            Array.Sort(_order, from, to - from, Comparer<int>.Create((a, b) =>
                middles[a][axis].CompareTo(middles[b][axis]) is var order and not 0 ? order : a.CompareTo(b)));
        }
        var child = Interlocked.Add(ref _count, 2) - 2;
        (node.First, node.Triangles) = (child, 0);
        if (to - from > ApartAbove)
            Parallel.Invoke(() => Split(child, from, middle, middles, depth + 1), () => Split(child + 1, middle, to, middles, depth + 1));
        else
        {
            Split(child, from, middle, middles, depth + 1);
            Split(child + 1, middle, to, middles, depth + 1);
        }
    }

    private static float ToBox(Vector3 from, in Node node) =>
        (from - Vector3.Min(Vector3.Max(from, node.Low), node.High)).LengthSquared();

    /// <summary>
    /// The nearest point of a triangle, by the region that the point lies in front of (Ericson, "Real-Time Collision Detection", 2005). With
    /// 7 digits, the differences of large products put a place on a long, thin triangle up to 0.04 mm wrong, so they have 15.
    /// </summary>
    private static Vector3 OnTriangle(Vector3 p, Vector3 a, Vector3 b, Vector3 c)
    {
        static double Dot(Vector3 x, Vector3 y) => (double)x.X * y.X + (double)x.Y * y.Y + (double)x.Z * y.Z;
        static Vector3 Along(Vector3 from, Vector3 way, double share) => from + way * (float)share;
        Vector3 ab = b - a, ac = c - a, ap = p - a;
        double d1 = Dot(ab, ap), d2 = Dot(ac, ap);
        if (d1 <= 0 && d2 <= 0)
            return a;
        var bp = p - b;
        double d3 = Dot(ab, bp), d4 = Dot(ac, bp);
        if (d3 >= 0 && d4 <= d3)
            return b;
        var vc = d1 * d4 - d3 * d2;
        if (vc <= 0 && d1 >= 0 && d3 <= 0)
            return Along(a, ab, d1 / (d1 - d3));
        var cp = p - c;
        double d5 = Dot(ab, cp), d6 = Dot(ac, cp);
        if (d6 >= 0 && d5 <= d6)
            return c;
        var vb = d5 * d2 - d1 * d6;
        if (vb <= 0 && d2 >= 0 && d6 <= 0)
            return Along(a, ac, d2 / (d2 - d6));
        var va = d3 * d6 - d5 * d4;
        if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0)
            return Along(b, c - b, (d4 - d3) / (d4 - d3 + d5 - d6));
        var all = va + vb + vc;
        return all > 0 ? Along(Along(a, ab, vb / all), ac, vc / all) : a;
    }
}
