using System.Runtime.InteropServices;
using System.Runtime.Intrinsics;

namespace Patina.Solver;

/// <summary>
/// Guesses the movements that unbalanced forces would cause, so that conjugate gradients need far fewer steps. It smooths the
/// guess on the part's own voxels, corrects it on voxels twice the size, and so on down to a few nodes that are solved
/// directly. See Briggs, Henson and McCormick, "A Multigrid Tutorial", 2000.
/// <para>
/// The larger voxels don't get a stiffness from the material. Theirs is exactly what the small ones have when they can move
/// only as the larger ones do (Galerkin), so holes, half-full voxels and supports are all still there.
/// </para>
/// <para>
/// It works in single precision, which is enough for a guess. What is left unbalanced, and so the answer, is always worked out
/// in double precision by <see cref="ConjugateGradients"/>.
/// </para>
/// </summary>
internal sealed class Multigrid
{
    private const int Size = BrickElement.Size;

    private readonly Level[] _levels;
    private readonly double[] _factor; // Of the last level: a triangle whose square is its matrix (Cholesky).
    private readonly double[] _direct;

    /// <param name="stiffness">Of a full voxel.</param>
    /// <param name="held">For each node, which of its directions are held: bit 1 for x, 2 for y and 4 for z.</param>
    public Multigrid(VoxelGrid part, ElementMesh mesh, MultigridPlan plan, double[] stiffness, byte[] held, ParallelOptions threads, CancellationToken cancel)
    {
        _levels = new Level[plan.Levels.Count + 1];
        _levels[0] = Level.OfPart(part, mesh, stiffness, held, threads);
        for (var i = 0; i < plan.Levels.Count; i++)
        {
            _levels[i + 1] = _levels[i].Coarser(plan.Levels[i].Grid, plan.Levels[i].Size, threads, cancel);
            _levels[i].Finish(cancel);
        }
        _factor = _levels[^1].Factor();
        _direct = new double[_levels[^1].Mesh.Nodes * 3];
    }

    // What each keeps, for the estimate. See the fields.
    public static long BytesOfPart(int nodes) => nodes * (3L * (Level.Numbers * sizeof(float) + sizeof(bool)) + Level.BytesToNext);

    public static long BytesOfLevel(VoxelGrid grid, SolverEstimate size)
    {
        var (mixed, own) = (0L, 0L);
        for (var z = 0; z < grid.CountZ; z++)
            for (var y = 0; y < grid.CountY; y++)
            {
                var row = grid.Row(y, z);
                mixed += row.Count(MultigridPlan.Mixed);
                own += row.Count(MultigridPlan.Own);
            }
        return size.Nodes * (3L * Level.Numbers * sizeof(float) + Level.BytesToNext) + size.Elements * 2L * sizeof(int) +
            mixed * 8 + own * MultigridPlan.NumbersInMatrix * sizeof(double);
    }

    public static long BytesOfLast(int nodes) => (nodes * 3L + 1) * nodes * 3 * sizeof(double);

    /// <summary>guess = roughly the movements that these forces cause. What is held doesn't move.</summary>
    /// <param name="size">Of the forces, because single precision can't hold very small or large numbers.</param>
    public void Guess(double[] forces, double size, double[] guess)
    {
        _levels[0].Load(forces, 1 / size);
        Improve(0);
        _levels[0].Read(guess, size);
    }

    private void Improve(int at)
    {
        var level = _levels[at];
        if (at == _levels.Length - 1)
        {
            SolveDirectly(level);
            return;
        }
        // The same before and after, or the guess wouldn't be a symmetric matrix times the forces.
        level.Smooth(isFirst: true);
        level.PassOn(_levels[at + 1]);
        Improve(at + 1);
        level.Correct(_levels[at + 1]);
        level.Smooth(isFirst: false);
    }

