using System.Numerics;

namespace Patina.Solver.Tests;

/// <summary>Small parts, and ways to hold and load them.</summary>
internal static class Parts
{
    public static readonly ElasticMaterial Steel = new(200_000, 0.3);

    public static VoxelGrid Box(int x, int y, int z, double sizeMm = 1) => Part(x, y, z, sizeMm, (_, _, _) => true);

    public static VoxelGrid Part(int x, int y, int z, double sizeMm, Func<int, int, int, bool> isSolid)
    {
        var part = new VoxelGrid(x, y, z, sizeMm);
        foreach (var (i, j, k) in Places(x, y, z))
            part[i, j, k] = isSolid(i, j, k);
        return part;
    }

    /// <summary>A shape with voxels filled as far as it reaches into them. It is given by its distance in mm, negative inside.</summary>
    public static VoxelGrid Shape(int x, int y, int z, double sizeMm, Func<double, double, double> distance) => new(x, y, z, sizeMm,
        [.. Places(x, y, z).Select(it => (byte)Math.Round(
            Math.Clamp(0.5 - (distance((it.X + 0.5) * sizeMm, (it.Y + 0.5) * sizeMm) / sizeMm), 0, 1) * VoxelGrid.Full))]);

    /// <summary>Every place in a box, from (0, 0, 0) up to but not including the numbers given.</summary>
    public static IEnumerable<(int X, int Y, int Z)> Places(int x, int y, int z) =>
        from k in Enumerable.Range(0, z)
        from j in Enumerable.Range(0, y)
        from i in Enumerable.Range(0, x)
        select (i, j, k);

    public static IEnumerable<Node> Nodes(VoxelGrid part) =>
        Places(part.CountX + 1, part.CountY + 1, part.CountZ + 1).Select(it => new Node(it.X, it.Y, it.Z));

    public static NodeSupport Fixed(Node node) => new(node, 0, 0, 0);

    /// <summary>Shares a force over the end of a box at the highest x, as an even pressure would: less at edges and corners.</summary>
    public static IEnumerable<NodeForce> OnEnd(VoxelGrid part, double x, double y, double z) =>
        from node in Nodes(part)
        where node.X == part.CountX
        let share = Share(node.Y, part.CountY) * Share(node.Z, part.CountZ)
        select new NodeForce(node, x * share, y * share, z * share);

    public static SurfaceRegion Flat(string name, Vector3 corner, Vector3 first, Vector3 second)
    {
        var (a, b) = ((int)MathF.Ceiling(first.Length() * 10), (int)MathF.Ceiling(second.Length() * 10));
        var area = Vector3.Cross(first, second) / (a * b);
        return new SurfaceRegion(name,
        [
            .. from i in Enumerable.Range(0, a)
               from j in Enumerable.Range(0, b)
               select new SurfacePatch(corner + (first * ((i + 0.5f) / a)) + (second * ((j + 0.5f) / b)), area),
        ]);
    }

    private static double Share(int at, int count) => (at == 0 || at == count ? 0.5 : 1) / count;
}

/// <summary>Reports at once and on the same thread, unlike Progress.</summary>
internal sealed class Report(Action<SolverProgress> then) : IProgress<SolverProgress>
{
    void IProgress<SolverProgress>.Report(SolverProgress value) => then(value);
}
