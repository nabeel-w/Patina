using System.Diagnostics;
using System.Numerics;
using Patina.Checks;
using Patina.Checks.Materials;
using Patina.Geometry;
using Patina.Protocol;
using Patina.Solver;

namespace Patina.Worker;

/// <summary>What all runs together are allowed.</summary>
/// <param name="Time">From when the simulation is made.</param>
/// <param name="MemoryMb">For the whole process.</param>
internal sealed record SimulationLimits(TimeSpan Time, double MemoryMb);

/// <summary>One solved load.</summary>
/// <param name="Fine">On the voxels of the simulation, which can be larger than the part's own: <see cref="Simulation.VoxelSizeMm"/>.</param>
/// <param name="Coarse">On voxels twice the size, to see how much the answer depends on them. Null if that failed.</param>
/// <param name="NotCompared">Why it failed.</param>
/// <param name="ForceN">The total force of the load. Zero for a pressure that pushes on all sides.</param>
/// <param name="PushesN">The sizes of all its forces, added up.</param>
/// <param name="Warmth">What the part's temperatures added, or null if the load leaves them out.</param>
internal sealed record SolvedLoad(StressReader Fine, StressReader? Coarse, string? NotCompared, string Solver, double ForceN, double PushesN, SimulatedWarmth? Warmth);

/// <summary>The shape in which a part shakes or buckles first.</summary>
/// <param name="Found">Its frequency in Hz, or how many times the load can grow, with the place where the part moves most.</param>
internal sealed record SolvedShape(TwoSizes Found, string Solver);

/// <summary>What a load that counts the temperatures of the heat list needs to know about the material.</summary>
/// <param name="WattsPerMK">How well it conducts heat.</param>
/// <param name="ExpansionPerK">How much longer it gets for each kelvin, as a share. The same as <paramref name="Expansion"/>.</param>
internal sealed record WarmedMaterial(string Name, double WattsPerMK, double ExpansionPerK, SourcedValue Expansion);

/// <summary>The solved heat of requirements.yaml.</summary>
/// <param name="Fine">On the voxels of the simulation, which can be larger than the part's own: <see cref="Simulation.VoxelSizeMm"/>.</param>
/// <param name="Coarse">On voxels twice the size, to see how much the answer depends on them. Null if that failed.</param>
/// <param name="NotCompared">Why it failed.</param>
/// <param name="ReferenceCelsius">The coldest temperature that the file gives, of a region or a fluid. Rises count from here.</param>
internal sealed record SolvedHeat(TemperatureReader Fine, TemperatureReader? Coarse, string? NotCompared, string Solver, double ReferenceCelsius);

/// <summary>
/// Solves the loads of requirements.yaml on a part. It cuts the part into voxels once, and solves a load once for all the
/// requirements that ask for it one after another. A <see cref="SolverException"/> says nothing about the design.
/// </summary>
/// <param name="regionsPath">The regions that the model saved, or null if it marks none.</param>
/// <param name="folder">Where <see cref="SaveFields"/> puts the stress and the movement of each load, or null to save none.</param>
/// <param name="largestVoxelMm">
/// For a part that was built again with smaller voxels because another check needed them. The simulation then joins them into voxels
/// of up to this size, if every wall and gap has enough of those (decision 69). Null uses the part's own.
/// </param>
internal sealed class Simulation(ISolidPart part, string? regionsPath, SimulationLimits? limits = null, string? folder = null, double? largestVoxelMm = null) : IDisposable
{
    // Specks that rounding leaves, as a share of the part's voxels. More than this may be a real loose piece.
    private const double MostSpecks = 0.001;

    // Of the memory that is left. The rest is for reading the results.
    private const double MemoryShare = 0.7;

    private static readonly VoxelStressSolver Solver = new();
    private static readonly VoxelHeatSolver HeatSolver = new();
    private static readonly VoxelVibrationSolver VibrationSolver = new();
    private static readonly VoxelBucklingSolver BucklingSolver = new();

