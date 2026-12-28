using static System.FormattableString;

namespace Patina.Solver;

/// <summary>
/// The temperatures of one part. An element is a plain eight-node brick. For a cube its matrix is conductivity × side × 1/12 ×
/// 4 on the diagonal, 0 for corners that share an edge, and −1 for all others, which is what the usual integral of the slopes
/// comes to.
/// </summary>
internal sealed class HeatRun : ConjugateGradients
{
    /// <summary>How many numbers it keeps for each node. See the fields here and in the base.</summary>
    public const int Numbers = Vectors + 1;

    private readonly HeatProblem _problem;
    private readonly double _scale; // A twelfth of the conductivity × the side, in W/K.
    private readonly double[] _exchange; // With the fluid, in W/K, for each node.
    private readonly (int Node, double Watts, double WattsPerKelvin)[] _outside; // What comes in at a node at the zero below.
    private readonly double _zero; // Temperatures count from here, so that a run doesn't depend on where a scale starts.

    public HeatRun(HeatProblem problem, ElementMesh mesh, SolverOptions options, CancellationToken cancel)
        : base(problem.Part, mesh, 1, options)
    {
        _problem = problem;
        _scale = problem.Conductivity * problem.Part.SizeMm / 1000 / 12;
        _exchange = new double[mesh.Nodes];
        _zero = problem.Temperatures.Select(it => it.Celsius).Concat(problem.Exchanges.Select(it => it.FluidCelsius)).FirstOrDefault();
        foreach (var (node, celsius) in problem.Temperatures)
        {
            var found = Find(node, "temperature");
            if (!double.IsFinite(celsius))
                throw new SolverException(Invariant($"A temperature isn't a usable number, at node {node}."));
            if (Held[found] != 0 && Answer[found] != celsius - _zero)
                throw new SolverException(Invariant($"The same place is given two temperatures, at node {node}."));
            Held[found] = 1;
            Answer[found] = celsius - _zero;
        }
        foreach (var (node, wattsPerKelvin, celsius) in problem.Exchanges)
        {
            if (!(wattsPerKelvin >= 0) || !double.IsFinite(wattsPerKelvin) || !double.IsFinite(celsius))
                throw new SolverException(Invariant($"An exchange with a fluid isn't usable, at node {node}. It has to be 0 or more."));
            _exchange[Find(node, "exchange with a fluid")] += wattsPerKelvin;
        }
        var outside = new SortedDictionary<int, (double Watts, double WattsPerKelvin)>();
        foreach (var (node, watts) in problem.Flows)
        {
            if (!double.IsFinite(watts))
                throw new SolverException(Invariant($"A heat flow isn't a usable number, at node {node}."));
            var found = Find(node, "heat flow");
            outside[found] = (outside.GetValueOrDefault(found).Watts + watts, 0);
        }
        foreach (var (node, wattsPerKelvin, celsius) in problem.Exchanges)
        {
            var found = mesh.Find(node);
            var so = outside.GetValueOrDefault(found);
            outside[found] = (so.Watts + (wattsPerKelvin * (celsius - _zero)), so.WattsPerKelvin + wattsPerKelvin);
        }
        _outside = [.. outside.Select(it => (it.Key, it.Value.Watts, it.Value.WattsPerKelvin))];
        CheckPieces(cancel);
    }

    protected override string LoadWord => "heat";

    protected override string Advice => "Check the temperatures, and that every loose piece has a place where heat can leave it.";

    public double Celsius(int node) => Answer[node] + _zero;

    /// <summary>The heat that the places with a given temperature bring in.</summary>
    public double HeldWatts()
    {
        var sum = 0.0;
        for (var node = 0; node < Held.Length; node++)
            if (Held[node] != 0)
                sum -= Residual[node];
        return sum;
    }

    /// <summary>The heat that comes in from the fluids.</summary>
    public double FluidWatts() =>
        _problem.Exchanges.Sum(it => it.WattsPerKelvin * (it.FluidCelsius - _zero - Answer[Mesh.Find(it.Node)]));

    protected override double Inverse(int node) => 1 / ((Mesh.Around[node] / (double)VoxelGrid.Full * 4 * _scale) + _exchange[node]);