    private void SolveDirectly(Level level)
    {
        var n = _direct.Length;
        for (var i = 0; i < n; i++)
        {
            var sum = (double)level.Force[i];
            var row = _factor.AsSpan(i * n, i + 1);
            for (var j = 0; j < i; j++)
                sum -= row[j] * _direct[j];
            _direct[i] = row[i] == 0 ? 0 : sum / row[i];
        }
        for (var i = n - 1; i >= 0; i--)
        {
            var row = _factor.AsSpan(i * n, i + 1);
            _direct[i] = row[i] == 0 ? 0 : _direct[i] / row[i];
            for (var j = 0; j < i; j++)
                _direct[j] -= row[j] * _direct[i];
            level.Moved[i] = (float)_direct[i];
        }
    }

    /// <summary>The part in voxels of one size.</summary>
    private sealed class Level
    {
        /// <summary>How many numbers it keeps for each direction of each node: the arrays of float below.</summary>
        public const int Numbers = 5;

        /// <summary>For each node, to pass forces and movements on. The last is for finding them.</summary>
        public const int BytesToNext = sizeof(int) + sizeof(byte) + sizeof(bool);

        private const int NodesInBlock = 4096;
        private const int Smoothings = 2;

        // How far each corner of a small voxel moves with each corner of the larger one: by octant, corner and corner.
        private static readonly float[] Shares = MakeShares();

        private readonly VoxelGrid _grid;
        private readonly ParallelOptions? _threads; // Null for a small level, where starting them takes longer than the work.
        private readonly int[][] _rows;
        private readonly bool[]? _isFree; // For each direction of each node. Null if everything is.
        private readonly double[] _same; // The matrix of a full element.
        private readonly float[] _sameSingle;
        private readonly double[][] _octants = []; // What each of the eight small voxels adds to it.
        private readonly float[][] _octantsSingle = [];
        private readonly int[] _which = []; // The number of an element's matrix, or of its fills.
        private readonly byte[] _fills = []; // Eight for each mixed element.

        // The matrices of single elements. Half of each in double precision, until Finish turns it into a whole one in single
        // precision in the same place.
        private readonly double[] _own = [];

        private readonly float[] _inverse; // 1 / the diagonal, or 0 where nothing can move.
        private readonly float[] _direction;
        private readonly float[] _product;
        private float _highest;

        // Which nodes each element of the next level moves, and where in it they are. Each node has one element, because all
        // that touch it would move it alike.
        private int[] _firstMoved = [];
        private int[] _moved = [];
        private byte[] _places = [];

        private Level(VoxelGrid grid, ElementMesh mesh, double[] same, ParallelOptions threads)
        {
            (_grid, Mesh, _same) = (grid, mesh, same);
            _threads = mesh.Elements < ConjugateGradients.FewElements ? null : threads;
            _rows = ConjugateGradients.RowGroups(grid, mesh);
            _sameSingle = Single(same);
            var count = mesh.Nodes * 3;
            (Force, Moved, _inverse, _direction, _product) =
                (new float[count], new float[count], new float[count], new float[count], new float[count]);
        }

        private Level(VoxelGrid part, ElementMesh mesh, double[] stiffness, byte[] held, ParallelOptions threads) : this(part, mesh, stiffness, threads)
        {
            _isFree = new bool[mesh.Nodes * 3];
            for (var i = 0; i < _isFree.Length; i++)
                _isFree[i] = (held[i / 3] >> (i % 3) & 1) == 0;
        }

        private Level(VoxelGrid grid, ElementMesh mesh, double[][] octants, ParallelOptions threads) : this(grid, mesh, Sum(octants), threads)
        {
            (_octants, _octantsSingle) = (octants, [.. octants.Select(Single)]);
            _which = new int[mesh.Elements];
            var (mixed, own) = (0, 0);
            for (var element = 0; element < mesh.Elements; element++)
                _which[element] = mesh.Fill[element] switch
                {
                    MultigridPlan.Mixed => mixed++,
                    MultigridPlan.Own => own++,
                    _ => 0,
                };
            _fills = new byte[mixed * 8];
            _own = new double[(long)own * MultigridPlan.NumbersInMatrix];
        }

        public ElementMesh Mesh { get; }

        /// <summary>What isn't balanced.</summary>
        public float[] Force { get; }

        public float[] Moved { get; }

        public static Level OfPart(VoxelGrid part, ElementMesh mesh, double[] stiffness, byte[] held, ParallelOptions threads) =>
            new(part, mesh, stiffness, held, threads);

