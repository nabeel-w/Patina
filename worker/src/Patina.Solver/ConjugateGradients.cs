using static System.FormattableString;

namespace Patina.Solver;

/// <summary>
/// Conjugate gradients on one part, after Shewchuk, "An Introduction to the Conjugate Gradient Method Without the Agonizing
/// Pain", 1994, section B3. Sums are made in blocks of a fixed size and added in order, and rows of elements that share a node
/// never run at the same time, so the answer doesn't depend on the number of threads.
/// <para>
/// The words here are those of a stress run: the answer is a movement and the load is a force. In a heat run they are a
/// temperature and a heat flow.
/// </para>
/// </summary>
internal abstract class ConjugateGradients
{
    /// <summary>How many numbers it keeps for each unknown. See the fields.</summary>
    public const int Vectors = 4;

    private const int NodesInBlock = 4096;
    internal const int FewElements = 4096; // Starting threads takes longer than the work.
    private const int MostRestarts = 5;

    private readonly int _perNode;
    private readonly SolverOptions _options;
    private readonly int[][] _rows; // Four groups. No two rows in a group share a node.
    private readonly double[] _sums;
    private readonly double[] _direction;
    private readonly double[] _product;
    private double[]? _guess; // What the residual would move, if multigrid guesses it.
    private double _applied; // The squares of the applied forces, added up.

    protected ConjugateGradients(VoxelGrid part, ElementMesh mesh, int perNode, SolverOptions options)
    {
        (Mesh, _perNode, _options) = (mesh, perNode, options);
        Threads = new ParallelOptions
        {
            MaxDegreeOfParallelism = mesh.Elements < FewElements ? 1 : options.Threads ?? Environment.ProcessorCount,
        };
        _rows = RowGroups(part, mesh);
        _sums = new double[(mesh.Nodes + NodesInBlock - 1) / NodesInBlock * 3];
        Held = new byte[mesh.Nodes];
        Answer = new double[mesh.Nodes * perNode];
        Residual = new double[mesh.Nodes * perNode];
        _direction = new double[mesh.Nodes * perNode];
        _product = new double[mesh.Nodes * perNode];
    }

    public double[] Answer { get; }

    public int Iterations { get; private set; }

    public double Unbalanced { get; private set; }

    protected ElementMesh Mesh { get; }

    /// <summary>For each node, which of its unknowns are given: bit 1 for the first, 2 for the second and 4 for the third.</summary>
    protected byte[] Held { get; }

    /// <summary>Load less what the part pushes back with. Where the answer is given, that is minus what holds it there.</summary>
    protected double[] Residual { get; }

    protected ParallelOptions Threads { get; }

    /// <summary>Guesses what the residual would move. Without it, the residual is scaled by the diagonal, which takes more steps.</summary>
    protected Multigrid? Multigrid { get; set; }

    /// <summary>What a user would call the load.</summary>
    protected abstract string LoadWord { get; }

    /// <summary>What to check when there is no answer.</summary>
    protected abstract string Advice { get; }

    /// <summary>1 / the number on the diagonal of the matrix, which is the same for every unknown of a node.</summary>
    protected abstract double Inverse(int node);

    /// <summary>The sizes of all numbers in a row of the matrix, added up.</summary>
    protected abstract double RowSize(int node);

    protected abstract void AddLoads(double[] sum);

    /// <summary>The squares of what comes in from outside, added up, to compare what isn't balanced with.</summary>
    /// <param name="given">The same for <see cref="AddLoads"/>, which doesn't change during a run.</param>
    protected virtual double LoadSquares(double given) => given;

    /// <summary>Adds the matrix of each element in a row, times the numbers at its nodes.</summary>
    protected abstract void MultiplyRow(int row, double[] numbers, double[] product);

    /// <summary>product = the matrix of the part × numbers, one element at a time.</summary>
    protected virtual void Multiply(double[] numbers, double[] product)
    {
        Array.Clear(product);
        foreach (var group in _rows)
            Parallel.For(0, group.Length, Threads, i => MultiplyRow(group[i], numbers, product));
    }

