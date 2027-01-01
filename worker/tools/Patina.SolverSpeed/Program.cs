// Measures how long the solvers take and how much memory they use, for docs/simulation.md. It decides nothing.
// Usage: Patina.SolverSpeed [smallest voxel size in mm, 0.25 if left out] [most seconds for one run, 600 if left out]
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using Patina.Solver;
using Patina.SolverSpeed;

CultureInfo.CurrentCulture = CultureInfo.InvariantCulture;
var smallest = args.Length > 0 ? double.Parse(args[0]) : 0.25;
var mostSeconds = args.Length > 1 ? double.Parse(args[1]) : 600;
var cores = Environment.ProcessorCount;

Console.WriteLine($"{RuntimeInformation.RuntimeIdentifier}, {cores} threads, .NET {Environment.Version}, {GC.GetGCMemoryInfo().TotalAvailableMemoryBytes / 1e9:0} GB of memory\n");
Console.WriteLine("| Part | Solver | Voxels | Elements | Steps | Time | Each step | Memory estimated | Memory measured |");
Console.WriteLine("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
foreach (var part in Part.All)
    foreach (var size in new[] { 1, 0.5, 0.25 }.Where(it => it >= smallest))
    {
        var grid = part.Grid(size);
        Print(part.Name, size, "Stress", Measure(grid, part.Stress(grid), cores));
        Print(part.Name, size, "Heat", Measure(grid, part.Heat(grid), cores));
        Print(part.Name, size, "Vibration", Measure(grid, part.Vibration(grid), cores));
        Print(part.Name, size, "Buckling", Measure(grid, part.Buckling(grid), cores));
    }

Console.WriteLine("\n| Flow through a gyroid, two by three cells | Voxels in a cell | Reynolds number | Open voxels | Steps | Time | Settled | Memory estimated | Memory measured |");
Console.WriteLine("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
foreach (var cell in new[] { 24, 36 })
    foreach (var flow in new[] { 1e-7, 2e-6, 1e-5 })
    {
        var problem = Part.Flow(cell, flow);
        var solver = new VoxelFlowSolver();
        FlowSolution? found = null;
        var it = Measure(problem.Piece, (solver.Estimate(problem.Piece), (options, progress, cancel) => (found = solver.Solve(problem, options, progress, cancel)).Steps), cores);
        Console.WriteLine($"| {flow * 6e4:0.###} L/min of water | {cell} | {found?.Reynolds:0} | {it.Size.Elements:N0} | {it.Steps:N0} | {(it.IsDone ? "" : "Stopped after ")}{Time(it.Seconds)} | " +
            $"{(found is null ? "" : found.IsSteady ? "Yes" : "No, averaged")} | {it.Size.Bytes / 1e6:0} MB | {it.Bytes / 1e6:0} MB |");
    }

Console.WriteLine("\n| Threads | Time for the bracket at 0.5 mm | Times as fast as one |\n| --- | --- | --- |");
var bracket = Part.All[0].Grid(0.5);
var alone = 0.0;
for (var threads = 1; threads <= cores; threads = threads < cores ? Math.Min(threads * 2, cores) : cores + 1)
{
    var seconds = Measure(bracket, Part.All[0].Stress(bracket), threads).Seconds;
    alone = threads == 1 ? seconds : alone;
    Console.WriteLine($"| {threads} | {Time(seconds)} | {alone / seconds:0.0} |");
}

static string Time(double seconds) => seconds < 10 ? $"{seconds:0.00} s" : $"{seconds:0} s";

static void Print(string part, double size, string solver, Result it) => Console.WriteLine(
    $"| {part} | {solver} | {size} mm | {it.Size.Elements:N0} | {it.Steps:N0} | {(it.IsDone ? "" : "Stopped after ")}{Time(it.Seconds)} | " +
    $"{it.Seconds / it.Steps * 1000:0.0} ms | {it.Size.Bytes / 1e6:0} MB | {it.Bytes / 1e6:0} MB |");

// The middle of three runs, or fewer if they are slow.
Result Measure(object kept, (SolverEstimate Size, Func<SolverOptions, IProgress<SolverProgress>, CancellationToken, int> Solve) it, int threads)
{
    var (size, solve) = it;
    var runs = new List<Result>();
    do
    {
        runs.Add(Once());
    }
    while (runs.Count < 3 && runs.Sum(it => it.Seconds) < 20);
    return runs.OrderBy(it => it.Seconds).ElementAt(runs.Count / 2);

    Result Once()
    {
        // Gives back what an earlier run used, or this one would seem to need less.
        GC.Collect(GC.MaxGeneration, GCCollectionMode.Aggressive, blocking: true, compacting: true);
        var before = Environment.WorkingSet;
        var most = before;
        using var isOver = new ManualResetEventSlim();
        var watcher = new Thread(() =>
        {
            while (!isOver.Wait(5))
                most = Math.Max(most, Environment.WorkingSet);
        });
        watcher.Start();
        var reached = new Reached();
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(mostSeconds));
        var clock = Stopwatch.StartNew();
        int? steps = null;
        try
        {
            steps = solve(new SolverOptions(Threads: threads), reached, limit.Token);
        }
        catch (OperationCanceledException)
        {
            // The table says that it was stopped, and how far it came.
        }
        var seconds = clock.Elapsed.TotalSeconds;
        isOver.Set();
        watcher.Join();
        GC.KeepAlive(kept);
        return new Result(size, steps ?? Math.Max(1, reached.Steps), seconds, most - before, steps is not null);
    }
}

internal sealed record Result(SolverEstimate Size, int Steps, double Seconds, long Bytes, bool IsDone);

internal sealed class Reached : IProgress<SolverProgress>
{
    public int Steps { get; private set; }

    public void Report(SolverProgress value) => Steps = value.Iteration;
}