        /// <summary>The next level, from what this one adds to it.</summary>
        public Level Coarser(VoxelGrid grid, SolverEstimate size, ParallelOptions threads, CancellationToken cancel)
        {
            var mesh = new ElementMesh(grid, size, cancel);
            var octants = new double[8][];
            for (var octant = 0; octant < 8; octant++)
                AddProduct(_same, octant, octants[octant] = new double[Size * Size]);
            var next = new Level(grid, mesh, octants, threads);
            ForEach(mesh.RowStarts.Length - 1, row =>
            {
                cancel.ThrowIfCancellationRequested();
                Span<int> inside = stackalloc int[8];
                Span<double> matrix = stackalloc double[Size * Size];
                Span<double> sum = stackalloc double[Size * Size];
                var small = new SmallRows(Mesh, row % grid.CountY, row / grid.CountY);
                for (var element = mesh.RowStarts[row]; element < mesh.RowStarts[row + 1]; element++)
                {
                    small.Find(mesh.Voxel(element).X, inside);
                    if (mesh.Fill[element] == MultigridPlan.Mixed)
                        for (var octant = 0; octant < 8; octant++)
                            next._fills[next._which[element] * 8 + octant] = inside[octant] < 0 ? (byte)0 : Mesh.Fill[inside[octant]];
                    if (mesh.Fill[element] != MultigridPlan.Own)
                        continue;
                    sum.Clear();
                    for (var octant = 0; octant < 8; octant++)
                    {
                        if (inside[octant] < 0)
                            continue;
                        GetMatrix(inside[octant], matrix);
                        AddProduct(matrix, octant, sum);
                    }
                    var half = next.OwnNumbers(element);
                    for (var (i, at) = (0, 0); i < Size; i++)
                        for (var j = 0; j <= i; j++)
                            half[at++] = sum[i * Size + j];
                }
            });
            Link(next.Mesh, grid);
            return next;
        }

        /// <summary>Gets it ready to smooth, once the next level doesn't need its matrices in double precision.</summary>
        public void Finish(CancellationToken cancel)
        {
            Span<double> whole = stackalloc double[Size * Size];
            for (var element = 0; element < Mesh.Elements; element++)
            {
                if (_isFree is null && Mesh.Fill[element] == MultigridPlan.Own)
                {
                    GetMatrix(element, whole);
                    var single = MemoryMarshal.Cast<double, float>(OwnNumbers(element));
                    for (var i = 0; i < whole.Length; i++)
                        single[i] = (float)whole[i];
                }
                for (var i = 0; i < Size; i++)
                    _inverse[Unknown(element, i)] += Diagonal(element, i);
            }
            var smallest = _inverse.Max() * 1e-6f;
            for (var i = 0; i < _inverse.Length; i++)
                _inverse[i] = _isFree?[i] != false && _inverse[i] > smallest ? 1 / _inverse[i] : 0;
            _highest = Highest(cancel) * 1.1f;
        }

        /// <summary>The factor of the whole matrix, for the last level. Rows with nothing in them stay 0.</summary>
        public double[] Factor()
        {
            var n = Mesh.Nodes * 3;
            var full = new double[n * n];
            Span<double> matrix = stackalloc double[Size * Size];
            for (var element = 0; element < Mesh.Elements; element++)
            {
                GetMatrix(element, matrix);
                for (var row = 0; row < Size; row++)
                    for (var column = 0; column < Size; column++)
                        full[Unknown(element, row) * n + Unknown(element, column)] += matrix[row * Size + column];
            }
            var smallest = Enumerable.Range(0, n).Max(i => full[i * n + i]) * 1e-12;
            for (var i = 0; i < n; i++)
                for (var j = 0; j <= i; j++)
                {
                    var sum = full[i * n + j];
                    var left = full.AsSpan(i * n, j);
                    var right = full.AsSpan(j * n, j);
                    for (var k = 0; k < j; k++)
                        sum -= left[k] * right[k];
                    if (i == j)
                        full[i * n + i] = sum > smallest ? Math.Sqrt(sum) : 0;
                    else
                        full[i * n + j] = full[j * n + j] == 0 ? 0 : sum / full[j * n + j];
                }
            return full;
        }