    private readonly CancellationTokenSource _deadline = limits is null ? new() : new(limits.Time > TimeSpan.Zero ? limits.Time : TimeSpan.Zero);
    private (string Load, SolvedLoad? Solved, SolverException? Failed)? _last;
    private (StressReader Of, StressPeak? Peak)? _highest;
    private (VoxelGrid Fine, VoxelGrid Coarse, Vector3 OriginMm)? _solid;
    private SharpPlaces? _sharp;
    private IReadOnlyList<SurfaceRegion>? _regions;
    private IReadOnlyList<RegionSurface>? _marked;
    private readonly Dictionary<string, SurfacePatch[]> _whole = [];
    private IReadOnlyList<SurfacePatch>? _surface;
    private (string? Why, bool IsKnown) _tooFine;
    private float? _voxelMm;
    private float? _shakingVoxelMm;
    private readonly Dictionary<string, StressField> _fields = new(StringComparer.Ordinal);
    private readonly SortedDictionary<string, SimulationRun> _runs = new(StringComparer.Ordinal);
    private (SolvedHeat? Solved, SolverException? Failed)? _heat;
    private readonly Stopwatch _started = Stopwatch.StartNew();

    // Of the time limit. After this much, the stress isn't read for showing, so that the checks keep the time left.
    private const double PictureTimeShare = 0.6;

    /// <summary>
    /// The stress on every triangle of the surface, for each load that was solved, for an interface to colour. Missing for a
    /// load whose stress couldn't be read.
    /// </summary>
    public IReadOnlyDictionary<string, StressField> Fields => _fields;

    /// <summary>The temperature on every triangle of the surface, for an interface to colour. Null if the heat wasn't read.</summary>
    public TemperatureField? Temperatures { get; private set; }

    /// <summary>How the heat was solved, or why it wasn't. Null if nothing asked for it.</summary>
    public HeatSimulation? Heat { get; private set; }

    /// <summary>How each load was solved, or why it wasn't, by name. The paths are file names in the folder given.</summary>
    public IReadOnlyCollection<SimulationRun> Runs => _runs.Values;

    /// <summary>Whether it looked for how the held part shakes.</summary>
    public bool HasShaken { get; private set; }

    /// <summary>Everything here stops with an <see cref="OperationCanceledException"/> when this does.</summary>
    public CancellationToken Deadline => _deadline.Token;

    /// <summary>The voxels of the simulation, which it also compares with voxels twice the size. The part's own until it has chosen.</summary>
    public float VoxelSizeMm => _voxelMm ?? part.VoxelSizeMm;

    /// <summary>Why the voxels are too large for this part, or null if they aren't.</summary>
    public string? TooFine
    {
        get
        {
            _voxelMm ??= ChooseVoxels(SimulationChecks.LeastVoxelsAcross);
            if (!_tooFine.IsKnown)
                _tooFine = (TooFineFor(VoxelSizeMm, SimulationChecks.LeastVoxelsAcross), true);
            return _tooFine.Why;
        }
    }

    /// <summary>
    /// The voxels for how the part shakes, which needs more of them through a wall. Loads and heat keep the larger ones, or this could take the time
    /// of a check that can pass. Buckling keeps them too, because it can't pass or fail yet.
    /// </summary>
    public float ShakingVoxelSizeMm => _shakingVoxelMm ?? VoxelSizeMm;

    /// <summary>
    /// The part's own voxels, or the largest that they can be joined into. It looks only at the part and never at the time or the memory that
    /// is left, so that the same part is simulated in the same way on every computer.
    /// </summary>
    private float ChooseVoxels(double across)
    {
        var size = part.VoxelSizeMm;
        // Single precision can leave 0.2 mm a hair above 0.2.
        while (size * 2 <= largestVoxelMm * (1 + 1e-5))
            size *= 2;
        while (size > part.VoxelSizeMm && TooFineFor(size, across) is not null)
            size /= 2;
        return size;
    }

    private string? TooFineFor(float voxelMm, double across) => SimulationChecks.TooFine(
        RequirementChecks.Places(part.FindThinWalls(SimulationChecks.WallsToFind(voxelMm, across, part.VoxelSizeMm), Deadline)),
        RequirementChecks.Places(part.FindNarrowGaps(SimulationChecks.GapsToFind(voxelMm), Deadline)));

    /// <summary>The whole surface of the part.</summary>
    public IReadOnlyList<SurfacePatch> Surface => _surface ??= Patches(part.FindSurface());

    public SurfaceRegion Region(string name) => Regions.FirstOrDefault(it => it.Name == name)
        ?? throw new SolverException($"The model doesn't mark the region {name}.");

