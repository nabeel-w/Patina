using System.Numerics;
using static System.FormattableString;

namespace Patina.Solver;

/// <summary>A small piece of a part's real surface: its middle, and its area times the direction it faces, outwards.</summary>
public readonly record struct SurfacePatch(Vector3 MiddleMm, Vector3 AreaMm2);

/// <summary>A named place on a part. Its patches are smaller than a voxel.</summary>
/// <param name="StripMm2">
/// The area of the strip along its edges that it leaves out, from <see cref="Strip"/>. A pressure counts it too.
/// </param>
public sealed record SurfaceRegion(string Name, IReadOnlyList<SurfacePatch> Patches, double StripMm2 = 0)
{
    // In voxels, how wide the strip is: 1 by design, and the rest because voxels bevel the edges of a part. Measured on flat faces
    // at 0.25, 0.5 and 1 mm, it was 1.34 to 1.36. In round holes it was 1.0 to 1.6, depending on how they lie on the voxels.
    private const double StripWidth = 1.4;

    /// <summary>
    /// The area that a region leaves out if it stays a voxel away from the edges of its face, as the regions of Patina's building
    /// blocks do. If it did reach them, a pressure comes out too high.
    /// </summary>
    /// <param name="rimMm">The length of its edges.</param>
    /// <param name="voxelMm">The voxels it was marked with. The strip stays the same when the part is solved on others.</param>
    public static double Strip(double rimMm, double voxelMm) => rimMm * StripWidth * voxelMm;
}

/// <summary>Finds the voxels that stand for a region of the real surface.</summary>
internal static class RegionPlaces
{
    /// <summary>The share of a region that may be too thin or too small for the voxels.</summary>
    private const double MostMissing = 0.05;

    /// <summary>
    /// The largest strip that may be guessed, as a share of the area that is marked. Then a pressure is at most 10% off. With more,
    /// as in a hole that is only a few voxels deep, most of it would rest on the guess.
    /// </summary>
    private const double MostGuessed = 0.3;

    // In voxels, from the real surface to a voxel that stands for it. Half a voxel is usual.
    private const double Furthest = 1;

    // In voxels, how far in front of the surface the middle of its voxel may be, as in a small hole. Another wall is further.
    private const double MostInFront = 0.25;

    /// <summary>The whole area of a region, as a share of the area of its patches. See <see cref="SurfaceRegion.StripMm2"/>.</summary>
    /// <param name="what">What needs the area, such as a pressure.</param>
    public static double WithStrip(this SurfaceRegion region, string what)
    {
        var strip = region.StripMm2 / region.Patches.Sum(it => it.AreaMm2.Length());
        return strip <= MostGuessed
            ? 1 + strip
            : throw new SolverException(
                $"The region {region.Name} is only a few voxels wide or deep, so its area isn't known well enough for the {what}. Use smaller voxels.");
    }

    /// <summary>The corners of a voxel, and how much of something at one place in it each gets. The shares add up to 1.</summary>
    public static IEnumerable<(Node Node, double Share)> Corners(Node voxel, Vector3d inside)
    {
        for (var corner = 0; corner < 8; corner++)
        {
            var (x, y, z) = (corner & 1, corner >> 1 & 1, corner >> 2);
            var share = (x == 0 ? 1 - inside.X : inside.X) * (y == 0 ? 1 - inside.Y : inside.Y) * (z == 0 ? 1 - inside.Z : inside.Z);
            if (share != 0)
                yield return (new Node(voxel.X + x, voxel.Y + y, voxel.Z + z), share);
        }
    }

    public static SurfaceRegion Find(IReadOnlyList<SurfaceRegion> regions, string name) =>
        regions.FirstOrDefault(it => it.Name == name)
        ?? throw new SolverException($"The model doesn't mark the region {name}.");

    /// <summary>The solid voxel that each patch belongs to, and where in it the patch is, from 0 to 1 in each direction.</summary>
    public static List<(SurfacePatch Patch, Node Voxel, Vector3d Inside, double Area)> Place(
        VoxelGrid part, Vector3 originMm, SurfaceRegion region, string what)
    {
        var placed = new List<(SurfacePatch, Node, Vector3d, double)>();
        var (all, missing) = (0.0, 0.0);
        foreach (var patch in region.Patches)
        {
            var area = new Vector3d(patch.AreaMm2).Size;
            if (area == 0)
                continue;
            all += area;
            var at = new Vector3d(patch.MiddleMm - originMm) * (1 / part.SizeMm);
            if (Nearest(part, at, new Vector3d(patch.AreaMm2) * (1 / area)) is { } found)
                placed.Add((patch, found.Voxel, found.Inside, area));
            else
                missing += area;
        }
        if (all == 0)
            throw new SolverException($"The region {region.Name} of the {what} has no surface.");
        if (missing > all * MostMissing)
            throw new SolverException(Invariant(
                $"{missing / all * 100:0}% of the region {region.Name}, for the {what}, is too thin or too small for {part.SizeMm:0.####} mm voxels. Use smaller voxels."));
        return placed;
    }

