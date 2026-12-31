using System.Numerics;

namespace Patina.Solver;

/// <summary>The highest stress on a surface.</summary>
/// <param name="UnreadShare">The share of the surface where there were too few voxels to read a stress.</param>
public readonly record struct StressPeak(double VonMisesMPa, Vector3 AtMm, double UnreadShare);

/// <summary>The largest movement, and where.</summary>
public readonly record struct LargestMovement(double Mm, Vector3 AtMm);

/// <summary>What happens at one corner of the voxels.</summary>
public readonly record struct CornerValue(Vector3 AtMm, float VonMisesMPa, Vector3 MovedMm);

/// <summary>
/// Reads the numbers that requirements use from a solution.
/// <para>
/// The stress inside one voxel at a stepped surface is not the stress in the part: the highest one keeps growing as voxels get
/// smaller. So it is read at points of the real surface, from a straight-line fit through the middles of the voxels nearby.
/// Fits like this are usual, as in Zienkiewicz and Zhu, "The superconvergent patch recovery", 1992.
/// </para>
/// </summary>
public sealed class StressReader
{
    /// <summary>How far a fit reaches, in voxels. The same for every part, and measured in docs/simulation.md.</summary>
    public const double Reach = 2.5;

    // A voxel this far in front of the surface, in voxels, is on the other side of a gap. In a small hole some are a bit in front.
    private const double MostInFront = 1;

    // The slope of a fit is weak if there are voxels only on one line or in one layer. This keeps it from growing without end.
    private const double Damping = 1e-3;

    private const int Values = 6;
    private const byte Half = VoxelGrid.Full / 2 + 1;

    private readonly VoxelGrid _part;
    private readonly Vector3 _originMm;
    private readonly StressSolution _solution;
    private readonly float[] _stress; // At the middle of each element.

    /// <param name="originMm">Where node (0, 0, 0) is.</param>
    public StressReader(VoxelGrid part, Vector3 originMm, StressSolution solution)
    {
        (_part, _originMm, _solution) = (part, originMm, solution);
        _stress = new float[solution.Elements * Values];
        Parallel.For(0, solution.Elements, element =>
        {
            var it = solution.StressMPa(element);
            var at = _stress.AsSpan(element * Values, Values);
            (at[0], at[1], at[2], at[3], at[4], at[5]) = ((float)it.XX, (float)it.YY, (float)it.ZZ, (float)it.XY, (float)it.YZ, (float)it.ZX);
        });
    }

    /// <summary>The highest stress on these patches, or null if it can't be read on any of them.</summary>
    public StressPeak? Peak(IReadOnlyList<SurfacePatch> surface, CancellationToken cancel = default) => Peak(surface, Read(surface, cancel));

    /// <summary>The von Mises stress on each patch, in MPa. It isn't a number where it can't be read.</summary>
    public double[] Read(IReadOnlyList<SurfacePatch> surface, CancellationToken cancel = default)
    {
        var found = new double[surface.Count];
        Parallel.For(0, surface.Count, new ParallelOptions { CancellationToken = cancel }, i =>
            found[i] = surface[i].AreaMm2 == Vector3.Zero ? double.NaN : StressAt(surface[i])?.VonMises ?? double.NaN);
        return found;
    }

    /// <param name="found">What <see cref="Read"/> gave for the same patches.</param>
    public static StressPeak? Peak(IReadOnlyList<SurfacePatch> surface, double[] found)
    {
        var (best, all, unread) = (-1, 0.0, 0.0);
        for (var i = 0; i < found.Length; i++)
        {
            var area = surface[i].AreaMm2.Length();
            all += area;
            if (double.IsNaN(found[i]))
                unread += area;
            else if (best < 0 || found[i] > found[best])
                best = i;
        }
        return best < 0 ? null : new StressPeak(found[best], surface[best].MiddleMm, unread / all);
    }

    /// <summary>The stress at a place on the surface, or null if there are too few voxels near it.</summary>
    public Stress? StressAt(SurfacePatch patch)
    {
        const int unknowns = 4; // The value, and how it changes along x, y and z.
        var at = (patch.MiddleMm - _originMm) / (float)_part.SizeMm;
        var outwards = Vector3.Normalize(patch.AreaMm2);
        Span<double> equations = stackalloc double[unknowns * (unknowns + Values)];
        equations.Clear();
        var count = 0;
        var (low, high) = (at - new Vector3((float)Reach + 0.5f), at + new Vector3((float)Reach + 0.5f));
        for (var z = (int)MathF.Ceiling(low.Z); z <= high.Z; z++)
            for (var y = (int)MathF.Ceiling(low.Y); y <= high.Y; y++)
                foreach (var (x, element) in _solution.InRow((int)MathF.Ceiling(low.X), (int)MathF.Floor(high.X), y, z))
                {
                    var away = new Vector3(x + 0.5f, y + 0.5f, z + 0.5f) - at;
                    var fill = _part.Fill(x, y, z);
                    if (fill < Half || away.Length() > Reach || Vector3.Dot(away, outwards) > MostInFront)
                        continue;
                    count++;
                    Span<double> row = [1, away.X, away.Y, away.Z];
                    var share = fill / (double)VoxelGrid.Full;
                    for (var i = 0; i < unknowns; i++)
                    {
                        for (var j = 0; j < unknowns; j++)
                            equations[i * (unknowns + Values) + j] += share * row[i] * row[j];
                        for (var j = 0; j < Values; j++)
                            equations[i * (unknowns + Values) + unknowns + j] += share * row[i] * _stress[element * Values + j];
                    }
                }
        if (count < unknowns)
            return null;
        for (var i = 1; i < unknowns; i++)
            equations[i * (unknowns + Values) + i] += Damping * equations[0];
        // Works upwards, so that the first equation is left with the value alone.
        for (var pivot = unknowns - 1; pivot > 0; pivot--)
            for (var i = 0; i < pivot; i++)
            {
                var factor = equations[i * (unknowns + Values) + pivot] / equations[pivot * (unknowns + Values) + pivot];
                for (var j = 0; j < unknowns + Values; j++)
                    equations[i * (unknowns + Values) + j] -= factor * equations[pivot * (unknowns + Values) + j];
            }
        var value = equations.Slice(unknowns, Values);
        var by = equations[0];
        return new Stress(value[0] / by, value[1] / by, value[2] / by, value[3] / by, value[4] / by, value[5] / by);
    }