    public void Solve(IProgress<SolverProgress>? progress, CancellationToken cancel)
    {
        for (var restart = 0; ; restart++)
        {
            // Rounding adds up in the residual that is kept along the way, so it is worked out again from the answer.
            var state = FindResidual();
            var rounding = Rounding();
            Unbalanced = state.Unbalanced;
            // With no load but rounding, as when every support moves by the same amount, a share of the load means nothing.
            var isNothing = state.Size <= rounding && state.Load <= rounding * 1000;
            if (state.Size == 0 || isNothing || Unbalanced <= _options.Tolerance * 2
                || (state.Size <= rounding && Unbalanced <= Math.Max(_options.Tolerance, VoxelStressSolver.MostUnbalanced)))
                return;
            if (restart > MostRestarts)
                throw NotSolved(Invariant(
                    $"It got stuck with {Unbalanced:0.#E+0} of the {LoadWord} not balanced, and needs {_options.Tolerance:0.#E+0}. "));
            Descend(state, rounding, progress, cancel);
        }
    }

    protected int Find(Node node, string what)
    {
        var found = Mesh.Find(node);
        return found >= 0 ? found : throw new SolverException(Invariant($"A {what} is at node {node}, where the part has no solid voxel."));
    }

    private void Descend(State state, double rounding, IProgress<SolverProgress>? progress, CancellationToken cancel)
    {
        Array.Clear(_direction);
        var (turn, start, reportEvery) = (0.0, state.Unbalanced, Multigrid is null ? 20 : 1);
        state = Guess(state);
        while (true)
        {
            cancel.ThrowIfCancellationRequested();
            if (Iterations++ == _options.MostIterations)
                throw NotSolved(Invariant(
                    $"It was stopped after {_options.MostIterations:N0} steps, with {Unbalanced:0.#E+0} of the {LoadWord} not balanced. "));
            Turn(turn);
            Multiply(_direction, _product);
            var stiffness = Curvature();
            // Only rounding could do this, because every piece is held.
            if (!(stiffness > 0))
                throw NotSolved($"Part of it hardly resists the {LoadWord}. ");
            var next = Step(state.Energy / stiffness);
            if (!double.IsFinite(next.Size) || !double.IsFinite(next.Energy))
                throw NotSolved("The numbers grew too large. ");
            Unbalanced = next.Unbalanced;
            var isDone = Unbalanced <= _options.Tolerance || next.Size <= rounding / 10;
            if (progress is not null && (Iterations % reportEvery == 0 || isDone))
                progress.Report(new SolverProgress(
                    Iterations, Unbalanced, isDone ? 1 : Math.Clamp(Math.Log(Unbalanced / start) / Math.Log(_options.Tolerance / start), 0, 1)));
            if (isDone)
                return;
            var isGuessed = Multigrid is not null;
            next = Guess(next);
            if (isGuessed && Multigrid is null)
            {
                Array.Clear(_direction); // The steps so far don't fit with those to come.
                (turn, state, reportEvery) = (0, next, 20);
                continue;
            }
            (turn, state) = (next.Energy / state.Energy, next);
        }
    }

    private SolverException NotSolved(string why) => new($"The simulation didn't reach an answer. {why}{Advice}");

    /// <summary>How far it is.</summary>
    /// <param name="Size">Of the forces that aren't balanced, on what is free to move.</param>
    /// <param name="Energy">Those forces times the movements that they would roughly cause.</param>
    /// <param name="Load">Of the forces that are applied and those of the supports.</param>
    private readonly record struct State(double Size, double Energy, double Load)
    {
        public double Unbalanced => Size == 0 ? 0 : Size / Load;
    }

    /// <summary>Replaces the residual that is scaled by the diagonal with the guess of multigrid, as long as that works.</summary>
    private State Guess(State state)
    {
        if (Multigrid is null || state.Size == 0)
            return state;
        _guess ??= new double[Residual.Length];
        Multigrid.Guess(Residual, state.Size, _guess);
        var energy = InBlocks((from, to) =>
        {
            var sum = 0.0;
            for (var i = from * _perNode; i < to * _perNode; i++)
                sum += Residual[i] * _guess[i];
            return (sum, 0, 0);
        }).Item1;
        if (energy > 0 && double.IsFinite(energy) && Iterations < _options.MostGuesses)
            return state with { Energy = energy };
        (Multigrid, _guess) = (null, null);
        return state;
    }

