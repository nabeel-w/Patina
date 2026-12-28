using static System.FormattableString;

namespace Patina.Solver;

/// <summary>
/// Whether the supports stop every piece of a part from sliding and turning. The equations alone don't show it: if the loads
/// on a loose part happen to balance, they still have an answer, and it is arbitrary.
/// <para>
/// Voxels that share a face move together. Pieces that touch only along an edge or at a corner can turn there, so each is
/// looked at apart, and is held by its own supports and by the pieces next to it that are held already. Two pieces that only
/// hold each other up, like the two halves of an arch, are refused although they could stand.
/// </para>
/// </summary>
internal static class Holding
{
    // Of the largest resistance. Lets through supports a few voxels apart, and no rounding.
    private const double Least = 1e-9;

    /// <summary>Throws <see cref="SolverException"/> if something can move freely.</summary>
    /// <param name="held">For each node, bits 1, 2 and 4 for x, y and z.</param>
    public static void Check(ElementMesh mesh, byte[] held, CancellationToken cancel)
    {
        var pieceOf = Pieces(mesh, cancel);
        var pieces = new Dictionary<int, Piece>();
        var firstPiece = new int[mesh.Nodes];
        Array.Fill(firstPiece, -1);
        var shared = new HashSet<(int Node, int Piece)>();
        for (var element = 0; element < mesh.Elements; element++)
        {
            if (element % 100_000 == 0)
                cancel.ThrowIfCancellationRequested();
            var number = pieceOf[element];
            if (!pieces.TryGetValue(number, out var piece))
                pieces[number] = piece = new Piece();
            piece.Add(mesh.Voxel(element));
            for (var corner = 0; corner < 8; corner++)
            {
                var node = mesh.FirstNodes[element * ElementMesh.Edges + (corner >> 1)] + (corner & 1);
                if (firstPiece[node] < 0)
                {
                    firstPiece[node] = number;
                    if (held[node] != 0)
                        piece.Hold(node, held[node]);
                }
                else if (firstPiece[node] != number && shared.Add((node, number)))
                {
                    shared.Add((node, firstPiece[node]));
                    if (held[node] != 0)
                        piece.Hold(node, held[node]);
                }
            }
        }

        // What a held piece touches is held there in every direction. That may be enough to hold the next one.
        var touching = shared.ToLookup(it => it.Node, it => it.Piece);
        var nodesOf = shared.ToLookup(it => it.Piece, it => it.Node);
        var waiting = new Queue<int>(pieces.Keys);
        while (waiting.TryDequeue(out var number))
        {
            var piece = pieces[number];
            if (piece.IsHeld || !piece.CanNotMove(mesh))
                continue;
            piece.IsHeld = true;
            foreach (var node in nodesOf[number])
                foreach (var next in touching[node].Where(it => !pieces[it].IsHeld))
                {
                    pieces[next].Hold(node, 7);
                    waiting.Enqueue(next);
                }
        }

        var loose = pieces.Values.Where(it => !it.IsHeld).ToList();
        if (loose.Count == 0)
            return;
        var largest = loose.MaxBy(it => it.Voxels)!;
        throw new SolverException(
            (pieces.Count == 1
                ? "The supports don't hold the part still, so it can slide or turn. "
                : Invariant($"The supports don't hold every piece of the part still. {loose.Count} of {pieces.Count} can slide or turn. The largest has {largest.Voxels:N0} voxels, from {largest.Low} to {largest.High}. ")) +
            "Hold more places, or in more directions, and make sure that every piece is joined to the rest by more than an edge.");
    }

    /// <summary>For each element, one element that stands for its whole piece.</summary>
    public static int[] Pieces(ElementMesh mesh, CancellationToken cancel)
    {
        // Each element leads to another in its piece, and the last one leads to itself.
        var next = new int[mesh.Elements];
        for (var element = 0; element < next.Length; element++)
            next[element] = element;
        for (var row = 0; row < mesh.RowStarts.Length - 1; row++)
        {
            cancel.ThrowIfCancellationRequested();
            var (start, end) = (mesh.RowStarts[row], mesh.RowStarts[row + 1]);
            for (var element = start + 1; element < end; element++)
                if (mesh.Voxel(element).X == mesh.Voxel(element - 1).X + 1)
                    Join(next, element, element - 1);
            if (start == end)
                continue;
            var (_, y, _) = mesh.Voxel(start);
            if (y + 1 < mesh.CountY)
                JoinRows(mesh, next, row, row + 1);
            if (row + mesh.CountY < mesh.RowStarts.Length - 1)
                JoinRows(mesh, next, row, row + mesh.CountY);
        }
        for (var element = 0; element < next.Length; element++)
            next[element] = Last(next, element);
        return next;
    }

