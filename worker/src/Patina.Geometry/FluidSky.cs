using System.Numerics;

namespace Patina.Geometry;

/// <summary>
/// How much of the sky a point sees: the share of 100 even directions in which nothing of the part is in the way. Beside a flat
/// face it is half, at the bottom of a round port as deep as its radius 15%, and in a channel next to nothing. Unlike a mark, it
/// comes from the part alone, so it can say where the outside ends in the mouth of a channel.
/// </summary>
internal sealed class FluidSky
{
    /// <summary>With this many directions free, a point is outside. In the mouth of a round channel, that begins 0.3 radii behind the face.</summary>
    public const int Outside = 35;

    /// <summary>
    /// The same for points that the model marked for the fluid. The sloping side of a port sees up to 42% where it meets the face. Marks
    /// can only add to a fluid's space, and a face with nothing else around it sees 50%, so a mark that goes on in front of the part adds nothing.
    /// </summary>
    public const int OutsideMarked = 47;

    /// <summary>With fewer than this, a point outside can still be between the sloping sides of a port that nobody marked, or in a wide recess.</summary>
    public const int Sloping = 44;

    /// <summary>With at least this many, a point is in front of the part and not even in a shallow recess. Beside a flat face the least we found is 49.</summary>
    public const int InFront = 48;

    /// <summary>With fewer directions than this, a point is well inside the part. In a corner between two walls in front of the part 25 are free.</summary>
    public const int WellInside = 18;

    // With at least so many directions that are free both ways, a point is in a hole.
    private const int BothWays = 3;

    // Of the directions closest to the middle of all free ones.
    private const int InTheMiddle = 4;

    /// <summary>With at least so many, a point beside a fluid's mark isn't in a gap between that and its wall. In a corner between three walls in front of the part 12 are free.</summary>
    public const int NotInGap = 10;

    private const int Half = 50;

    private readonly FluidGrid _grid;
    private readonly DistanceField _solid;
    private readonly Ray[] _rays;

    /// <summary>The points that a line from a point goes through, one after another, as differences to that point. It is the same for every point.</summary>
    /// <param name="Crossed">For each axis, how many points it has gone through when it has gone so many points along that axis.</param>
    private sealed record Ray(Vector3 Way, int[] Ways, Vector3[] Nearest, (bool Up, int[] Crossed)[] Axes);

    public FluidSky(FluidGrid grid, DistanceField solid)
    {
        (_grid, _solid) = (grid, solid);
        _rays = new Ray[2 * Half];
        for (var i = 0; i < Half; i++)
        {
            // Even over half a sphere, each with its opposite. So a flat face always leaves exactly half.
            var up = (i + 0.5f) / Half;
            var (around, flat) = (i * MathF.PI * (3 - MathF.Sqrt(5)), MathF.Sqrt(1 - (up * up)));
            // Turned a little, so that none goes along the grid.
            var way = Vector3.Transform(new(flat * MathF.Cos(around), flat * MathF.Sin(around), up), Quaternion.CreateFromYawPitchRoll(0.3f, 0.5f, 0.7f));
            // Every seventh next to each other, so that the first few already look everywhere.
            var place = i * 7 % Half;
            (_rays[2 * place], _rays[(2 * place) + 1]) = (Trace(way), Trace(-way));
        }
    }

    private Ray Trace(Vector3 way)
    {
        int[] at = [0, 0, 0], most = [_grid.CountX, _grid.CountY, _grid.CountZ];
        float[] ways = [way.X, way.Y, way.Z];
        var (points, nearest) = (new List<int>(), new List<Vector3>());
        var crossed = new[] { new List<int>(), new List<int>(), new List<int>() };
        while (true)
        {
            // The next side of the cube around a point that the line reaches. It starts in the middle of one.
            var (axis, soonest) = (0, float.PositiveInfinity);
            for (var i = 0; i < 3; i++)
            {
                var when = (Math.Abs(at[i]) + 0.5f) / MathF.Abs(ways[i]);
                if (when < soonest)
                    (axis, soonest) = (i, when);
            }
            at[axis] += Math.Sign(ways[axis]);
            crossed[axis].Add(points.Count);
            if (Math.Abs(at[axis]) >= most[axis])
                break;
            points.Add(_grid.Number(at[0], at[1], at[2]));
            var there = new Vector3(at[0], at[1], at[2]);
            nearest.Add(way * Vector3.Dot(there, way)); // Where the line passes closest to it.
        }
        // The box is left before the other two axes get that far.
        foreach (var it in crossed)
            while (it.Count < most.Max() + 1)
                it.Add(points.Count);
        return new Ray(way, [.. points], [.. nearest], [.. crossed.Select((it, i) => (ways[i] > 0, it.ToArray()))]);
    }

    /// <summary>Whether at least so many of the 100 directions are free.</summary>
    public bool Sees(int at, int least) => Count(at, least) >= least;

    /// <summary>
    /// Whether a point outside is in a hole between two recesses. Light comes in from both ends there, so the middle of a hole of 2
    /// voxels, through a wall that is as thin, sees up to 23 directions. That is about as many as in the corner between two
    /// walls in front of the part. But in such a corner the middle of all free directions leads away, and in a hole it meets what is left over the hole.
    /// </summary>
    /// <param name="free">What <see cref="Count"/> says there.</param>
    public bool IsInHole(int at, int free)
    {
        if (free is < WellInside or >= Outside)
            return free < WellInside;
        var isFree = new bool[_rays.Length];
        var (sum, both) = (Vector3.Zero, 0);
        for (var i = 0; i < _rays.Length; i++)
        {
            isFree[i] = IsFree(at, i);
            if (isFree[i])
                sum += _rays[i].Way;
            if ((i & 1) == 1 && isFree[i] && isFree[i - 1])
                both++;
        }
        return both >= BothWays || !Enumerable.Range(0, _rays.Length).OrderByDescending(i => Vector3.Dot(_rays[i].Way, sum)).Take(InTheMiddle).All(i => isFree[i]);
    }

    /// <summary>How many of the 100 directions are free.</summary>
    /// <param name="least">Stops counting once it is certain whether there are at least so many. 0 counts all.</param>
    public int Count(int at, int least = 0)
    {
        var free = 0;
        for (var i = 0; i < _rays.Length && (least == 0 || (free < least && free + _rays.Length - i >= least)); i++)
            if (IsFree(at, i))
                free++;
        return free;
    }

    private bool IsFree(int at, int ray)
    {
        var (what, (x, y, z), (_, ways, nearest, axes)) = (_grid.What, _grid.Split(at), _rays[ray]);
        // The outermost points are always empty.
        var end = Math.Min(axes[0].Crossed[axes[0].Up ? _grid.CountX - 1 - x : x], Math.Min(
            axes[1].Crossed[axes[1].Up ? _grid.CountY - 1 - y : y], axes[2].Crossed[axes[2].Up ? _grid.CountZ - 1 - z : z]));
        for (var j = 0; j < end; j++)
        {
            // A slanted face goes through the cubes around the points behind it, so there the distance decides.
            if ((what[at + ways[j]] & FluidGrid.Solid) != 0 && _solid.Distance(_grid.PlaceMm(new Vector3(x, y, z) + nearest[j])) < 0)
                return false;
        }
        return true;
    }
}
