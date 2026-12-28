using System.Diagnostics;
using System.Numerics;
using Patina.Checks;
using Patina.Geometry;
using Patina.Protocol;
using Patina.Solver;

namespace Patina.Worker;

/// <summary>What all runs together are allowed.</summary>
/// <param name="Time">From when the simulation is made.</param>
/// <param name="MemoryMb">For the whole process.</param>
internal sealed record SimulationLimits(TimeSpan Time, double MemoryMb);

/// <summary>One solved load, and the part it was solved on.</summary>
/// <param name="ForceN">The total force of the load. Zero for a pressure that pushes on all sides.</param>
/// <param name="PushesN">The sizes of all its forces, added up.</param>
internal sealed record SolvedLoad(StressReader Reader, StressSolution Solution, double ForceN, double PushesN);

/// <summary>
/// Solves the loads of requirements.yaml on a part. It cuts the part into voxels once, and solves a load once for all the
/// requirements that ask for it one after another. A <see cref="SolverException"/> says nothing about the design.
/// </summary>
/// <param name="regionsPath">The regions that the model saved, or null if it marks none.</param>
internal sealed class Simulation(ISolidPart part, string? regionsPath, SimulationLimits? limits = null) : IDisposable
{
    // Specks that rounding leaves, as a share of the part's voxels. More than this may be a real loose piece.
    private const double MostSpecks = 0.001;

    // Of the memory that is left. The rest is for reading the results.
    private const double MemoryShare = 0.7;

    private readonly CancellationTokenSource _deadline = limits is null ? new() : new(limits.Time > TimeSpan.Zero ? limits.Time : TimeSpan.Zero);
    private (string Load, SolvedLoad? Solved, SolverException? Failed)? _last;
    private (VoxelGrid Grid, Vector3 OriginMm)? _solid;
    private IReadOnlyList<SurfaceRegion>? _regions;
    private IReadOnlyList<SurfacePatch>? _surface;
    private (string? Why, bool IsKnown) _tooFine;

    /// <summary>Everything here stops with an <see cref="OperationCanceledException"/> when this does.</summary>
    public CancellationToken Deadline => _deadline.Token;

    /// <summary>Why the voxels are too large for this part, or null if they aren't.</summary>
    public string? TooFine
    {
        get
        {
            if (!_tooFine.IsKnown)
                _tooFine = (SimulationChecks.TooFine(
                    RequirementChecks.Places(part.FindThinWalls(SimulationChecks.WallsToFind(part.VoxelSizeMm), Deadline)),
                    RequirementChecks.Places(part.FindNarrowGaps(SimulationChecks.GapsToFind(part.VoxelSizeMm), Deadline))), true);
            return _tooFine.Why;
        }
    }

    /// <summary>The whole surface of the part.</summary>
    public IReadOnlyList<SurfacePatch> Surface => _surface ??= Patches(part.FindSurface());

    public SurfaceRegion Region(string name) => Regions.FirstOrDefault(it => it.Name == name)
        ?? throw new SolverException($"The model doesn't mark the region {name}.");

    private IReadOnlyList<SurfaceRegion> Regions => _regions ??= regionsPath is null
        ? []
        : [.. part.FindRegionSurfaces(regionsPath).Select(region => new SurfaceRegion(region.Name, Patches(region.Patches), region.RimMm))];

    public void Dispose() => _deadline.Dispose();

    public SolvedLoad Solve(Requirements requirements, string loadName, ElasticMaterial material)
    {
        if (_last?.Load != loadName)
        {
            _last = null; // So that its memory can be freed first.
            try
            {
                _last = (loadName, SolveNew(requirements, loadName, material), null);
            }
            catch (SolverException error)
            {
                _last = (loadName, null, error);
            }
        }
        return _last.Value.Solved ?? throw _last.Value.Failed!;
    }

    private SolvedLoad SolveNew(Requirements requirements, string loadName, ElasticMaterial material)
    {
        Deadline.ThrowIfCancellationRequested();
        var problem = Create(requirements, loadName, material, Deadline);
        var solution = new VoxelStressSolver().Solve(problem, new SolverOptions(MostBytes: BytesLeft()), cancel: Deadline);
        var total = new Vector3(
            (float)problem.Forces.Sum(it => it.XN), (float)problem.Forces.Sum(it => it.YN), (float)problem.Forces.Sum(it => it.ZN));
        return new SolvedLoad(
            new StressReader(problem.Part, _solid!.Value.OriginMm, solution), solution, total.Length(),
            problem.Forces.Sum(it => Math.Sqrt(it.XN * it.XN + it.YN * it.YN + it.ZN * it.ZN)));
    }

    private long? BytesLeft()
    {
        if (limits is null)
            return null;
        // Otherwise what the last load used still counts.
        GC.Collect(GC.MaxGeneration, GCCollectionMode.Aggressive, blocking: true, compacting: true);
        using var process = Process.GetCurrentProcess();
        return (long)Math.Max(1, (limits.MemoryMb * 1e6 - ProcessMemory.Used(process)) * MemoryShare);
    }

    public StressProblem Create(Requirements requirements, string loadName, ElasticMaterial material, CancellationToken cancel)
    {
        var load = requirements.Loads?.FirstOrDefault(it => it.Name == loadName)
            ?? throw new SolverException($"requirements.yaml has no load called \"{loadName}\".");
        var force = load.ForceN is { Count: 3 } it ? new Triple(it[0], it[1], it[2]) : (Triple?)null;
        if (force is null == load.PressureMpa is null)
            throw new SolverException($"The load \"{loadName}\" needs either a force in x, y and z, or a pressure.");
        var (grid, origin) = _solid ??= FindSolid(cancel);
        return LoadCase.Create(
            grid, origin, material, Regions,
            [.. (requirements.Supports ?? []).Select(support => new RegionSupport(
                support.Region, support.Fixed.Contains(Axis.X), support.Fixed.Contains(Axis.Y), support.Fixed.Contains(Axis.Z)))],
            new RegionLoad(load.Name, load.Region, force, load.PressureMpa));
    }

    private (VoxelGrid, Vector3) FindSolid(CancellationToken cancel)
    {
        var cubes = part.FindSolid(BytesLeft() ?? long.MaxValue, cancel);
        var grid = new VoxelGrid(cubes.CountX, cubes.CountY, cubes.CountZ, part.VoxelSizeMm, cubes.Fill);
        grid.ClearSpecks(MostSpecks, cancel);
        return (grid, cubes.OriginMm);
    }

    private static SurfacePatch[] Patches(IReadOnlyList<(Vector3 MiddleMm, Vector3 AreaMm2)> found) =>
        [.. found.Select(it => new SurfacePatch(it.MiddleMm, it.AreaMm2))];
}
