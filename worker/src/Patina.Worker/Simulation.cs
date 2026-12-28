using System.Diagnostics;
using System.Numerics;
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
/// Solves the loads of requirements.yaml on a part. It cuts the part into voxels once, and solves each load once, for as many
/// requirements as ask for it. Every error is a <see cref="SolverException"/>, which says nothing about the design.
/// </summary>
/// <param name="regionsPath">The regions that the model saved, or null if it marks none.</param>
internal sealed class Simulation(ISolidPart part, string? regionsPath, SimulationLimits? limits = null)
{
    // Specks that rounding leaves, as a share of the part's voxels. More than this may be a real loose piece.
    private const double MostSpecks = 0.001;

    // Of the memory that is left. The rest is for reading the results.
    private const double MemoryShare = 0.7;

    private readonly Stopwatch _clock = Stopwatch.StartNew();
    private readonly Dictionary<string, SolvedLoad> _solved = [];
    private readonly Dictionary<string, SolverException> _failed = [];
    private IReadOnlyList<ThinPlace>? _thin;
    private (VoxelGrid Grid, Vector3 OriginMm)? _solid;
    private IReadOnlyList<SurfaceRegion>? _regions;
    private IReadOnlyList<SurfacePatch>? _surface;

    /// <summary>The whole surface of the part.</summary>
    public IReadOnlyList<SurfacePatch> Surface => _surface ??= Patches(part.FindSurface());

    /// <summary>Every load needs the same walls, so they are looked for once.</summary>
    public IReadOnlyList<ThinPlace> ThinWalls(double limitMm, Func<double, IReadOnlyList<ThinPlace>> find) => _thin ??= find(limitMm);

    public SurfaceRegion Region(string name) => Regions.FirstOrDefault(it => it.Name == name)
        ?? throw new SolverException($"The model doesn't mark the region {name}.");

    private IReadOnlyList<SurfaceRegion> Regions => _regions ??= regionsPath is null
        ? []
        : [.. part.FindRegionSurfaces(regionsPath).Select(region => new SurfaceRegion(region.Name, Patches(region.Patches), region.RimMm))];

    public SolvedLoad Solve(Requirements requirements, string loadName, ElasticMaterial material)
    {
        if (_solved.TryGetValue(loadName, out var before))
            return before;
        if (_failed.TryGetValue(loadName, out var error))
            throw error;
        try
        {
            return _solved[loadName] = SolveNew(requirements, loadName, material);
        }
        catch (SolverException failed)
        {
            _failed[loadName] = failed;
            throw;
        }
    }

    private SolvedLoad SolveNew(Requirements requirements, string loadName, ElasticMaterial material)
    {
        var left = limits is null ? Timeout.InfiniteTimeSpan : limits.Time - _clock.Elapsed;
        if (limits is not null && left <= TimeSpan.Zero)
            throw TooSlow();
        using var deadline = new CancellationTokenSource(left);
        try
        {
            var problem = Create(requirements, loadName, material, deadline.Token);
            var solution = new VoxelStressSolver().Solve(problem, new SolverOptions(MostBytes: BytesLeft()), cancel: deadline.Token);
            var total = new Vector3(
                (float)problem.Forces.Sum(it => it.XN), (float)problem.Forces.Sum(it => it.YN), (float)problem.Forces.Sum(it => it.ZN));
            return new SolvedLoad(
                new StressReader(problem.Part, _solid!.Value.OriginMm, solution), solution, total.Length(),
                problem.Forces.Sum(it => Math.Sqrt(it.XN * it.XN + it.YN * it.YN + it.ZN * it.ZN)));
        }
        catch (OperationCanceledException)
        {
            throw TooSlow();
        }
    }

    private long? BytesLeft()
    {
        if (limits is null)
            return null;
        using var process = Process.GetCurrentProcess();
        return (long)Math.Max(1, (limits.MemoryMb * 1e6 - ProcessMemory.Used(process)) * MemoryShare);
    }

    private static SolverException TooSlow() => new(
        "The simulation was stopped to stay within the time limit. Use larger voxels, or raise time_seconds in patina.yaml.");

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
        var cubes = part.FindSolid();
        var grid = new VoxelGrid(cubes.CountX, cubes.CountY, cubes.CountZ, part.VoxelSizeMm, cubes.Fill);
        grid.ClearSpecks(MostSpecks, cancel);
        return (grid, cubes.OriginMm);
    }

    private static SurfacePatch[] Patches(IReadOnlyList<(Vector3 MiddleMm, Vector3 AreaMm2)> found) =>
        [.. found.Select(it => new SurfacePatch(it.MiddleMm, it.AreaMm2))];
}