    private IReadOnlyList<SurfaceRegion> Regions => _regions ??= [.. Marked.Select(it => new SurfaceRegion(it.Name, Patches(it.Patches)))];

    private IReadOnlyList<RegionSurface> Marked => _marked ??= regionsPath is null ? [] : part.FindRegionSurfaces(regionsPath);

    /// <summary>
    /// The regions, with the whole face for those that a pressure pushes on or a fluid flows past. Finding that takes a while on a
    /// large part.
    /// </summary>
    private IEnumerable<SurfaceRegion> WithWhole(params string[] names) => Regions.Zip(Marked, (region, marked) =>
        names.Contains(region.Name) ? region with { Whole = Whole(region, marked) } : region);

    private SurfacePatch[] Whole(SurfaceRegion region, RegionSurface marked) => _whole.TryGetValue(region.Name, out var found) ? found
        : _whole[region.Name] = [.. region.Patches.Zip(part.FindWholeAreas(marked, new Triangles(Surface), Deadline), (it, area) => it with { AreaMm2 = area })];

    /// <summary>
    /// The area of a region, up to the edges of the faces it is on. Null if it isn't marked, or if there is no time left to
    /// measure it.
    /// </summary>
    public double? WholeAreaMm2(string name)
    {
        // Reading the surface for the first time can't be stopped half way, and what is left of the time is for saving the part.
        if (Deadline.IsCancellationRequested && !_whole.ContainsKey(name))
            return null;
        try
        {
            return Regions.Zip(Marked).Where(it => it.First.Name == name)
                .Select(it => (double?)Whole(it.First, it.Second).Sum(patch => (double)patch.AreaMm2.Length())).FirstOrDefault();
        }
        catch (OperationCanceledException) when (Deadline.IsCancellationRequested)
        {
            return null;
        }
    }

    /// <summary>Where a stress could keep growing with smaller voxels, for any load.</summary>
    public SharpPlaces Sharp(Requirements requirements) => _sharp ??= new SharpPlaces(
        _solid!.Value.Fine, _solid.Value.OriginMm, Surface,
        (requirements.Supports ?? []).Select(it => new HeldSurface(
            Region(it.Region), it.Fixed.Contains(Axis.X), it.Fixed.Contains(Axis.Y), it.Fixed.Contains(Axis.Z))),
        Deadline);

    public void Dispose() => _deadline.Dispose();

    /// <param name="warmed">For a load that says at which temperature the part has no stress. Null for any other.</param>
    public SolvedLoad Solve(Requirements requirements, string loadName, ElasticMaterial material, WarmedMaterial? warmed = null)
    {
        if (_last?.Load != loadName)
        {
            SaveFields();
            _last = null; // So that its memory can be freed first.
            _highest = null;
            try
            {
                _last = (loadName, SolveNew(requirements, loadName, material, warmed), null);
            }
            catch (SolverException error)
            {
                _last = (loadName, null, error);
                _runs.TryAdd(loadName, Run(loadName) with { Error = error.Message });
            }
            catch (OperationCanceledException) when (Deadline.IsCancellationRequested)
            {
                _runs.TryAdd(loadName, Run(loadName) with { Error = OutOfTime });
                throw;
            }
        }
        return _last.Value.Solved ?? throw _last.Value.Failed!;
    }

