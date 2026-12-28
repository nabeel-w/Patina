using System.Numerics;
using Patina.Solver;

namespace Patina.CrossCheck;

/// <summary>Compares two answers at the nodes of the mesh, on the surface.</summary>
internal static class Comparison
{
    // Beside what is held, the stress rises steeply, and depends on just which nodes each program holds.
    private const double AwayFromHeldMm = 3;

    /// <param name="held">Nodes that can't move.</param>
    /// <param name="loaded">Nodes with a force. Their stress depends on how each program places that, and so does that of held ones.</param>
    public static void Print(TetMesh mesh, CalculiXAnswer theirs, StressReader ours, SharpPlaces sharp, List<int> held, IEnumerable<int> loaded, double voxelMm)
    {
        // Each corner on the surface stands for a third of the faces around it.
        var areas = new Dictionary<int, Vector3d>();
        var sizes = new Dictionary<int, double>();
        foreach (var face in mesh.Outside)
            foreach (var node in face[..3])
            {
                areas[node] = areas.GetValueOrDefault(node) + (mesh.Area(face) * (1 / 3.0));
                sizes[node] = sizes.GetValueOrDefault(node) + (mesh.Area(face).Size / 3);
            }
        var nodes = areas.Keys.ToArray();
        SurfacePatch[] patches = [.. nodes.Select(it => new SurfacePatch(Single(mesh.Nodes[it]), Single(areas[it])))];
        var read = ours.Read(patches);

        // Movement.
        var (sum, count, largest) = (0.0, 0, theirs.MovedMm.Max(it => it.Size));
        foreach (var node in nodes)
        {
            if (ours.MovementAt(Single(mesh.Nodes[node])) is not { } mm)
                continue;
            sum += Math.Pow(mm - theirs.MovedMm[node].Size, 2);
            count++;
        }
        var movement = ours.Movement();
        Console.WriteLine($"    Largest movement: CalculiX {largest:0.00000} mm, Patina {Percent(movement.Mm / largest - 1)}. Everywhere: {Percent(Math.Sqrt(sum / count) / largest)} of it");

        // Stress, only where it can be trusted.
        var all = sizes.Values.Sum();
        HashSet<int> touched = [.. held, .. loaded];
        double[] raw = [.. nodes.Select(it => theirs.VonMisesMPa[it])];
        var fitted = Fit(mesh, theirs.Inside, patches, StressReader.Reach * voxelMm, voxelMm);
        var trusted = Enumerable.Range(0, nodes.Length)
            .Where(i => !double.IsNaN(read[i]) && !sharp.IsSharp(patches[i].MiddleMm) && !touched.Contains(nodes[i])).ToArray();
        var cells = TetMesh.Cells(held, it => mesh.Nodes[it], AwayFromHeldMm);
        int[] away = [.. trusted.Where(i => !TetMesh.Near(cells, mesh.Nodes[nodes[i]], AwayFromHeldMm)
            .Any(it => (mesh.Nodes[it] - mesh.Nodes[nodes[i]]).Size < AwayFromHeldMm))];
        foreach (var (where, some) in new[] { ("Away from sharp places", trusted), ($"Also {AwayFromHeldMm} mm from what is held", away) })
        {
            Console.WriteLine($"    {where}:");
            Compare("CalculiX as it is", raw, some);
            Compare("CalculiX read as Patina reads its own", fitted, [.. some.Where(i => !double.IsNaN(fitted[i]))]);
        }

        void Compare(string what, double[] their, int[] used)
        {
            what += $", on {used.Sum(i => sizes[nodes[i]]) / all * 100:0}% of the surface";
            if (used.Length == 0)
            {
                Console.WriteLine($"      {what}: nothing to compare. If CalculiX is read as Patina reads its own, use shorter edges.");
                return;
            }
            var (a, b) = (used.MaxBy(i => their[i]), used.MaxBy(i => read[i]));
            var highest = their[a];
            var apart = used.Select(i => (Apart: Math.Abs(read[i] - their[i]) / highest, Area: sizes[nodes[i]])).OrderBy(it => it.Apart).ToArray();
            Console.WriteLine($"      {what}: highest {highest:0.000} MPa at {patches[a].MiddleMm}, where Patina has {read[a]:0.000}.");
            Console.WriteLine($"        Patina's highest {read[b]:0.000} MPa at {patches[b].MiddleMm}, where CalculiX has {their[b]:0.000}. Highest differs by {Percent(read[b] / highest - 1)}.");
            Console.WriteLine($"        Differences as a share of the highest: half within {Percent(Share(0.5))}, 95% within {Percent(Share(0.95))}, 99% within {Percent(Share(0.99))}.");

            double Share(double part)
            {
                var (left, total) = (0.0, apart.Sum(it => it.Area) * part);
                foreach (var (difference, area) in apart)
                    if ((left += area) >= total)
                        return difference;
                return apart[^1].Apart;
            }
        }
    }

