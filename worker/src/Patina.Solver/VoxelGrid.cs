using static System.FormattableString;

namespace Patina.Solver;

/// <summary>
/// The voxels of a part, in a box. Each is a cube, and becomes one element unless it is empty. One that the surface cuts
/// through is as stiff, and conducts as well, as the share of it that is solid. Without that, the steps of a sloping surface
/// disturb the stress there by a quarter. Node (x, y, z) is the corner of voxel
/// (x, y, z) nearest the origin, so there is one more node than voxels in each direction.
/// </summary>
public sealed class VoxelGrid
{
    /// <summary>The fill of a voxel that is solid all through.</summary>
    public const byte Full = 255;

    // Less than a twentieth isn't worth an element, and would make the equations hard to solve.
    private const byte LeastFill = Full / 20;

    private readonly byte[] _fill;

    public VoxelGrid(int countX, int countY, int countZ, double sizeMm) : this(countX, countY, countZ, sizeMm, null) { }

    /// <param name="fill">
    /// From 0 to <see cref="Full"/>, for each voxel along x, then y, then z. It isn't copied, and those that are nearly empty
    /// are emptied.
    /// </param>
    public VoxelGrid(int countX, int countY, int countZ, double sizeMm, byte[]? fill)
    {
        if (countX < 1 || countY < 1 || countZ < 1)
            throw new ArgumentOutOfRangeException(nameof(countX), "A grid needs at least one voxel in each direction.");
        if (!(sizeMm > 0) || !double.IsFinite(sizeMm))
            throw new ArgumentOutOfRangeException(nameof(sizeMm), "The voxel size must be above 0.");
        // Every node has a number, which has to fit in an int.
        if ((countX + 1L) * (countY + 1L) > int.MaxValue / (countZ + 1L))
            throw new SolverException(
                Invariant($"A box of {countX} × {countY} × {countZ} voxels is too large to simulate. Use larger voxels, or make the part smaller."));
        (CountX, CountY, CountZ, SizeMm) = (countX, countY, countZ, sizeMm);
        _fill = fill ?? new byte[countX * countY * countZ];
        if (_fill.Length != countX * countY * countZ)
            throw new ArgumentException("There must be one value for each voxel.", nameof(fill));
        for (var i = 0; i < _fill.Length; i++)
            if (_fill[i] < LeastFill)
                _fill[i] = 0;
    }

    public int CountX { get; }

    public int CountY { get; }

    public int CountZ { get; }

    public double SizeMm { get; }

    /// <summary>Whether any of a voxel is solid. Outside the box nothing is. Setting it fills or empties the whole voxel.</summary>
    public bool this[int x, int y, int z]
    {
        get => Fill(x, y, z) > 0;
        set
        {
            if (!IsInside(x, y, z))
                throw new ArgumentOutOfRangeException(nameof(x), $"There is no voxel ({x}, {y}, {z}) in this grid.");
            _fill[x + CountX * (y + CountY * z)] = value ? Full : (byte)0;
        }
    }

    /// <summary>How much of a voxel is solid, from 0 to <see cref="Full"/>.</summary>
    public byte Fill(int x, int y, int z) => IsInside(x, y, z) ? _fill[x + CountX * (y + CountY * z)] : (byte)0;

    /// <summary>
    /// The same part in voxels twice the size, each as full as the eight that it replaces. It starts at the same corner, and may
    /// end one small voxel further.
    /// </summary>
    public VoxelGrid Coarser()
    {
        var (x, y, z) = ((CountX + 1) / 2, (CountY + 1) / 2, (CountZ + 1) / 2);
        var fill = new byte[(long)x * y * z];
        Parallel.For(0, z, k =>
        {
            for (var j = 0; j < y; j++)
                for (var i = 0; i < x; i++)
                {
                    var sum = 0;
                    for (var corner = 0; corner < 8; corner++)
                        sum += Fill(2 * i + (corner & 1), 2 * j + (corner >> 1 & 1), 2 * k + (corner >> 2));
                    fill[i + x * (j + y * k)] = (byte)Math.Round(sum / 8.0);
                }
        });
        return new VoxelGrid(x, y, z, SizeMm * 2, fill);
    }

    /// <summary>
    /// Clears specks: pieces that share no face with the largest one, if together they are at most this share of the part.
    /// Rounding leaves them where a surface only just reaches a voxel, and nothing would hold them. If they are more than
    /// that, they stay, because the part may really be in pieces. Pieces without any voxel that is half full always go.
    /// Returns how many voxels it cleared.
    /// </summary>
    public int ClearSpecks(double mostShare, CancellationToken cancel = default)
    {
        var size = ElementMesh.Measure(this, 0);
        if (size.Elements == 0)
            return 0;
        var mesh = new ElementMesh(this, size, cancel);
        var pieces = Holding.Pieces(mesh, cancel);
        var counts = pieces.CountBy(it => it).ToDictionary();
        var largest = counts.MaxBy(it => it.Value).Key;
        var solid = new HashSet<int> { largest };
        for (var element = 0; element < mesh.Elements; element++)
            if (mesh.Fill[element] > Full / 2)
                solid.Add(pieces[element]);
        if (counts.Where(it => it.Key != largest && solid.Contains(it.Key)).Sum(it => (long)it.Value) <= mesh.Elements * mostShare)
            solid = [largest];
        var cleared = 0;
        for (var element = 0; element < mesh.Elements; element++)
            if (!solid.Contains(pieces[element]))
            {
                var (x, y, z) = mesh.Voxel(element);
                this[x, y, z] = false;
                cleared++;
            }
        return cleared;
    }

    internal void SetFill(int x, int y, int z, byte fill) => _fill[x + CountX * (y + CountY * z)] = fill;

    internal ReadOnlySpan<byte> Row(int y, int z) => _fill.AsSpan(CountX * (y + CountY * z), CountX);

    private bool IsInside(int x, int y, int z) =>
        (uint)x < (uint)CountX && (uint)y < (uint)CountY && (uint)z < (uint)CountZ;
}