    private SolvedLoad SolveNew(Requirements requirements, string loadName, ElasticMaterial material, WarmedMaterial? warmed)
    {
        Deadline.ThrowIfCancellationRequested();
        var heat = warmed is null ? null : HeatFor(warmed);
        var (fine, coarse, origin) = _solid ??= FindSolid(Deadline);
        var (reader, problem, solution) = Solve(fine);
        var (rough, notCompared) = (default(StressReader), default(string));
        try
        {
            (rough, _, _) = Solve(coarse);
        }
        catch (SolverException error)
        {
            // Such as a region that is too small for the larger voxels. The answer itself is still worth showing.
            notCompared = error.Message;
        }
        // Buckling can need a load again after others were solved. What was recorded and saved for it then stays.
        var isNew = _runs.TryAdd(loadName, Run(loadName) with
        {
            ComparedWithMm = rough is null ? null : RequirementChecks.Rounded((float)coarse.SizeMm),
            Elements = solution.Elements,
            Steps = solution.Iterations,
            Unbalanced = solution.Unbalanced,
        });
        var warmth = warmed is null ? null : new SimulatedWarmth(
            StressFree(), warmed.Name, warmed.Expansion, heat!.Solver,
            material.YoungsModulusMPa * warmed.ExpansionPerK * heat.Fine.Solution.FurthestFromK(StressFree()));
        if (isNew)
            Keep(requirements, loadName, reader, rough, notCompared, warmth);
        var total = new Vector3(
            (float)problem.Forces.Sum(it => it.XN), (float)problem.Forces.Sum(it => it.YN), (float)problem.Forces.Sum(it => it.ZN));
        return new SolvedLoad(
            reader, rough, notCompared, $"{Solver.Name} {Solver.Version}", total.Length(),
            problem.Forces.Sum(it => Math.Sqrt(it.XN * it.XN + it.YN * it.YN + it.ZN * it.ZN)), warmth);

        double StressFree() => Load(requirements, loadName).StressFreeCelsius
            ?? throw new SolverException($"The load \"{loadName}\" doesn't say at which temperature the part has no stress.");

        // First, because it is the same for every load, and has to be there at both sizes.
        SolvedHeat HeatFor(WarmedMaterial it)
        {
            try
            {
                return SolveHeat(requirements, it.WattsPerMK);
            }
            catch (SolverException error)
            {
                throw new SolverException($"The part's temperatures have no answer, and this load needs them. {error.Message}", error.Trouble);
            }
        }

        // On the same voxels as the stress.
        Warming WarmingOn(VoxelGrid grid) => new(
            (ReferenceEquals(grid, fine) ? heat!.Fine : heat!.Coarse)?.Solution ?? throw new SolverException($"There are no temperatures for them: {heat.NotCompared}"),
            warmed!.ExpansionPerK, StressFree());

        (StressReader, StressProblem, StressSolution) Solve(VoxelGrid grid)
        {
            var it = Create(requirements, loadName, material, grid, origin, warmed is null ? null : WarmingOn(grid));
            var solved = Solver.Solve(it, Options(), cancel: Deadline);
            return (new StressReader(grid, origin, solved), it, solved);
        }
    }

    /// <summary>The highest stress on the whole surface, sharp places included. Null if it couldn't be read anywhere.</summary>
    public StressPeak? HighestStress(SolvedLoad solved)
    {
        if (_highest?.Of != solved.Fine)
            _highest = (solved.Fine, solved.Fine.Peak(Surface, Deadline));
        return _highest.Value.Peak;
    }

    public string OutOfTime =>
        $"The simulation was stopped to stay within the time limit. {(ChosenByPatina ? Advice("Raise time_seconds") : "Use larger voxels, or raise time_seconds in patina.yaml.")}";

    private bool ChosenByPatina => largestVoxelMm is not null;

    // Larger voxels than these wouldn't help, because Patina would choose the same again.
    private string Advice(string raise) => largestVoxelMm < LargestChosenMm
        ? $"{raise} in patina.yaml, or start with {LargestChosenMm} mm voxels."
        : $"{raise} in patina.yaml, or make the part smaller.";

    // The same as FINE_VOXEL_MM in packages/requirements, above which the core never chooses.
    private const double LargestChosenMm = 0.25;

    private SolverOptions Options() => ChosenByPatina
        ? new(MostBytes: BytesLeft()) { MemoryAdvice = Advice("Allow more memory") }
        : new(MostBytes: BytesLeft());

    private SimulationRun Run(string loadName) => new()
    {
        Load = loadName,
        Solver = $"{Solver.Name} {Solver.Version}",
        VoxelSizeMm = RequirementChecks.Rounded(VoxelSizeMm),
    };