    protected override double RowSize(int node) => (Mesh.Around[node] / (double)VoxelGrid.Full * 8 * _scale) + _exchange[node];

    protected override void AddLoads(double[] sum)
    {
        foreach (var (node, watts, _) in _outside)
            sum[node] += watts;
    }

    /// <summary>
    /// What a fluid really exchanges depends on the temperature so far. Without that, a strong exchange would look like a huge
    /// load, and hide that the inside of the part is still wrong.
    /// </summary>
    protected override double LoadSquares(double given)
    {
        var sum = 0.0;
        foreach (var (node, watts, wattsPerKelvin) in _outside)
        {
            var net = watts - (wattsPerKelvin * Answer[node]);
            sum += net * net;
        }
        return sum;
    }

    protected override void Multiply(double[] numbers, double[] product)
    {
        base.Multiply(numbers, product);
        for (var node = 0; node < product.Length; node++)
            product[node] += _exchange[node] * numbers[node];
    }

    protected override void MultiplyRow(int row, double[] numbers, double[] product)
    {
        for (var element = Mesh.RowStarts[row]; element < Mesh.RowStarts[row + 1]; element++)
        {
            // Corners a to d are at the low x end of the edges, and e to h at the other end.
            var edges = Mesh.FirstNodes.AsSpan(element * ElementMesh.Edges, ElementMesh.Edges);
            var (i, j, k, l) = (edges[0], edges[1], edges[2], edges[3]);
            var (a, b, c, d) = (numbers[i], numbers[j], numbers[k], numbers[l]);
            var (e, f, g, h) = (numbers[i + 1], numbers[j + 1], numbers[k + 1], numbers[l + 1]);
            var scale = Mesh.Fill[element] / (double)VoxelGrid.Full * _scale;
            var all = a + b + c + d + e + f + g + h;
            // 4 of its own, less all others but the three along an edge.
            product[i] += scale * (5 * a + (b + c + e) - all);
            product[j] += scale * (5 * b + (a + d + f) - all);
            product[k] += scale * (5 * c + (a + d + g) - all);
            product[l] += scale * (5 * d + (b + c + h) - all);
            product[i + 1] += scale * (5 * e + (f + g + a) - all);
            product[j + 1] += scale * (5 * f + (e + h + b) - all);
            product[k + 1] += scale * (5 * g + (e + h + c) - all);
            product[l + 1] += scale * (5 * h + (f + g + d) - all);
        }
    }

    /// <summary>
    /// A piece that nothing gives a temperature has no single answer. Pieces that touch only along an edge or at a corner are
    /// refused as well: the heat through such a joint depends on the size of the voxels, not on the part.
    /// </summary>
    private void CheckPieces(CancellationToken cancel)
    {
        var pieceOf = Holding.Pieces(Mesh, cancel);
        var known = new HashSet<int>();
        var pieceAt = new int[Mesh.Nodes];
        Array.Fill(pieceAt, -1);
        for (var element = 0; element < Mesh.Elements; element++)
            for (var corner = 0; corner < 8; corner++)
            {
                var node = Mesh.FirstNodes[element * ElementMesh.Edges + (corner >> 1)] + (corner & 1);
                if (pieceAt[node] >= 0 && pieceAt[node] != pieceOf[element])
                    throw new SolverException(Invariant(
                        $"Two pieces of the part touch only along an edge or at a corner, at node {Mesh.Place(node)}. ") +
                        "How much heat passes there can't be worked out. Join them by a face, or move them apart.");
                pieceAt[node] = pieceOf[element];
                if (Held[node] != 0 || _exchange[node] > 0)
                    known.Add(pieceOf[element]);
            }
        var loose = pieceOf.Where(it => !known.Contains(it)).Distinct().Count();
        if (loose == 0)
            return;
        throw new SolverException(known.Count == 0
            ? "Nothing sets the temperature of the part, so it has no single answer. Give a surface a temperature, or let it exchange heat with a fluid."
            : Invariant($"Nothing sets the temperature of {loose} of the {loose + known.Count} pieces of the part. ") +
              "Join every piece to the rest, or give each of them a temperature or a fluid.");
    }
}