    /// <summary>What it reads.</summary>
    public StressSolution Solution => _solution;

    /// <summary>How many places <see cref="AtCorners"/> gives.</summary>
    public int Corners => _solution.Mesh.Nodes;

    /// <summary>
    /// The stress and the movement at every corner of a solid voxel, for saving and showing. The stress is the average of the
    /// voxels around it, by how full they are, so at the surface it is rougher than what <see cref="Read"/> gives. No requirement
    /// uses it.
    /// </summary>
    public IEnumerable<CornerValue> AtCorners()
    {
        var mesh = _solution.Mesh;
        var sums = new float[mesh.Nodes * Values];
        for (var element = 0; element < mesh.Elements; element++)
        {
            var fill = (float)mesh.Fill[element];
            for (var corner = 0; corner < 8; corner++)
            {
                var node = mesh.FirstNodes[element * ElementMesh.Edges + corner / 2] + corner % 2;
                for (var i = 0; i < Values; i++)
                    sums[node * Values + i] += fill * _stress[element * Values + i];
            }
        }
        for (var node = 0; node < mesh.Nodes; node++)
        {
            var (at, moved) = (mesh.Place(node), _solution.MovementMm(node));
            var by = 1.0 / mesh.Around[node];
            var it = sums.AsSpan(node * Values, Values);
            var stress = new Stress(it[0] * by, it[1] * by, it[2] * by, it[3] * by, it[4] * by, it[5] * by);
            yield return new CornerValue(
                _originMm + new Vector3(at.X, at.Y, at.Z) * (float)_part.SizeMm, (float)stress.VonMises,
                new Vector3((float)moved.X, (float)moved.Y, (float)moved.Z));
        }
    }

    /// <summary>How far the part moves, anywhere in it. Voxels that are less than half full are left out, because they flap.</summary>
    public LargestMovement Movement()
    {
        var best = new LargestMovement(-1, default);
        for (var element = 0; element < _solution.Elements; element++)
        {
            var (x, y, z) = _solution.Voxel(element);
            if (_part.Fill(x, y, z) < Half)
                continue;
            for (var corner = 0; corner < 8; corner++)
            {
                var node = new Node(x + (corner & 1), y + (corner >> 1 & 1), z + (corner >> 2));
                var size = Size(_solution.MovementMm(node)!.Value);
                if (size > best.Mm)
                    best = new LargestMovement(size, _originMm + new Vector3(node.X, node.Y, node.Z) * (float)_part.SizeMm);
            }
        }
        return best;
    }

    /// <summary>How far the surface of a region moves. Throws <see cref="SolverException"/> if the voxels are too large for it.</summary>
    public LargestMovement Movement(SurfaceRegion region)
    {
        var best = new LargestMovement(-1, default);
        foreach (var (patch, voxel, inside, _) in RegionPlaces.Place(_part, _originMm, region, "movement"))
        {
            var (x, y, z) = (0.0, 0.0, 0.0);
            foreach (var (node, share) in RegionPlaces.Corners(voxel, inside))
            {
                var moved = _solution.MovementMm(node)!.Value;
                (x, y, z) = (x + share * moved.X, y + share * moved.Y, z + share * moved.Z);
            }
            var size = Size(new Triple(x, y, z));
            if (size > best.Mm)
                best = new LargestMovement(size, patch.MiddleMm);
        }
        return best;
    }

    /// <summary>How far one place moves, or null if no voxel that is at least half full is next to it.</summary>
    public double? MovementAt(Vector3 placeMm)
    {
        var at = (placeMm - _originMm) / (float)_part.SizeMm;
        var (best, nearest) = (default(Node?), double.MaxValue);
        for (var z = (int)MathF.Floor(at.Z) - 1; z <= at.Z + 1; z++)
            for (var y = (int)MathF.Floor(at.Y) - 1; y <= at.Y + 1; y++)
                for (var x = (int)MathF.Floor(at.X) - 1; x <= at.X + 1; x++)
                    if (_part.Fill(x, y, z) >= Half && Vector3.Distance(at, new Vector3(x + 0.5f, y + 0.5f, z + 0.5f)) is var away && away < nearest)
                        (best, nearest) = (new Node(x, y, z), away);
        if (best is not { } voxel)
            return null;
        // It may be a little outside of the voxel, on the real surface. The same line goes on.
        var sum = default(Triple);
        foreach (var (node, share) in RegionPlaces.Corners(voxel, new Vector3d(at - new Vector3(voxel.X, voxel.Y, voxel.Z))))
        {
            var moved = _solution.MovementMm(node)!.Value;
            sum = new Triple(sum.X + share * moved.X, sum.Y + share * moved.Y, sum.Z + share * moved.Z);
        }
        return Size(sum);
    }

    private static double Size(Triple it) => Math.Sqrt(it.X * it.X + it.Y * it.Y + it.Z * it.Z);
}