    /// <summary>
    /// Reads the stress on the whole surface for showing, and where it and the movement are highest. A failure here leaves only
    /// that out.
    /// </summary>
    private void Keep(Requirements requirements, string loadName, StressReader fine, StressReader? coarse, string? notCompared, SimulatedWarmth? warmth)
    {
        if (IsLate)
            return;
        try
        {
            var sharp = Sharp(requirements);
            var surface = Surface;
            var stress = fine.Read(surface, Deadline);
            var rough = coarse?.Read(surface, Deadline);
            _highest = (fine, StressReader.Peak(surface, stress));
            _fields[loadName] = StressField.Of(stress, rough, i => sharp.IsSharp(surface[i].MiddleMm));
            var moved = fine.Movement();
            var movedMm = coarse is null
                ? new TwoSizes(moved.Mm, null, moved.AtMm, 0, notCompared)
                : TwoSizes.Compare(moved.Mm, coarse.Movement().Mm, moved.AtMm, [moved.Mm], [coarse.MovementAt(moved.AtMm) ?? double.NaN]);
            var peak = RequirementChecks.Peak(surface, stress, rough, notCompared, sharp);
            // An agent sees these numbers even when no requirement asks for them, so it gets the doubts of the checks too.
            var on = new SimulatedLoad(loadName, _runs[loadName].VoxelSizeMm, _runs[loadName].Solver) { Warmth = warmth };
            var stressDoubt = SimulationChecks.StressDoubt(on, peak, out var hasStress);
            var movementDoubt = SimulationChecks.MovementDoubt(on, movedMm, out var hasMovement);
            string[] doubts = [
                .. stressDoubt is null ? [] : new[] { $"Highest stress: {stressDoubt}" },
                .. movementDoubt is null ? [] : new[] { $"Largest movement: {movementDoubt}" },
                .. warmth is null ? [] : new[] { SimulationChecks.WarmthDoubt }];
            _runs[loadName] = _runs[loadName] with
            {
                StressMpa = hasStress ? Place(peak.MPa.Fine, peak.MPa.PositionMm) : null,
                MovementMm = hasMovement ? Place(moved.Mm, moved.AtMm) : null,
                Doubts = doubts.Length == 0 ? null : doubts,
            };
        }
        catch (Exception error) when (error is not OperationCanceledException and not OutOfMemoryException)
        {
            // It is only a picture, so it never stops a check. The checks say what went wrong, and there is nothing to colour.
        }
    }

    // Extras stop here, so that the checks keep the time left.
    private bool IsLate => limits is not null && limits.Time > TimeSpan.Zero && _started.Elapsed > limits.Time * PictureTimeShare;

    // Of the memory limit. Above this, the process could be stopped, and every result lost.
    private const double MostMemoryShare = 0.8;

    // What AtCorners needs before its first value.
    private const int BytesPerCorner = 6 * sizeof(float);

    // The stress and the movement in the file's grids.
    private const int BytesPerValue = 4 * sizeof(float);

    // Of the time limit, for one file. With joined voxels it can hold 64 values for each that was solved, and the next load needs the time more.
    private const double FileTimeShare = 0.05;

    // Often enough for the time and the memory to stay close to what was last seen.
    private const int CornersPerLook = 16_384;

    /// <summary>
    /// Saves the part with the stress and the movement of the load solved last. Call this when its checks are done: the file is
    /// only an extra, so it is left out if the time or the memory gets short, or if anything goes wrong.
    /// </summary>
    public void SaveFields()
    {
        if (folder is null || _last is not (var loadName, { } solved, _) || _runs[loadName].VdbPath is not null || IsLate)
            return;
        try
        {
            GC.Collect(GC.MaxGeneration, GCCollectionMode.Aggressive, blocking: true, compacting: true);
            using var process = Process.GetCurrentProcess();
            var along = VoxelsAlong(VoxelSizeMm);
            if (!HasRoom(process, solved.Fine.Corners * (BytesPerCorner + ((long)along * along * along * BytesPerValue))))
                return;
            var name = $"simulation-{_runs.Values.Count(it => it.VdbPath is not null) + 1}.vdb";
            part.SaveWithFields(Path.Combine(folder, name), Values(process, along));
            _runs[loadName] = _runs[loadName] with { VdbPath = name };
        }
        catch (Exception)
        {
            // The checks have their answers already.
        }

        IEnumerable<FieldValue> Values(Process process, int along)
        {
            // The file has the part's own voxels, so with larger ones in the simulation each value goes to all that are nearest to it.
            var (index, all, started) = (0L, (long)solved.Fine.Corners * along * along * along, _started.Elapsed);
            foreach (var it in solved.Fine.AtCorners())
                for (var z = 0; z < along; z++)
                    for (var y = 0; y < along; y++)
                        for (var x = 0; x < along; x++)
                        {
                            if (index++ % CornersPerLook == 0 && (IsLate || Deadline.IsCancellationRequested || !HasRoom(process, 0) || TakesTooLong((double)index / all, _started.Elapsed - started)))
                                throw new SolverException("There isn't enough time or memory left to save the stress.");
                            yield return new FieldValue(it.AtMm + (new Vector3(x - (along / 2), y - (along / 2), z - (along / 2)) * part.VoxelSizeMm), it.VonMisesMPa, it.MovedMm);
                        }
        }
    }

