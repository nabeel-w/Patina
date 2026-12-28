using static System.FormattableString;

namespace Patina.Solver;

/// <summary>
/// The solid voxels of a part, in a box. Each is a cube, and becomes one element. Node (x, y, z) is the corner of voxel
/// (x, y, z) nearest the origin, so there is one more node than voxels in each direction.
/// </summary>
public sealed class VoxelGrid
{
    private readonly bool[] _solid;

    public VoxelGrid(int countX, int countY, int countZ, double sizeMm) : this(countX, countY, countZ, sizeMm, null) { }

    /// <param name="solid">For each voxel along x, then y, then z. It is used as it is, not copied.</param>
    public VoxelGrid(int countX, int countY, int countZ, double sizeMm, bool[]? solid)
    {
        if (countX < 1 || countY < 1 || countZ < 1)
            throw new ArgumentOutOfRangeException(nameof(countX), "A grid needs at least one voxel in each direction.");
        if (!(sizeMm > 0) || !double.IsFinite(sizeMm))
            throw new ArgumentOutOfRangeException(nameof(sizeMm), "The voxel size must be above 0.");
        // Every node has a number, which has to fit in an int.
        if ((countX + 1L) * (countY + 1L) > int.MaxValue / (countZ + 1L))
            throw new SolverException(
                Invariant($"A box of {countX} × {countY} × {countZ} voxels is too large to simulate. Use larger voxels."));
        (CountX, CountY, CountZ, SizeMm) = (countX, countY, countZ, sizeMm);
        _solid = solid ?? new bool[countX * countY * countZ];
        if (_solid.Length != countX * countY * countZ)
            throw new ArgumentException("There must be one value for each voxel.", nameof(solid));
    }

    public int CountX { get; }

    public int CountY { get; }

    public int CountZ { get; }

    public double SizeMm { get; }

    /// <summary>Whether a voxel is solid. Outside the box nothing is.</summary>
    public bool this[int x, int y, int z]
    {
        get => IsInside(x, y, z) && _solid[x + CountX * (y + CountY * z)];
        set
        {
            if (!IsInside(x, y, z))
                throw new ArgumentOutOfRangeException(nameof(x), $"There is no voxel ({x}, {y}, {z}) in this grid.");
            _solid[x + CountX * (y + CountY * z)] = value;
        }
    }

    /// <summary>
    /// Clears specks: pieces that share no face with the largest one, if together they are at most this share of the part.
    /// Rounding leaves them where a surface only just reaches a voxel, and nothing would hold them. If they are more than
    /// that, all of them stay, because the part may really be in pieces. Returns how many voxels it cleared.
    /// </summary>
    public int ClearSpecks(double mostShare, CancellationToken cancel = default)
    {
        var size = ElementMesh.Measure(this, 0);
        if (size.Elements == 0)
            return 0;
        var mesh = new ElementMesh(this, size, cancel);
        var pieces = Holding.Pieces(mesh, cancel);
        var largest = pieces.CountBy(it => it).MaxBy(it => it.Value);
        var specks = mesh.Elements - largest.Value;
        if (specks > mesh.Elements * mostShare)
            return 0;
        for (var element = 0; element < mesh.Elements; element++)
            if (pieces[element] != largest.Key)
            {
                var (x, y, z) = mesh.Voxel(element);
                this[x, y, z] = false;
            }
        return specks;
    }

    internal ReadOnlySpan<bool> Row(int y, int z) => _solid.AsSpan(CountX * (y + CountY * z), CountX);

    private bool IsInside(int x, int y, int z) =>
        (uint)x < (uint)CountX && (uint)y < (uint)CountY && (uint)z < (uint)CountZ;
}
