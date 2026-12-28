using static System.FormattableString;

namespace Patina.Solver;

/// <summary>
/// One element for each solid voxel, and only the nodes that touch one. Both are numbered along x, then y, then z, so the two
/// nodes at the ends of an element's x edge always follow each other.
/// </summary>
internal sealed class ElementMesh
{
    /// <summary>The nodes at the low x end of an element's four x edges: (y, z), (y + 1, z), (y, z + 1), (y + 1, z + 1).</summary>
    public const int Edges = 4;

    private readonly VoxelGrid _part;
    private readonly int[] _places; // Where each node is in the box. Goes up, so a node is found by halving.
    private readonly int[] _voxels;

    public ElementMesh(VoxelGrid part, SolverEstimate size, CancellationToken cancel)
    {
        _part = part;
        _places = new int[size.Nodes];
        _voxels = new int[size.Elements];
        FirstNodes = new int[size.Elements * Edges];
        Around = new byte[size.Nodes];
        RowStarts = new int[part.CountY * part.CountZ + 1];
        var width = part.CountX + 1;
        var (low, high) = (new int[width * (part.CountY + 1)], new int[width * (part.CountY + 1)]);
        var (node, element) = (0, 0);
        for (var z = 0; z <= part.CountZ; z++)
        {
            cancel.ThrowIfCancellationRequested();
            for (var y = 0; y <= part.CountY; y++)
            {
                var rows = new RowsAround(part, y, z);
                for (var x = 0; x < width; x++)
                {
                    var around = rows.Count(x);
                    if (around == 0)
                        continue;
                    _places[node] = x + width * (y + (part.CountY + 1) * z);
                    Around[node] = (byte)around;
                    high[x + width * y] = node++;
                }
            }
            if (z > 0)
                AddLayer(z - 1, width, low, high, ref element);
            (low, high) = (high, low);
        }
        RowStarts[^1] = element;
    }

    public int CountY => _part.CountY;

    public int Nodes => _places.Length;

    public int Elements => _voxels.Length;

    /// <summary><see cref="Edges"/> for each element.</summary>
    public int[] FirstNodes { get; }

    /// <summary>How many elements share each node.</summary>
    public byte[] Around { get; }

    /// <summary>The first element of each row along x, for each y and then each z, and the number of elements.</summary>
    public int[] RowStarts { get; }

    /// <param name="numbers">How many numbers a run keeps for each node.</param>
    public static SolverEstimate Measure(VoxelGrid part, int numbers)
    {
        var (elements, nodes) = (0L, 0L);
        for (var z = 0; z <= part.CountZ; z++)
            for (var y = 0; y <= part.CountY; y++)
            {
                var rows = new RowsAround(part, y, z);
                for (var x = 0; x <= part.CountX; x++)
                    if (rows.Count(x) > 0)
                        nodes++;
                if (y < part.CountY && z < part.CountZ)
                    elements += part.Row(y, z).Count(true);
            }
        if (nodes * 3 > Array.MaxLength || elements * Edges > Array.MaxLength)
            throw new SolverException(Invariant($"A part with {elements:N0} voxels is too large to simulate. Use larger voxels."));
        var bytes =
            // The last number of each is for the check that the part is held.
            nodes * (numbers * sizeof(double) + 2 * sizeof(byte) + sizeof(int) + sizeof(int)) +
            elements * ((Edges + 1) * sizeof(int) + sizeof(int)) +
            2L * (part.CountX + 1) * (part.CountY + 1) * sizeof(int) +
            2L * part.CountY * part.CountZ * sizeof(int);
        return new SolverEstimate((int)elements, (int)nodes, bytes);
    }

    /// <summary>The number of a node, or -1 if no solid voxel touches it.</summary>
    public int Find(Node node)
    {
        if (node.X < 0 || node.Y < 0 || node.Z < 0 || node.X > _part.CountX || node.Y > _part.CountY || node.Z > _part.CountZ)
            return -1;
        return Math.Max(-1, Array.BinarySearch(_places, node.X + (_part.CountX + 1) * (node.Y + (_part.CountY + 1) * node.Z)));
    }

    public Node Place(int node)
    {
        var (rest, x) = Math.DivRem(_places[node], _part.CountX + 1);
        var (z, y) = Math.DivRem(rest, _part.CountY + 1);
        return new Node(x, y, z);
    }

    public (int X, int Y, int Z) Voxel(int element)
    {
        var (rest, x) = Math.DivRem(_voxels[element], _part.CountX);
        var (z, y) = Math.DivRem(rest, _part.CountY);
        return (x, y, z);
    }

    private void AddLayer(int z, int width, int[] low, int[] high, ref int element)
    {
        for (var y = 0; y < _part.CountY; y++)
        {
            RowStarts[y + _part.CountY * z] = element;
            var row = _part.Row(y, z);
            for (var x = 0; x < row.Length; x++)
            {
                if (!row[x])
                    continue;
                _voxels[element] = x + _part.CountX * (y + _part.CountY * z);
                var corner = x + width * y;
                var first = FirstNodes.AsSpan(element * Edges, Edges);
                (first[0], first[1], first[2], first[3]) = (low[corner], low[corner + width], high[corner], high[corner + width]);
                element++;
            }
        }
    }

    /// <summary>The four rows of voxels that touch a row of nodes.</summary>
    private readonly ref struct RowsAround(VoxelGrid part, int y, int z)
    {
        private readonly ReadOnlySpan<bool> _a = RowOrNothing(part, y - 1, z - 1);
        private readonly ReadOnlySpan<bool> _b = RowOrNothing(part, y, z - 1);
        private readonly ReadOnlySpan<bool> _c = RowOrNothing(part, y - 1, z);
        private readonly ReadOnlySpan<bool> _d = RowOrNothing(part, y, z);

        /// <summary>How many of the eight voxels around a node are solid.</summary>
        public int Count(int x) => Two(_a, x) + Two(_b, x) + Two(_c, x) + Two(_d, x);

        private static int Two(ReadOnlySpan<bool> row, int x) =>
            (x > 0 && x <= row.Length && row[x - 1] ? 1 : 0) + (x < row.Length && row[x] ? 1 : 0);

        private static ReadOnlySpan<bool> RowOrNothing(VoxelGrid part, int y, int z) =>
            y < 0 || z < 0 || y >= part.CountY || z >= part.CountZ ? default : part.Row(y, z);
    }
}
