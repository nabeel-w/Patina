namespace Patina.Solver;

/// <summary>
/// The lowest frequencies of one part. A part that shakes with ω radians per second has K x = ω² M x, with the mass M. So S is -M, and each
/// value is -1 / ω².
/// </summary>
internal sealed class VibrationRun : LowestShapes
{
    private readonly double _massOfFull; // What a full voxel gives to each of its corners, in tonnes, which go with N, mm and s.
    private readonly (double Tonnes, int[] Nodes, double[] Shares)[] _carried;

    public VibrationRun(VibrationProblem problem, ElementMesh mesh, MultigridPlan? plan, SolverOptions options, CancellationToken cancel)
        : base(problem.Part, problem.Material, problem.Supports, mesh, plan, options, cancel)
    {
        _massOfFull = problem.DensityKgPerMm3 / 1000 * Math.Pow(problem.Part.SizeMm, 3) / 8;
        _carried = [.. problem.Carried.Select(it => (it.Kg / 1000,
            it.Follows.Select(follows => Find(follows.Node, "carried mass")).ToArray(), it.Follows.SelectMany(follows => follows.Share).ToArray()))];
    }

    /// <summary>From low to high. Only the first is exact.</summary>
    public double[] FrequenciesHz => [.. Values.Select(it => Math.Sqrt(-1 / it) / (2 * Math.PI))];

    protected override string Sought => "the lowest frequency";

    protected override void Pull(double[] shape, double[] into)
    {
        InBlocks(0, (from, to, _) =>
        {
            for (var node = from; node < to; node++)
            {
                var mass = Mesh.Around[node] / (double)VoxelGrid.Full * _massOfFull;
                for (var i = node * 3; i < node * 3 + 3; i++)
                    into[i] = -mass * shape[i];
            }
        });
        Span<double> moved = stackalloc double[3];
        foreach (var (tonnes, nodes, shares) in _carried)
        {
            moved.Clear();
            for (var i = 0; i < nodes.Length; i++)
                for (var along = 0; along < 3; along++)
                    for (var axis = 0; axis < 3; axis++)
                        moved[along] += shares[i * 9 + along * 3 + axis] * shape[nodes[i] * 3 + axis];
            for (var i = 0; i < nodes.Length; i++)
                for (var along = 0; along < 3; along++)
                    for (var axis = 0; axis < 3; axis++)
                        into[nodes[i] * 3 + axis] -= tonnes * moved[along] * shares[i * 9 + along * 3 + axis];
        }
    }
}