    // From how far it has come, so that it doesn't stop only when the time is gone.
    private bool TakesTooLong(double share, TimeSpan soFar) =>
        limits is not null && share > 0.01 && VoxelSizeMm > part.VoxelSizeMm && soFar / share > limits.Time * FileTimeShare;

    private bool HasRoom(Process process, long bytes) =>
        limits is null || ProcessMemory.Used(process) + bytes < limits.MemoryMb * 1e6 * MostMemoryShare;

    /// <summary>With the nearest region, because coordinates alone mean little to a language model.</summary>
    private SimulatedPlace Place(double value, Vector3 atMm)
    {
        var (nearest, best) = (default(string), float.MaxValue);
        foreach (var region in Regions)
            foreach (var patch in region.Patches)
                if (Vector3.Distance(patch.MiddleMm, atMm) is var away && away < best)
                    (nearest, best) = (region.Name, away);
        return new SimulatedPlace
        {
            Value = value,
            AtMm = new Point { X = atMm.X, Y = atMm.Y, Z = atMm.Z },
            Region = nearest,
            RegionMm = nearest is null ? null : best,
        };
    }

    internal long? BytesLeft()
    {
        if (limits is null)
            return null;
        // Otherwise what the last load used still counts.
        GC.Collect(GC.MaxGeneration, GCCollectionMode.Aggressive, blocking: true, compacting: true);
        using var process = Process.GetCurrentProcess();
        return (long)Math.Max(1, (limits.MemoryMb * 1e6 - ProcessMemory.Used(process)) * MemoryShare);
    }

    /// <summary>
    /// Solves the heat of requirements.yaml once, for every requirement that asks about it and every load that needs it. Throws <see cref="SolverException"/>
    /// if it has no answer.
    /// </summary>
    /// <param name="conductivity">Of the material, in W/(m K).</param>
    public SolvedHeat SolveHeat(Requirements requirements, double conductivity)
    {
        if (_heat is null)
        {
            // What a load left behind is no longer needed, and the heat needs the memory.
            SaveFields();
            _last = null;
            _highest = null;
            try
            {
                _heat = (SolveHeatNew(requirements, conductivity), null);
            }
            catch (SolverException error)
            {
                _heat = (null, error);
                Heat = HeatRun() with { Error = error.Message };
            }
            catch (OperationCanceledException) when (Deadline.IsCancellationRequested)
            {
                Heat = HeatRun() with { Error = OutOfTime };
                throw;
            }
        }
        return _heat.Value.Solved ?? throw _heat.Value.Failed!;
    }

    private SolvedHeat SolveHeatNew(Requirements requirements, double conductivity)
    {
        Deadline.ThrowIfCancellationRequested();
        var heat = requirements.Heat is { Count: > 0 } given
            ? given
            : throw new SolverException("requirements.yaml doesn't say where heat goes in and out.");
        var reference = heat.SelectMany(it => new[] { it.Celsius, it.Convection?.FluidCelsius }).OfType<double>().DefaultIfEmpty(double.NaN).Min();
        if (!double.IsFinite(reference))
            throw new SolverException("Nothing in requirements.yaml sets the part's temperature. Give a region a temperature, or cool one with convection.");
        var (fine, coarse, origin) = _solid ??= FindSolid(Deadline);
        var entries = heat.Select(it => new RegionHeat(
            it.Region, it.Celsius, it.Watts, it.Convection is { } convection ? new Patina.Solver.Convection(convection.WattsPerM2K, convection.FluidCelsius) : null)).ToList();
        var regions = WithWhole([.. heat.Where(it => it.Convection is not null).Select(it => it.Region)]).ToList();
        var (reader, solution) = Solve(fine);
        var (rough, notCompared) = (default(TemperatureReader), default(string));
        try
        {
            (rough, _) = Solve(coarse);
        }
        catch (SolverException error)
        {
            notCompared = error.Message;
        }
        Heat = HeatRun() with
        {
            ComparedWithMm = rough is null ? null : RequirementChecks.Rounded((float)coarse.SizeMm),
            Elements = solution.Elements,
            Steps = solution.Iterations,
            Unbalanced = solution.Unbalanced,
        };
        var solved = new SolvedHeat(reader, rough, notCompared, $"{HeatSolver.Name} {HeatSolver.Version}", reference);
        KeepHeat(solved);
        return solved;

        (TemperatureReader, HeatSolution) Solve(VoxelGrid grid)
        {
            var problem = HeatCase.Create(grid, origin, conductivity, regions, entries);
            var it = HeatSolver.Solve(problem, Options(), cancel: Deadline);
            return (new TemperatureReader(grid, origin, it), it);
        }
    }