        public void Load(double[] forces, double scale) => InBlocks((from, to) =>
        {
            for (var i = from; i < to; i++)
                Force[i] = _inverse[i] == 0 ? 0 : (float)(forces[i] * scale);
        });

        public void Read(double[] moved, double scale) => InBlocks((from, to) =>
        {
            for (var i = from; i < to; i++)
                moved[i] = Moved[i] * scale;
        });

        /// <summary>
        /// Takes out the part of the error that changes from node to node, with Chebyshev polynomials, which unlike Gauss-Seidel
        /// give the same answer for any number of threads. See Adams, Brezina, Hu and Tuminaro, "Parallel multigrid smoothing:
        /// polynomial versus Gauss-Seidel", 2003.
        /// </summary>
        /// <param name="isFirst">Nothing has moved yet. Afterwards Force is what is still unbalanced.</param>
        public void Smooth(bool isFirst)
        {
            var low = _highest / 6;
            var (middle, half) = ((_highest + low) / 2, (_highest - low) / 2);
            InBlocks((from, to) =>
            {
                for (var i = from; i < to; i++)
                {
                    _direction[i] = Force[i] * _inverse[i] / middle;
                    Moved[i] = isFirst ? _direction[i] : Moved[i] + _direction[i];
                }
            });
            var last = half / middle;
            for (var turn = 1; turn < Smoothings; turn++)
            {
                Balance();
                var next = 1 / (2 * middle / half - last);
                var (keep, add) = (next * last, 2 * next / half);
                last = next;
                InBlocks((from, to) =>
                {
                    for (var i = from; i < to; i++)
                    {
                        _direction[i] = keep * _direction[i] + add * _inverse[i] * Force[i];
                        Moved[i] += _direction[i];
                    }
                });
            }
            if (isFirst)
                Balance();
        }

        /// <summary>Gives the next level the forces that are still unbalanced.</summary>
        public void PassOn(Level next)
        {
            Array.Clear(next.Force);
            foreach (var group in next._rows)
                next.ForEach(group.Length, at =>
                {
                    Span<float> sums = stackalloc float[Size];
                    for (var element = next.Mesh.RowStarts[group[at]]; element < next.Mesh.RowStarts[group[at] + 1]; element++)
                    {
                        sums.Clear();
                        for (var i = _firstMoved[element]; i < _firstMoved[element + 1]; i++)
                        {
                            var force = Force.AsSpan(_moved[i] * 3, 3);
                            var shares = Shares.AsSpan(_places[i] * 8, 8);
                            for (var corner = 0; corner < 8; corner++)
                                for (var axis = 0; axis < 3; axis++)
                                    sums[corner * 3 + axis] += shares[corner] * force[axis];
                        }
                        for (var i = 0; i < Size; i++)
                            next.Force[next.Unknown(element, i)] += sums[i];
                    }
                });
        }

        /// <summary>Moves everything along with the next level.</summary>
        public void Correct(Level next)
        {
            ForEach(next.Mesh.RowStarts.Length - 1, row =>
            {
                Span<float> corners = stackalloc float[Size];
                for (var element = next.Mesh.RowStarts[row]; element < next.Mesh.RowStarts[row + 1]; element++)
                {
                    for (var i = 0; i < Size; i++)
                        corners[i] = next.Moved[next.Unknown(element, i)];
                    for (var i = _firstMoved[element]; i < _firstMoved[element + 1]; i++)
                    {
                        var shares = Shares.AsSpan(_places[i] * 8, 8);
                        for (var axis = 0; axis < 3; axis++)
                        {
                            var sum = 0f;
                            for (var corner = 0; corner < 8; corner++)
                                sum += shares[corner] * corners[corner * 3 + axis];
                            var at = _moved[i] * 3 + axis;
                            _direction[at] = _inverse[at] == 0 ? 0 : sum;
                        }
                    }
                }
            });
            InBlocks((from, to) =>
            {
                for (var i = from; i < to; i++)
                    Moved[i] += _direction[i];
            });
            Balance();
        }

