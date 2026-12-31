namespace Patina.Solver;

/// <summary>
/// The larger voxels that <see cref="Multigrid"/> uses, worked out before a run starts so that their memory can be counted.
/// In each grid a voxel's fill says what kind of element it is.
/// </summary>
internal sealed class MultigridPlan
{
    /// <summary>Solid all through, and free to move, so it has the same matrix as all others of its size.</summary>
    public const byte Same = VoxelGrid.Full;

    /// <summary>Eight of the part's own voxels, each filled as far as it was, or empty.</summary>
    public const byte Mixed = 150;

    /// <summary>Any other. It needs a matrix of its own.</summary>
    public const byte Own = 100;

    /// <summary>A matrix that each element of the kind <see cref="Own"/> keeps, in numbers of 8 bytes. It is symmetric.</summary>
    public const int NumbersInMatrix = BrickElement.Size * (BrickElement.Size + 1) / 2;

    /// <summary>The last level is solved directly, which takes the square of this in memory and time.</summary>
    private const int MostNodesAtLast = 200;

    /// <summary>A part with no more nodes than this doesn't need it for its stress.</summary>
    public const int FewNodes = 1000; // Conjugate gradients alone are quick enough.

    private MultigridPlan(IReadOnlyList<(VoxelGrid, SolverEstimate)> levels, long bytes) => (Levels, Bytes) = (levels, bytes);

    /// <summary>From twice the part's own voxels up.</summary>
    public IReadOnlyList<(VoxelGrid Grid, SolverEstimate Size)> Levels { get; }

    public long Bytes { get; }

    /// <summary>Null if the part is too small to need it, or too large for the matrices of one level to fit in an array.</summary>
    /// <param name="nodes">How many the part has.</param>
    /// <param name="few">A part with no more than this is too small.</param>
    public static MultigridPlan? Make(StressProblem problem, int nodes, CancellationToken cancel, int few = FewNodes)
    {
        if (nodes <= few)
            return null;
        var levels = new List<(VoxelGrid Grid, SolverEstimate Size)>();
        var bytes = Multigrid.BytesOfPart(nodes);
        do
        {
            cancel.ThrowIfCancellationRequested();
            var grid = levels.Count == 0 ? OfPart(problem) : Coarser(levels[^1].Grid, Same, Own);
            var size = ElementMesh.Measure(grid, 0);
            var (mixed, own) = (Count(grid, Mixed), Count(grid, Own));
            if (own * NumbersInMatrix > Array.MaxLength || mixed * 8 > Array.MaxLength)
                return null;
            levels.Add((grid, size));
            bytes += (long)grid.CountX * grid.CountY * grid.CountZ + size.Bytes + Multigrid.BytesOfLevel(size, mixed, own);
        }
        while (levels[^1].Size.Nodes > MostNodesAtLast);
        return new MultigridPlan(levels, bytes + Multigrid.BytesOfLast(levels[^1].Size.Nodes));
    }

    private static long Count(VoxelGrid grid, byte kind)
    {
        var count = 0L;
        for (var z = 0; z < grid.CountZ; z++)
            for (var y = 0; y < grid.CountY; y++)
                count += grid.Row(y, z).Count(kind);
        return count;
    }

    private static VoxelGrid OfPart(StressProblem problem)
    {
        var (part, grid) = (problem.Part, Coarser(problem.Part, VoxelGrid.Full, Mixed));
        foreach (var support in problem.Supports)
        {
            if (support is { XMm: null, YMm: null, ZMm: null })
                continue;
            for (var corner = 0; corner < 8; corner++)
            {
                var (x, y, z) = (support.Node.X - (corner & 1), support.Node.Y - (corner >> 1 & 1), support.Node.Z - (corner >> 2));
                if (part.Fill(x, y, z) > 0)
                    grid.SetFill(x / 2, y / 2, z / 2, Own);
            }
        }
        return grid;
    }

    /// <summary>Twice the size. A voxel is <see cref="Same"/> if all eight in it are full, and otherwise another kind.</summary>
    private static VoxelGrid Coarser(VoxelGrid grid, byte full, byte other)
    {
        var (x, y, z) = ((grid.CountX + 1) / 2, (grid.CountY + 1) / 2, (grid.CountZ + 1) / 2);
        var kinds = new byte[x * y * z];
        Parallel.For(0, z, k =>
        {
            for (var j = 0; j < y; j++)
                for (var i = 0; i < x; i++)
                {
                    var (isAny, isFull) = (false, true);
                    for (var corner = 0; corner < 8; corner++)
                    {
                        var fill = grid.Fill(2 * i + (corner & 1), 2 * j + (corner >> 1 & 1), 2 * k + (corner >> 2));
                        (isAny, isFull) = (isAny || fill > 0, isFull && fill == full);
                    }
                    kinds[i + x * (j + y * k)] = isFull ? Same : isAny ? other : (byte)0;
                }
        });
        return new VoxelGrid(x, y, z, grid.SizeMm * 2, kinds);
    }
}
