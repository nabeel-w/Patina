using Xunit;
using static Patina.Solver.Tests.Parts;

namespace Patina.Solver.Tests;

/// <summary>.NET counts memory for the whole program, so no other test may run at the same time.</summary>
[CollectionDefinition(DisableParallelization = true)]
public sealed class CountsMemory;

[Collection(typeof(CountsMemory))]
public sealed class MemoryTests
{
    [Theory]
    [InlineData(false, 1.1)]
    [InlineData(true, 1.5)] // Many pieces that touch along edges, which take more to check.
    public void Memory_is_estimated_before_starting(bool inPieces, double most)
    {
        var part = Part(60, 50, 40, 1, (x, y, z) => x < 20 || ((inPieces ? x : z) + y) % 5 != 0);
        var problem = new StressProblem(part, Steel, [.. Nodes(part).Where(it => it.X == 0).Select(Fixed)], [new(new Node(20, 25, 20), 0, 0, -10)]);
        var estimate = new VoxelStressSolver().Estimate(problem);
        Assert.Equal(Places(60, 50, 40).Count(it => part[it.X, it.Y, it.Z]), estimate.Elements);
        Assert.Equal(Nodes(part).Count(it => Around(part, it) > 0), estimate.Nodes);

        var before = GC.GetTotalAllocatedBytes(true);
        new VoxelStressSolver().Solve(problem, new SolverOptions(Threads: 1), cancel: TestContext.Current.CancellationToken);
        var used = GC.GetTotalAllocatedBytes(true) - before;
        Assert.InRange(used, estimate.Bytes * 0.95, estimate.Bytes * most);

        var error = Assert.Throws<SolverException>(() => new VoxelStressSolver().Solve(problem, new SolverOptions(MostBytes: 1_000_000), cancel: TestContext.Current.CancellationToken));
        Assert.Contains("and 0.001 GB is allowed", error.Message);
    }

    private static int Around(VoxelGrid part, Node node) =>
        Places(2, 2, 2).Count(it => part[node.X - it.X, node.Y - it.Y, node.Z - it.Z]);
}