        /// <summary>Takes what the last movement pushes back with out of the forces.</summary>
        private void Balance()
        {
            Multiply();
            InBlocks((from, to) =>
            {
                for (var i = from; i < to; i++)
                    Force[i] = _inverse[i] == 0 ? 0 : Force[i] - _product[i];
            });
        }

        /// <summary>
        /// The highest eigenvalue of the matrix scaled by its diagonal, by the power method. A little too low, because it stops
        /// early.
        /// </summary>
        private float Highest(CancellationToken cancel)
        {
            var random = new Random(1); // The same each time.
            for (var i = 0; i < _direction.Length; i++)
                _direction[i] = _inverse[i] == 0 ? 0 : random.NextSingle() - 0.5f;
            var highest = 1f;
            for (var turn = 0; turn < 12; turn++)
            {
                cancel.ThrowIfCancellationRequested();
                Multiply();
                var most = 0.0;
                for (var i = 0; i < _direction.Length; i++)
                    most += (double)_product[i] * _product[i] * _inverse[i];
                if (most == 0)
                    return highest;
                // Before each turn but the first, the direction has a size of 1.
                highest = turn == 0 ? highest : (float)Math.Sqrt(most);
                var scale = (float)(1 / Math.Sqrt(most));
                InBlocks((from, to) =>
                {
                    for (var i = from; i < to; i++)
                        _direction[i] = _product[i] * _inverse[i] * scale;
                });
            }
            return highest;
        }

        /// <summary>Where the numbers of an element's corners are. Its first and second corner follow each other, and so on.</summary>
        private int Unknown(int element, int i) => Mesh.FirstNodes[element * ElementMesh.Edges + i / 6] * 3 + i % 6;

        private Span<double> OwnNumbers(int element) =>
            _own.AsSpan(_which[element] * MultigridPlan.NumbersInMatrix, MultigridPlan.NumbersInMatrix);

        /// <summary>The matrix of one element in double precision, before Finish. What is held has no numbers in it.</summary>
        private void GetMatrix(int element, Span<double> matrix)
        {
            if (_isFree is not null)
            {
                var share = Mesh.Fill[element] / (double)VoxelGrid.Full;
                for (var row = 0; row < Size; row++)
                    for (var column = 0; column < Size; column++)
                        matrix[row * Size + column] = _isFree[Unknown(element, row)] && _isFree[Unknown(element, column)]
                            ? _same[row * Size + column] * share : 0;
                return;
            }
            switch (Mesh.Fill[element])
            {
                case MultigridPlan.Own:
                    var half = OwnNumbers(element);
                    for (var (i, at) = (0, 0); i < Size; i++)
                        for (var j = 0; j <= i; j++)
                            matrix[i * Size + j] = matrix[j * Size + i] = half[at++];
                    break;
                case MultigridPlan.Mixed:
                    matrix.Clear();
                    for (var octant = 0; octant < 8; octant++)
                    {
                        var share = _fills[_which[element] * 8 + octant] / (double)VoxelGrid.Full;
                        for (var i = 0; i < matrix.Length; i++)
                            matrix[i] += _octants[octant][i] * share;
                    }
                    break;
                default:
                    _same.CopyTo(matrix);
                    break;
            }
        }

        private float Diagonal(int element, int i)
        {
            var place = i * Size + i;
            if (_isFree is not null)
                return _sameSingle[place] * (Mesh.Fill[element] / (float)VoxelGrid.Full);
            if (Mesh.Fill[element] == MultigridPlan.Own)
                return MemoryMarshal.Cast<double, float>(OwnNumbers(element))[place];
            if (Mesh.Fill[element] == MultigridPlan.Same)
                return _sameSingle[place];
            var sum = 0f;
            for (var octant = 0; octant < 8; octant++)
                sum += _octantsSingle[octant][place] * (_fills[_which[element] * 8 + octant] / (float)VoxelGrid.Full);
            return sum;
        }

