using System.Numerics;
using Patina.Solver;

namespace Patina.CrossCheck;

/// <summary>Tetrahedra with a node at each corner and in the middle of each edge, and the faces on the outside.</summary>
internal sealed class TetMesh
{
    // The edges in the order that CalculiX expects their middle nodes, and the corners of each face.
    private static readonly (int, int)[] Edges = [(0, 1), (1, 2), (0, 2), (0, 3), (1, 3), (2, 3)];
    private static readonly int[][] Sides = [[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2]];

    public List<Vector3d> Nodes { get; } = [];
    public List<int[]> Elements { get; } = [];

    /// <summary>Three corners, seen from outside in turn against the clock, then the middles of the edges between them.</summary>
    public List<int[]> Outside { get; } = [];

    public double VolumeMm3 { get; }

    /// <param name="path">What mesh.py wrote.</param>
    public TetMesh(string path)
    {
        using var file = new BinaryReader(File.OpenRead(path));
        var (nodes, count) = (file.ReadInt32(), file.ReadInt32());
        var all = new Vector3d[nodes];
        for (var i = 0; i < nodes; i++)
            all[i] = new(file.ReadDouble(), file.ReadDouble(), file.ReadDouble());
        var tets = new List<int[]>(count);
        for (var i = 0; i < count; i++)
        {
            int[] it = [file.ReadInt32(), file.ReadInt32(), file.ReadInt32(), file.ReadInt32()];
            var six = Dot(Cross(all[it[1]] - all[it[0]], all[it[2]] - all[it[0]]), all[it[3]] - all[it[0]]);
            if (six < 0)
                (it[1], it[2]) = (it[2], it[1]);
            if (six != 0)
                tets.Add(it);
        }

        // Only what hangs together through whole faces, so that nothing is loose.
        var faces = new Dictionary<(int, int, int), (int Tet, int Side, int Other)>();
        for (var i = 0; i < tets.Count; i++)
            for (var side = 0; side < 4; side++)
            {
                var key = Key(tets[i], side);
                faces[key] = faces.TryGetValue(key, out var first) ? first with { Other = i } : (i, side, -1);
            }
        var group = Enumerable.Range(0, tets.Count).ToArray();
        int Root(int i)
        {
            while (group[i] != i)
                i = group[i] = group[group[i]];
            return i;
        }
        foreach (var (tet, _, other) in faces.Values)
            if (other >= 0)
                group[Root(tet)] = Root(other);
        var most = Enumerable.Range(0, tets.Count).GroupBy(Root).MaxBy(it => it.Count())!.Key;

        var numbers = new Dictionary<int, int>();
        var middles = new Dictionary<(int, int), int>();
        int Corner(int old)
        {
            if (!numbers.TryGetValue(old, out var number))
            {
                numbers[old] = number = Nodes.Count;
                Nodes.Add(all[old]);
            }
            return number;
        }
        int Middle(int a, int b)
        {
            var key = (Math.Min(a, b), Math.Max(a, b));
            if (!middles.TryGetValue(key, out var number))
            {
                middles[key] = number = Nodes.Count;
                Nodes.Add((all[a] + all[b]) * 0.5);
            }
            return number;
        }
        for (var i = 0; i < tets.Count; i++)
        {
            if (Root(i) != most)
                continue;
            var it = tets[i];
            Elements.Add([.. it.Select(Corner), .. Edges.Select(edge => Middle(it[edge.Item1], it[edge.Item2]))]);
            VolumeMm3 += Volume(Elements[^1]);
        }
        foreach (var (tet, side, other) in faces.Values)
        {
            if (other >= 0 || Root(tet) != most)
                continue;
            int[] it = [.. Sides[side].Select(corner => tets[tet][corner])];
            Outside.Add([.. it.Select(Corner), Middle(it[0], it[1]), Middle(it[1], it[2]), Middle(it[2], it[0])]);
        }
    }

    public double Volume(int[] element) => Dot(
        Cross(Nodes[element[1]] - Nodes[element[0]], Nodes[element[2]] - Nodes[element[0]]), Nodes[element[3]] - Nodes[element[0]]) / 6;

    public Vector3d Area(int[] face) => Cross(Nodes[face[1]] - Nodes[face[0]], Nodes[face[2]] - Nodes[face[0]]) * 0.5;

