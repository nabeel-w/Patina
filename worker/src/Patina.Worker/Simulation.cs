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

/// <summary>One solved load.</summary>
/// <param name="Fine">On the voxels that the part was built with.</param>
/// <param name="Coarse">On voxels twice the size, to see how much the answer depends on them. Null if that failed.</param>
/// <param name="NotCompared">Why it failed.</param>
/// <param name="ForceN">The total force of the load. Zero for a pressure that pushes on all sides.</param>
/// <param name="PushesN">The sizes of all its forces, added up.</param>
internal sealed record SolvedLoad(StressReader Fine, StressReader? Coarse, string? NotCompared, string Solver, double ForceN, double PushesN);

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

    private static readonly VoxelStressSolver Solver = new();

    private readonly CancellationTokenSource _deadline = limits is null ? new() : new(limits.Time > TimeSpan.Zero ? limits.Time : TimeSpan.Zero);
    private (string Load, SolvedLoad? Solved, SolverException? Failed)? _last;
    private (VoxelGrid Fine, VoxelGrid Coarse, Vector3 OriginMm)? _solid;
    private SharpPlaces? _sharp;
    private IReadOnlyList<SurfaceRegion>? _regions;
    private IReadOnlyList<RegionSurface>? _marked;
    private readonly Dictionary<string, SurfacePatch[]> _whole = [];
    private IReadOnlyList<SurfacePatch>? _surface;
    private (string? Why, bool IsKnown) _tooFine;
    private readonly Dictionary<string, StressField> _fields = new(StringComparer.Ordinal);
    private readonly Stopwatch _started = Stopwatch.StartNew();

    // Of the time limit. After this much, the stress isn't read for showing, so that the checks keep the time left.
    private const double PictureTimeShare = 0.6;

    /// <summary>
    /// The stress on every triangle of the surface, for each load that was solved, for an interface to colour. Missing for a
    /// load whose stress couldn't be read.
    /// </summary>
    public IReadOnlyDictionary<string, StressField> Fields => _fields;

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

    private IReadOnlyList<SurfaceRegion> Regions => _regions ??= [.. Marked.Select(it => new SurfaceRegion(it.Name, Patches(it.Patches)))];

    private IReadOnlyList<RegionSurface> Marked => _marked ??= regionsPath is null ? [] : part.FindRegionSurfaces(regionsPath);

    /// <summary>The regions, with the whole face for the one that a pressure pushes on. Finding that takes a while on a large part.</summary>
    private IEnumerable<SurfaceRegion> WithWhole(string name) => Regions.Zip(Marked, (region, marked) =>
    {
        if (region.Name != name)
            return region;
        if (!_whole.TryGetValue(name, out var whole))
            _whole[name] = whole = [.. region.Patches.Zip(part.FindWholeAreas(marked, new Triangles(Surface), Deadline), (it, area) => it with { AreaMm2 = area })];
        return region with { Whole = whole };
    });

    /// <summary>Where a stress could keep growing with smaller voxels, for any load.</summary>
    public SharpPlaces Sharp(Requirements requirements) => _sharp ??= new SharpPlaces(
        _solid!.Value.Fine, _solid.Value.OriginMm, Surface,
        (requirements.Supports ?? []).Select(it => new HeldSurface(
            Region(it.Region), it.Fixed.Contains(Axis.X), it.Fixed.Contains(Axis.Y), it.Fixed.Contains(Axis.Z))),
        Deadline);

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
        var (fine, coarse, origin) = _solid ??= FindSolid(Deadline);
        var (reader, problem) = Solve(fine);
        var (rough, notCompared) = (default(StressReader), default(string));
        try
        {
            (rough, _) = Solve(coarse);
        }
        catch (SolverException error)
        {
            // Such as a region that is too small for the larger voxels. The answer itself is still worth showing.
            notCompared = error.Message;
        }
        Keep(requirements, loadName, reader, rough);
        var total = new Vector3(
            (float)problem.Forces.Sum(it => it.XN), (float)problem.Forces.Sum(it => it.YN), (float)problem.Forces.Sum(it => it.ZN));
        return new SolvedLoad(
            reader, rough, notCompared, $"{Solver.Name} {Solver.Version}", total.Length(),
            problem.Forces.Sum(it => Math.Sqrt(it.XN * it.XN + it.YN * it.YN + it.ZN * it.ZN)));

        (StressReader, StressProblem) Solve(VoxelGrid grid)
        {
            var it = Create(requirements, loadName, material, grid, origin);
            return (new StressReader(grid, origin, Solver.Solve(it, new SolverOptions(MostBytes: BytesLeft()), cancel: Deadline)), it);
        }
    }

    /// <summary>Reads the stress on the whole surface for showing. A failure here leaves only the picture out.</summary>
    private void Keep(Requirements requirements, string loadName, StressReader fine, StressReader? coarse)
    {
        if (limits is not null && limits.Time > TimeSpan.Zero && _started.Elapsed > limits.Time * PictureTimeShare)
            return;
        try
        {
            var sharp = Sharp(requirements);
            var surface = Surface;
            _fields[loadName] = StressField.Of(
                fine.Read(surface, Deadline), coarse?.Read(surface, Deadline), i => sharp.IsSharp(surface[i].MiddleMm));
        }
        catch (Exception error) when (error is not OperationCanceledException and not OutOfMemoryException)
        {
            // It is only a picture, so it never stops a check. The checks say what went wrong, and there is nothing to colour.
        }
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

    /// <summary>The forces and supports of a load, on the part in its own voxels or on a coarser one.</summary>
    public StressProblem Create(
        Requirements requirements, string loadName, ElasticMaterial material, VoxelGrid? on = null, Vector3 originMm = default)
    {
        var load = requirements.Loads?.FirstOrDefault(it => it.Name == loadName)
            ?? throw new SolverException($"requirements.yaml has no load called \"{loadName}\".");
        var force = load.ForceN is { Count: 3 } it ? new Triple(it[0], it[1], it[2]) : (Triple?)null;
        if (force is null == load.PressureMpa is null)
            throw new SolverException($"The load \"{loadName}\" needs either a force in x, y and z, or a pressure.");
        if (on is null)
            (on, _, originMm) = _solid ??= FindSolid(Deadline);
        return LoadCase.Create(
            on, originMm, material, load.PressureMpa is null ? Regions : [.. WithWhole(load.Region)],
            [.. (requirements.Supports ?? []).Select(support => new RegionSupport(
                support.Region, support.Fixed.Contains(Axis.X), support.Fixed.Contains(Axis.Y), support.Fixed.Contains(Axis.Z)))],
            new RegionLoad(load.Name, load.Region, force, load.PressureMpa));
    }

    private (VoxelGrid, VoxelGrid, Vector3) FindSolid(CancellationToken cancel)
    {
        var cubes = part.FindSolid(BytesLeft() ?? long.MaxValue, cancel);
        var grid = new VoxelGrid(cubes.CountX, cubes.CountY, cubes.CountZ, part.VoxelSizeMm, cubes.Fill);
        grid.ClearSpecks(MostSpecks, cancel);
        var coarser = grid.Coarser();
        coarser.ClearSpecks(MostSpecks, cancel);
        return (grid, coarser, cubes.OriginMm);
    }

    private static SurfacePatch[] Patches(IReadOnlyList<(Vector3 MiddleMm, Vector3 AreaMm2)> found) =>
        [.. found.Select(it => new SurfacePatch(it.MiddleMm, it.AreaMm2))];

    /// <summary>The surface again as the geometry code knows it, without a copy.</summary>
    private sealed class Triangles(IReadOnlyList<SurfacePatch> patches) : IReadOnlyList<(Vector3 MiddleMm, Vector3 AreaMm2)>
    {
        public int Count => patches.Count;
        public (Vector3 MiddleMm, Vector3 AreaMm2) this[int index] => (patches[index].MiddleMm, patches[index].AreaMm2);
        public IEnumerator<(Vector3 MiddleMm, Vector3 AreaMm2)> GetEnumerator() => patches.Select(it => (it.MiddleMm, it.AreaMm2)).GetEnumerator();
        System.Collections.IEnumerator System.Collections.IEnumerable.GetEnumerator() => GetEnumerator();
    }
}