        private void Link(ElementMesh next, VoxelGrid grid)
        {
            (_firstMoved, _moved, _places) = (new int[next.Elements + 1], new int[Mesh.Nodes], new byte[Mesh.Nodes]);
            var isFound = new bool[Mesh.Nodes];
            var count = 0;
            Span<int> inside = stackalloc int[8];
            for (var row = 0; row < next.RowStarts.Length - 1; row++)
            {
                var small = new SmallRows(Mesh, row % grid.CountY, row / grid.CountY);
                for (var element = next.RowStarts[row]; element < next.RowStarts[row + 1]; element++)
                {
                    small.Find(next.Voxel(element).X, inside);
                    for (var place = 0; place < 64; place++)
                    {
                        if (inside[place / 8] < 0)
                            continue;
                        var node = Mesh.FirstNodes[inside[place / 8] * ElementMesh.Edges + place % 8 / 2] + place % 2;
                        if (isFound[node])
                            continue;
                        isFound[node] = true;
                        (_moved[count], _places[count++]) = (node, (byte)place);
                    }
                    _firstMoved[element + 1] = count;
                }
            }
        }

        private void InBlocks(Action<int, int> work)
        {
            const int inBlock = NodesInBlock * 3;
            var count = Mesh.Nodes * 3;
            ForEach((count + inBlock - 1) / inBlock, block => work(block * inBlock, Math.Min(count, (block + 1) * inBlock)));
        }

        /// <summary>product = the matrix × direction, one element at a time.</summary>
        private void Multiply()
        {
            Array.Clear(_product);
            foreach (var group in _rows)
                ForEach(group.Length, i => MultiplyRow(group[i]));
        }

        private void ForEach(int count, Action<int> work)
        {
            if (_threads is not null)
                Parallel.For(0, count, _threads, work);
            else
                for (var i = 0; i < count; i++)
                    work(i);
        }

        private void MultiplyRow(int row)
        {
            Span<float> corners = stackalloc float[Size];
            Span<float> sums = stackalloc float[Size];
            for (var element = Mesh.RowStarts[row]; element < Mesh.RowStarts[row + 1]; element++)
            {
                var edges = Mesh.FirstNodes.AsSpan(element * ElementMesh.Edges, ElementMesh.Edges);
                for (var edge = 0; edge < edges.Length; edge++)
                    _direction.AsSpan(edges[edge] * 3, 6).CopyTo(corners[(edge * 6)..]);
                sums.Clear();
                var fill = Mesh.Fill[element];
                if (_isFree is not null)
                    Add(_sameSingle, corners, fill * (1f / VoxelGrid.Full), sums);
                else if (fill == MultigridPlan.Same)
                    Add(_sameSingle, corners, 1, sums);
                else if (fill == MultigridPlan.Own)
                    Add(MemoryMarshal.Cast<double, float>(OwnNumbers(element)), corners, 1, sums);
                else
                {
                    var fills = _fills.AsSpan(_which[element] * 8, 8);
                    for (var octant = 0; octant < 8; octant++)
                        if (fills[octant] != 0)
                            Add(_octantsSingle[octant], corners, fills[octant] * (1f / VoxelGrid.Full), sums);
                }
                for (var edge = 0; edge < edges.Length; edge++)
                {
                    var sum = _product.AsSpan(edges[edge] * 3, 6);
                    for (var i = 0; i < 6; i++)
                        sum[i] += sums[edge * 6 + i];
                }
            }
        }

        /// <summary>sums += share × matrix × corners. The matrix is symmetric, so its rows are its columns.</summary>
        private static void Add(ReadOnlySpan<float> matrix, ReadOnlySpan<float> corners, float share, Span<float> sums)
        {
            ref var first = ref MemoryMarshal.GetReference(matrix[..(Size * Size)]);
            ref var sum = ref MemoryMarshal.GetReference(sums[..Size]);
            var (a, b, c) = (Vector256.LoadUnsafe(ref sum), Vector256.LoadUnsafe(ref sum, 8), Vector256.LoadUnsafe(ref sum, 16));
            for (var i = 0; i < Size; i++)
            {
                var by = Vector256.Create(corners[i] * share);
                a = Vector256.FusedMultiplyAdd(by, Vector256.LoadUnsafe(ref first, (nuint)(i * Size)), a);
                b = Vector256.FusedMultiplyAdd(by, Vector256.LoadUnsafe(ref first, (nuint)(i * Size + 8)), b);
                c = Vector256.FusedMultiplyAdd(by, Vector256.LoadUnsafe(ref first, (nuint)(i * Size + 16)), c);
            }
            a.StoreUnsafe(ref sum);
            b.StoreUnsafe(ref sum, 8);
            c.StoreUnsafe(ref sum, 16);
        }