    /// <summary>Joins the elements of two rows that have the same x. Both rows go up in x.</summary>
    private static void JoinRows(ElementMesh mesh, int[] next, int row, int other)
    {
        var (a, b) = (mesh.RowStarts[row], mesh.RowStarts[other]);
        while (a < mesh.RowStarts[row + 1] && b < mesh.RowStarts[other + 1])
        {
            var difference = mesh.Voxel(a).X - mesh.Voxel(b).X;
            if (difference == 0)
                Join(next, a, b);
            if (difference <= 0)
                a++;
            if (difference >= 0)
                b++;
        }
    }

    private static void Join(int[] next, int a, int b) => next[Last(next, a)] = Last(next, b);

    private static int Last(int[] next, int element)
    {
        while (next[element] != element)
            element = next[element] = next[next[element]];
        return element;
    }

    private sealed class Piece
    {
        private readonly List<(int Node, byte Held)> _held = [];

        public int Voxels { get; private set; }

        public Node Low { get; private set; } = new(int.MaxValue, int.MaxValue, int.MaxValue);

        public Node High { get; private set; } = new(-1, -1, -1);

        public bool IsHeld { get; set; }

        public void Add((int X, int Y, int Z) voxel)
        {
            Voxels++;
            Low = new Node(Math.Min(Low.X, voxel.X), Math.Min(Low.Y, voxel.Y), Math.Min(Low.Z, voxel.Z));
            High = new Node(Math.Max(High.X, voxel.X), Math.Max(High.Y, voxel.Y), Math.Max(High.Z, voxel.Z));
        }

        public void Hold(int node, byte held) => _held.Add((node, held));

        /// <summary>
        /// A stiff body can slide along three axes and turn about three. Each held direction resists some mix of those six. It
        /// can't move if no mix is left without resistance.
        /// </summary>
        public bool CanNotMove(ElementMesh mesh)
        {
            if (_held.Count == 0)
                return false;
            var places = _held.Select(it => mesh.Place(it.Node)).ToList();
            var (x, y, z) = (places.Average(it => it.X), places.Average(it => it.Y), places.Average(it => it.Z));
            // In units of how far apart the held places are, so that turning counts as much as sliding.
            var reach = Math.Max(1, places.Max(it => Math.Max(Math.Abs(it.X - x), Math.Max(Math.Abs(it.Y - y), Math.Abs(it.Z - z)))));
            var resistance = new double[6, 6];
            foreach (var ((_, held), at) in _held.Zip(places))
            {
                var (a, b, c) = ((at.X - x) / reach, (at.Y - y) / reach, (at.Z - z) / reach);
                ReadOnlySpan<double> rows =
                [
                    1, 0, 0, 0, c, -b,
                    0, 1, 0, -c, 0, a,
                    0, 0, 1, b, -a, 0,
                ];
                for (var axis = 0; axis < 3; axis++)
                {
                    if ((held >> axis & 1) == 0)
                        continue;
                    for (var i = 0; i < 6; i++)
                        for (var j = 0; j < 6; j++)
                            resistance[i, j] += rows[axis * 6 + i] * rows[axis * 6 + j];
                }
            }
            return HasNoFreeMovement(resistance);
        }

        /// <summary>Eliminates the largest number left on the diagonal, six times. One that is nearly 0 is a free movement.</summary>
        private static bool HasNoFreeMovement(double[,] resistance)
        {
            var largest = Enumerable.Range(0, 6).Max(i => resistance[i, i]);
            var left = Enumerable.Range(0, 6).ToList();
            while (left.Count > 0)
            {
                var pivot = left.MaxBy(i => resistance[i, i]);
                if (!(resistance[pivot, pivot] > largest * Least))
                    return false;
                left.Remove(pivot);
                foreach (var i in left)
                {
                    var factor = resistance[i, pivot] / resistance[pivot, pivot];
                    foreach (var j in left)
                        resistance[i, j] -= factor * resistance[pivot, j];
                }
            }
            return true;
        }
    }
}