    private static (Node Voxel, Vector3d Inside)? Nearest(VoxelGrid part, Vector3d at, Vector3d outwards)
    {
        // Half a voxel into the part is nearly always in the right one.
        var start = at - (outwards * 0.5);
        var (x, y, z) = ((int)Math.Floor(start.X), (int)Math.Floor(start.Y), (int)Math.Floor(start.Z));
        if (IsSolid(part, x, y, z))
            return (new Node(x, y, z), Inside(at, x, y, z));
        (Node, Vector3d)? best = null;
        var least = Furthest;
        for (var k = z - 2; k <= z + 2; k++)
            for (var j = y - 2; j <= y + 2; j++)
                for (var i = x - 2; i <= x + 2; i++)
                {
                    if (!IsSolid(part, i, j, k))
                        continue;
                    var inside = Inside(at, i, j, k);
                    var distance = (at - (inside + new Vector3d(i, j, k))).Size;
                    var toMiddle = new Vector3d(i + 0.5, j + 0.5, k + 0.5) - at;
                    var inFront = (toMiddle.X * outwards.X) + (toMiddle.Y * outwards.Y) + (toMiddle.Z * outwards.Z);
                    if (distance < least && inFront <= MostInFront)
                        (least, best) = (distance, (new Node(i, j, k), inside));
                }
        return best;
    }

    // A voxel that is less than half full is only the edge of the one behind it.
    private static bool IsSolid(VoxelGrid part, int x, int y, int z) => part.Fill(x, y, z) > VoxelGrid.Full / 2;

    private static Vector3d Inside(Vector3d at, int x, int y, int z) =>
        new(Math.Clamp(at.X - x, 0, 1), Math.Clamp(at.Y - y, 0, 1), Math.Clamp(at.Z - z, 0, 1));

    /// <summary>The corners of the voxel's outer faces that face about the same way as the surface.</summary>
    public static IEnumerable<Node> FaceNodes(VoxelGrid part, Node voxel, Vector3 facing)
    {
        var length = facing.Length();
        var faces = new List<(int Axis, int Side, float Agrees)>();
        for (var axis = 0; axis < 3; axis++)
        {
            var side = facing[axis] >= 0 ? 1 : 0;
            var step = side == 1 ? 1 : -1;
            if (!IsSolid(part, voxel.X + (axis == 0 ? step : 0), voxel.Y + (axis == 1 ? step : 0), voxel.Z + (axis == 2 ? step : 0)))
                faces.Add((axis, side, Math.Abs(facing[axis]) / length));
        }
        // Any surface faces one of the three directions by at least 0.57. If that face is covered, take the best that isn't.
        var chosen = faces.Where(it => it.Agrees >= 0.5f).ToList();
        if (chosen.Count == 0 && faces.Count > 0)
            chosen.Add(faces.MaxBy(it => it.Agrees));
        return
            from face in chosen
            from corner in Enumerable.Range(0, 8)
            where (corner >> face.Axis & 1) == face.Side
            select new Node(voxel.X + (corner & 1), voxel.Y + (corner >> 1 & 1), voxel.Z + (corner >> 2));
    }
}

/// <summary>System.Numerics has only single precision, which would lose part of a total.</summary>
internal readonly record struct Vector3d(double X, double Y, double Z)
{
    public Vector3d(Vector3 it) : this(it.X, it.Y, it.Z) { }

    public double Size => Math.Sqrt((X * X) + (Y * Y) + (Z * Z));

    public static Vector3d operator +(Vector3d a, Vector3d b) => new(a.X + b.X, a.Y + b.Y, a.Z + b.Z);

    public static Vector3d operator -(Vector3d a, Vector3d b) => new(a.X - b.X, a.Y - b.Y, a.Z - b.Z);

    public static Vector3d operator *(Vector3d a, double by) => new(a.X * by, a.Y * by, a.Z * by);

    public static Vector3d operator *(double by, Vector3d a) => a * by;
}