        /// <summary>Adds what a small voxel in this octant adds to the matrix of the larger one: sharesᵀ × matrix × shares.</summary>
        private static void AddProduct(ReadOnlySpan<double> matrix, int octant, Span<double> sum)
        {
            var shares = Shares.AsSpan(octant * 64, 64);
            Span<double> right = stackalloc double[Size * Size];
            right.Clear();
            for (var row = 0; row < Size; row++)
                for (var corner = 0; corner < 8; corner++)
                    for (var of = 0; of < 8; of++)
                        for (var axis = 0; axis < 3; axis++)
                            right[row * Size + of * 3 + axis] += matrix[row * Size + corner * 3 + axis] * shares[corner * 8 + of];
            for (var corner = 0; corner < 8; corner++)
                for (var of = 0; of < 8; of++)
                {
                    var share = shares[corner * 8 + of];
                    if (share == 0)
                        continue;
                    for (var axis = 0; axis < 3; axis++)
                        for (var column = 0; column < Size; column++)
                            sum[(of * 3 + axis) * Size + column] += right[(corner * 3 + axis) * Size + column] * share;
                }
        }

        private static float[] MakeShares()
        {
            var shares = new float[8 * 8 * 8];
            for (var place = 0; place < 64; place++)
                for (var of = 0; of < 8; of++)
                {
                    var share = 1f;
                    for (var axis = 0; axis < 3; axis++)
                    {
                        var at = ((place >> (3 + axis) & 1) + (place >> axis & 1)) / 2f;
                        share *= (of >> axis & 1) == 0 ? 1 - at : at;
                    }
                    shares[place * 8 + of] = share;
                }
            return shares;
        }

        private static float[] Single(double[] matrix) => [.. matrix.Select(it => (float)it)];

        private static double[] Sum(double[][] octants) =>
            [.. Enumerable.Range(0, Size * Size).Select(i => octants.Sum(it => it[i]))];
    }

    /// <summary>The four rows of small elements inside a row of elements twice the size. Goes along them once, from low to high x.</summary>
    private struct SmallRows
    {
        private readonly ElementMesh _mesh;
        private int _a, _b, _c, _d;
        private readonly int _endA, _endB, _endC, _endD;

        public SmallRows(ElementMesh mesh, int y, int z)
        {
            _mesh = mesh;
            ((_a, _endA), (_b, _endB)) = (Row(2 * y, 2 * z), Row(2 * y + 1, 2 * z));
            ((_c, _endC), (_d, _endD)) = (Row(2 * y, 2 * z + 1), Row(2 * y + 1, 2 * z + 1));
        }

        /// <summary>The eight elements inside the larger one at x, or -1 for those that are empty.</summary>
        public void Find(int x, Span<int> inside)
        {
            Two(ref _a, _endA, x, inside);
            Two(ref _b, _endB, x, inside[2..]);
            Two(ref _c, _endC, x, inside[4..]);
            Two(ref _d, _endD, x, inside[6..]);
        }

        private readonly void Two(ref int at, int end, int x, Span<int> inside)
        {
            (inside[0], inside[1]) = (-1, -1);
            for (; at < end && _mesh.Voxel(at).X is var here && here < 2 * x + 2; at++)
                if (here >= 2 * x)
                    inside[here - 2 * x] = at;
        }

        private readonly (int, int) Row(int y, int z)
        {
            var row = y + _mesh.CountY * z;
            return y < _mesh.CountY && row < _mesh.RowStarts.Length - 1 ? (_mesh.RowStarts[row], _mesh.RowStarts[row + 1]) : (0, 0);
        }
    }
}