    private HeatSimulation HeatRun() => new()
    {
        Solver = $"{HeatSolver.Name} {HeatSolver.Version}",
        VoxelSizeMm = RequirementChecks.Rounded(VoxelSizeMm),
    };

    /// <summary>Reads the temperature on the whole surface for showing, and where it is highest. A failure leaves only that out.</summary>
    private void KeepHeat(SolvedHeat solved)
    {
        if (IsLate)
            return;
        try
        {
            var surface = Surface;
            var fine = solved.Fine.Read(surface, Deadline);
            var coarse = solved.Coarse?.Read(surface, Deadline);
            Temperatures = TemperatureField.Of(fine, coarse, solved.ReferenceCelsius);
            var hottest = RequirementChecks.Hottest(surface, fine, coarse, solved);
            var on = new SimulatedHeat(Heat!.VoxelSizeMm, Heat.Solver);
            var doubt = SimulationChecks.TemperatureDoubt(on, hottest, out var usable);
            Heat = Heat with
            {
                HottestCelsius = usable ? Place(hottest.Celsius, hottest.RiseK.PositionMm) : null,
                // A load can bring the heat here too, without a max_temperature that says this.
                Doubts = [.. doubt is null ? [] : new[] { $"Highest temperature: {doubt}" }, .. usable ? new[] { SimulationChecks.HeatDoubt } : []],
            };
        }
        catch (Exception error) when (error is not OperationCanceledException and not OutOfMemoryException)
        {
            // It is only a picture, so it never stops a check.
        }
    }

    /// <summary>
    /// The lowest frequency at which the held part shakes by itself, in Hz. Throws <see cref="SolverException"/> if there is no answer. Only one
    /// requirement can ask for it, so nothing is kept.
    /// </summary>
    public SolvedShape SolveVibration(Requirements requirements, ElasticMaterial material, double densityKgPerMm3)
    {
        Deadline.ThrowIfCancellationRequested();
        HasShaken = true;
        // What a load left behind is no longer needed, and this needs the memory.
        SaveFields();
        _last = null;
        _highest = null;
        _shakingVoxelMm ??= ChooseVoxels(SimulationChecks.LeastVoxelsToShake);
        var (fine, coarse, origin) = _shakingVoxelMm < VoxelSizeMm ? FindSolid(ShakingVoxelSizeMm, Deadline) : _solid ??= FindSolid(Deadline);
        var supports = Supports(requirements);
        RegionMass[] carried = [.. (requirements.Carries ?? []).Select(it => new RegionMass(it.Region, it.Kg, new Triple(it.OffsetMm.X, it.OffsetMm.Y, it.OffsetMm.Z)))];
        return Both($"{VibrationSolver.Name} {VibrationSolver.Version}", origin, isFine =>
        {
            var problem = Patina.Solver.CarriedMass.Create(isFine ? fine : coarse, origin, material, densityKgPerMm3, Regions, supports, carried);
            var it = VibrationSolver.Solve(problem, Options(), cancel: Deadline);
            return (it.FrequencyHz, it.MostMovingMm);
        });
    }