    public Vector3d Middle(int[] face) => (Nodes[face[0]] + Nodes[face[1]] + Nodes[face[2]]) * (1 / 3.0);

    /// <summary>The outside nodes that lie on a region of the real surface.</summary>
    public List<int> On(IReadOnlyList<SurfacePatch> region, double withinMm)
    {
        var cells = Cells(region, it => new(it.MiddleMm), withinMm);
        return [.. Outside.SelectMany(it => it).Distinct().Where(node =>
            Near(cells, Nodes[node], withinMm).Any(it => (new Vector3d(it.MiddleMm) - Nodes[node]).Size < withinMm)).Order()];
    }

    /// <summary>
    /// A force on a region, shared by area as Patina does. Each patch of the region pushes where it is, on the face that is
    /// nearest, so the mesh doesn't have to follow the edge of the region.
    /// </summary>
    public SortedDictionary<int, Vector3d> Load(IReadOnlyList<SurfacePatch> region, Vector3d forceN, double edgeMm)
    {
        var cells = Cells(Outside, Middle, edgeMm);
        var forces = new SortedDictionary<int, Vector3d>();
        var area = region.Sum(it => (double)it.AreaMm2.Length());
        foreach (var patch in region)
        {
            var at = new Vector3d(patch.MiddleMm);
            var (away, face, a, b, c) = Near(cells, at, edgeMm).Select(it =>
            {
                var (u, v, w) = Within(it, at);
                return (((Nodes[it[0]] * u) + (Nodes[it[1]] * v) + (Nodes[it[2]] * w) - at).Size, it, u, v, w);
            }).MinBy(it => it.Item1);
            if (face is null || away > edgeMm / 2)
                throw new InvalidOperationException($"The mesh has no face near {patch.MiddleMm}.");
            double[] shares = [a * ((2 * a) - 1), b * ((2 * b) - 1), c * ((2 * c) - 1), 4 * a * b, 4 * b * c, 4 * c * a];
            for (var i = 0; i < 6; i++)
                forces[face[i]] = forces.GetValueOrDefault(face[i]) + (forceN * (shares[i] * patch.AreaMm2.Length() / area));
        }
        return forces;
    }

    /// <summary>The shares of the three corners at the place on a face that is about nearest.</summary>
    private (double, double, double) Within(int[] face, Vector3d at)
    {
        var normal = Area(face);
        double Share(int from, int to) => Math.Max(0, Dot(Cross(Nodes[face[to]] - Nodes[face[from]], at - Nodes[face[from]]), normal));
        var (a, b, c) = (Share(1, 2), Share(2, 0), Share(0, 1));
        var sum = a + b + c;
        return (a / sum, b / sum, c / sum);
    }

    public static Dictionary<(int, int, int), List<T>> Cells<T>(IEnumerable<T> all, Func<T, Vector3d> at, double size)
    {
        var cells = new Dictionary<(int, int, int), List<T>>();
        foreach (var it in all)
            (System.Runtime.InteropServices.CollectionsMarshal.GetValueRefOrAddDefault(cells, Cell(at(it), size), out _) ??= []).Add(it);
        return cells;
    }

    public static IEnumerable<T> Near<T>(Dictionary<(int, int, int), List<T>> cells, Vector3d at, double size)
    {
        var (x, y, z) = Cell(at, size);
        for (var dz = -1; dz <= 1; dz++)
            for (var dy = -1; dy <= 1; dy++)
                for (var dx = -1; dx <= 1; dx++)
                    foreach (var it in cells.GetValueOrDefault((x + dx, y + dy, z + dz)) ?? [])
                        yield return it;
    }

    private static (int, int, int) Cell(Vector3d at, double size) => ((int)Math.Floor(at.X / size), (int)Math.Floor(at.Y / size), (int)Math.Floor(at.Z / size));

    private static (int, int, int) Key(int[] tet, int side)
    {
        int[] it = [.. Sides[side].Select(corner => tet[corner])];
        Array.Sort(it);
        return (it[0], it[1], it[2]);
    }

    private static Vector3d Cross(Vector3d a, Vector3d b) => new((a.Y * b.Z) - (a.Z * b.Y), (a.Z * b.X) - (a.X * b.Z), (a.X * b.Y) - (a.Y * b.X));

    public static double Dot(Vector3d a, Vector3d b) => (a.X * b.X) + (a.Y * b.Y) + (a.Z * b.Z);
}