    private State FindResidual()
    {
        Multiply(Answer, _product);
        Array.Clear(Residual);
        AddLoads(Residual);
        _applied = Residual.Sum(it => it * it);
        var (size, energy, support) = InBlocks((from, to) =>
        {
            for (var i = from * _perNode; i < to * _perNode; i++)
                Residual[i] -= _product[i];
            return Squares(from, to);
        });
        return new State(Math.Sqrt(size), energy, Math.Sqrt(LoadSquares(_applied) + support));
    }

    private (double Free, double Scaled, double Held) Squares(int from, int to)
    {
        var (free, scaled, held) = (0.0, 0.0, 0.0);
        for (var node = from; node < to; node++)
        {
            var square = 0.0;
            for (var axis = 0; axis < _perNode; axis++)
            {
                var it = Residual[node * _perNode + axis];
                if ((Held[node] >> axis & 1) != 0)
                    held += it * it;
                else
                    square += it * it;
            }
            free += square;
            scaled += square * Inverse(node);
        }
        return (free, scaled, held);
    }

    /// <summary>
    /// What rounding can leave unbalanced. In a long, thin part the elements push on each other far harder than the load does,
    /// and those forces cancel only to the last digit that a number can hold.
    /// </summary>
    private double Rounding()
    {
        var (squares, _, _) = InBlocks((from, to) =>
        {
            var sum = 0.0;
            for (var node = from; node < to; node++)
            {
                // Every number in a row adds its own rounding, not only the one on the diagonal.
                var stiffness = RowSize(node);
                for (var i = node * _perNode; i < (node + 1) * _perNode; i++)
                    sum += Answer[i] * stiffness * (Answer[i] * stiffness);
            }
            return (sum, 0, 0);
        });
        return Math.Sqrt(squares) * Math.Pow(2, -52);
    }

    /// <summary>direction = scaled residual + turn × direction, for what is free to move.</summary>
    private void Turn(double turn) => InBlocks((from, to) =>
    {
        for (var node = from; node < to; node++)
        {
            var inverse = Inverse(node);
            for (var axis = 0; axis < _perNode; axis++)
            {
                var i = node * _perNode + axis;
                if ((Held[node] >> axis & 1) == 0)
                    _direction[i] = (_guess is null ? Residual[i] * inverse : _guess[i]) + turn * _direction[i];
            }
        }
        return default;
    });

    private double Curvature() => InBlocks((from, to) =>
    {
        var sum = 0.0;
        for (var i = from * _perNode; i < to * _perNode; i++)
            sum += _direction[i] * _product[i];
        return (sum, 0, 0);
    }).Item1;

    private State Step(double step)
    {
        var (size, energy, support) = InBlocks((from, to) =>
        {
            for (var i = from * _perNode; i < to * _perNode; i++)
            {
                Answer[i] += step * _direction[i];
                Residual[i] -= step * _product[i];
            }
            return Squares(from, to);
        });
        return new State(Math.Sqrt(size), energy, Math.Sqrt(LoadSquares(_applied) + support));
    }

    private (double, double, double) InBlocks(Func<int, int, (double, double, double)> work)
    {
        var blocks = _sums.Length / 3;
        Parallel.For(0, blocks, Threads, block =>
            (_sums[block * 3], _sums[block * 3 + 1], _sums[block * 3 + 2]) =
                work(block * NodesInBlock, Math.Min(Mesh.Nodes, (block + 1) * NodesInBlock)));
        var (a, b, c) = (0.0, 0.0, 0.0);
        for (var block = 0; block < blocks; block++)
            (a, b, c) = (a + _sums[block * 3], b + _sums[block * 3 + 1], c + _sums[block * 3 + 2]);
        return (a, b, c);
    }

    internal static int[][] RowGroups(VoxelGrid part, ElementMesh mesh)
    {
        var groups = new List<int>[] { [], [], [], [] };
        for (var row = 0; row < mesh.RowStarts.Length - 1; row++)
            if (mesh.RowStarts[row + 1] > mesh.RowStarts[row])
                groups[row % part.CountY % 2 + row / part.CountY % 2 * 2].Add(row);
        return [.. groups.Select(it => it.ToArray())];
    }
}