    /// <summary>How many times a load can grow before the part buckles, from its stress. Throws <see cref="SolverException"/> if there is no answer.</summary>
    public SolvedShape SolveBuckling(Requirements requirements, string loadName, ElasticMaterial material)
    {
        var solved = Solve(requirements, loadName, material);
        var (fine, coarse, origin) = _solid!.Value;
        return Both($"{BucklingSolver.Name} {BucklingSolver.Version}", origin, isFine =>
        {
            var loaded = (isFine ? solved.Fine : solved.Coarse)?.Solution ?? throw new SolverException(solved.NotCompared ?? "They gave no stress.");
            var problem = Create(requirements, loadName, material, isFine ? fine : coarse, origin);
            var it = BucklingSolver.Solve(problem, loaded, Options(), cancel: Deadline);
            return (Math.Min(it.Times, SimulationChecks.MostTimes), it.MostMovingMm);
        });
    }

    private static SolvedShape Both(string solver, Vector3 originMm, Func<bool, (double Value, Vector3 AtMm)> solve)
    {
        var (value, at) = solve(true);
        try
        {
            var rough = solve(false).Value;
            return new(new TwoSizes(value, rough, originMm + at, Math.Abs(value - rough) / value), solver);
        }
        catch (SolverException error)
        {
            // Such as a region that is too small for the larger voxels. The answer itself is still worth showing.
            return new(new TwoSizes(value, null, originMm + at, 0, error.Message), solver);
        }
    }

    private static RegionSupport[] Supports(Requirements requirements) => [.. (requirements.Supports ?? []).Select(support => new RegionSupport(
        support.Region, support.Fixed.Contains(Axis.X), support.Fixed.Contains(Axis.Y), support.Fixed.Contains(Axis.Z)))];

    private static Load Load(Requirements requirements, string name) => requirements.Loads?.FirstOrDefault(it => it.Name == name)
        ?? throw new SolverException($"requirements.yaml has no load called \"{name}\".");

    /// <summary>The forces, supports and temperatures of a load, on the voxels of the simulation or on a coarser grid.</summary>
    /// <param name="warming">For a load that counts the temperatures, and only for one.</param>
    public StressProblem Create(
        Requirements requirements, string loadName, ElasticMaterial material, VoxelGrid? on = null, Vector3 originMm = default, Warming? warming = null)
    {
        var load = Load(requirements, loadName);
        // Otherwise the answer would be to another question, and could pass.
        if (load.StressFreeCelsius is null != warming is null)
            throw new SolverException($"The load \"{loadName}\" has to be solved {(warming is null ? "with" : "without")} the part's temperatures.");
        var force = load.ForceN is { Count: 3 } it ? new Triple(it[0], it[1], it[2]) : (Triple?)null;
        var isWarmthAlone = warming is not null && load is { Region: null, ForceN: null, PressureMpa: null };
        if (!isWarmthAlone && (force is null == load.PressureMpa is null || load.Region is null))
            throw new SolverException($"The load \"{loadName}\" needs a region, and either a force in x, y and z, or a pressure.");
        if (on is null)
            (on, _, originMm) = _solid ??= FindSolid(Deadline);
        return LoadCase.Create(
            on, originMm, material, load.PressureMpa is null ? Regions : [.. WithWhole(load.Region!)],
            Supports(requirements),
            isWarmthAlone ? null : new RegionLoad(load.Name, load.Region!, force, load.PressureMpa)) with
        { Warming = warming };
    }

    /// <summary>How many of the part's voxels are along one of the simulation.</summary>
    private int VoxelsAlong(float voxelMm) => (int)MathF.Round(voxelMm / part.VoxelSizeMm);

    private (VoxelGrid, VoxelGrid, Vector3) FindSolid(CancellationToken cancel)
    {
        _voxelMm ??= ChooseVoxels(SimulationChecks.LeastVoxelsAcross);
        return FindSolid(VoxelSizeMm, cancel);
    }

    private (VoxelGrid, VoxelGrid, Vector3) FindSolid(float voxelMm, CancellationToken cancel)
    {
        SolidCubes cubes;
        try
        {
            cubes = part.FindSolid(BytesLeft() ?? long.MaxValue, cancel, VoxelsAlong(voxelMm));
        }
        catch (TooManyVoxelsException) when (ChosenByPatina)
        {
            throw new SolverException($"The part is too large to simulate in the memory that is left. {Advice("Allow more memory")}", SolverTrouble.Memory);
        }
        var grid = new VoxelGrid(cubes.CountX, cubes.CountY, cubes.CountZ, voxelMm, cubes.Fill);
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