    // With fewer, a straight line through them means little. The mesh is too coarse there for the distance.
    private const int LeastTetrahedra = 12;

    /// <summary>
    /// The stress at places on the surface, from a straight-line fit through the middles of the tetrahedra nearby. Patina reads
    /// its voxels like this, over the same distance.
    /// </summary>
    private static double[] Fit(TetMesh mesh, double[][] inside, SurfacePatch[] patches, double reachMm, double voxelMm)
    {
        var middles = mesh.Elements.ConvertAll(it => (mesh.Nodes[it[0]] + mesh.Nodes[it[1]] + mesh.Nodes[it[2]] + mesh.Nodes[it[3]]) * 0.25);
        var cells = TetMesh.Cells(Enumerable.Range(0, middles.Count), it => middles[it], reachMm);
        var found = new double[patches.Length];
        Parallel.For(0, patches.Length, i =>
        {
            const int unknowns = 4, values = 6;
            var at = new Vector3d(patches[i].MiddleMm);
            var outwards = new Vector3d(Vector3.Normalize(patches[i].AreaMm2));
            var sums = new double[unknowns, unknowns + values];
            var count = 0;
            foreach (var tet in TetMesh.Near(cells, at, reachMm))
            {
                var away = middles[tet] - at;
                if (away.Size > reachMm || TetMesh.Dot(away, outwards) > voxelMm / 2)
                    continue;
                count++;
                double[] row = [1, away.X, away.Y, away.Z];
                var volume = mesh.Volume(mesh.Elements[tet]);
                for (var a = 0; a < unknowns; a++)
                {
                    for (var b = 0; b < unknowns; b++)
                        sums[a, b] += volume * row[a] * row[b];
                    for (var b = 0; b < values; b++)
                        sums[a, unknowns + b] += volume * row[a] * inside[tet][b];
                }
            }
            if (count < LeastTetrahedra)
            {
                found[i] = double.NaN;
                return;
            }
            for (var a = 1; a < unknowns; a++)
                sums[a, a] += 1e-6 * reachMm * reachMm * sums[0, 0];
            for (var pivot = unknowns - 1; pivot > 0; pivot--)
                for (var a = 0; a < pivot; a++)
                {
                    var factor = sums[a, pivot] / sums[pivot, pivot];
                    for (var b = 0; b < unknowns + values; b++)
                        sums[a, b] -= factor * sums[pivot, b];
                }
            double Value(int b) => sums[0, unknowns + b] / sums[0, 0];
            found[i] = new Stress(Value(0), Value(1), Value(2), Value(3), Value(4), Value(5)).VonMises;
        });
        return found;
    }

    private static Vector3 Single(Vector3d it) => new((float)it.X, (float)it.Y, (float)it.Z);

    private static string Percent(double share) => $"{share * 100:0.0}%";
}
