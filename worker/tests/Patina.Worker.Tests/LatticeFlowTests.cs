using System.Numerics;
using Patina.Checks;
using Patina.Geometry;
using Patina.Protocol;
using Patina.Sdk;
using Patina.Solver;
using PicoGK;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>
/// The flow through a gyroid from the finished part (#80): the repeat that Patina finds on it, and the pressure drop that follows, against the
/// function that draws it. The limit of 5% is from docs/decisions.md, row 61, and was set before the first result. Never raise it.
/// </summary>
[Collection(typeof(UsesPicoGKDirectly))]
public sealed class LatticeFlowTests(ITestOutputHelper output) : IDisposable
{
    private const double Limit = 0.05;

    private readonly string _folder = Directory.CreateTempSubdirectory("patina-test-").FullName;

    public void Dispose() => TemporaryFolder.Delete(_folder);

    [Theory]
    [InlineData(8, 0.9f, 0.25f, 48, 20, 24)]
    [InlineData(7.3f, 0.8f, 0.2f, 44, 14, 19)]
    [InlineData(6, 0.8f, 0.25f, 50, 24, 20)]
    public void A_gyroid_core_loses_as_much_as_its_drawing(float cell, float wall, float voxel, float x, float y, float z)
    {
        var (min, max) = (new Vector3(0.4f, 0.1f, 0.7f), new Vector3(0.4f + x, 0.1f + y, 0.7f + z));
        var core = new GyroidCore(min, max, cell, wall) { Rim = 1.5f, Header = 3, Window = 6, Port = 4.5f };
        using var library = KernelLibrary.Open(voxel);
        var found = Build(library, core);
        // Half cells have to fit between the headers exactly.
        var room = x - (2 * (core.Rim + core.Header)) - (2 * wall);
        var period = 2 * room / Math.Round(2 * room / cell);
        foreach (var it in found.Channels!)
        {
            var repeat = Assert.IsType<LatticeRepeat>(it.Repeat);
            output.WriteLine($"{it.Fluid}: period {repeat.PeriodMm:0.000} of {period:0.000}, covered {repeat.CoveredMm:0.0} of {x} mm");
            Assert.Equal(period, repeat.PeriodMm, period * 0.005);
            Assert.True(repeat.CoveredMm >= 2 * repeat.PeriodMm);

            const int along = 30;
            var cut = repeat.Cut(along);
            var piece = new FlowPiece(cut.Along, cut.Wide, cut.High, cut.SizeMm, cut.Depths);
            var drawn = Drawn(core.Drawn(library, it.Fluid == "hot"), min, max, (min.X + max.X - (float)period) / 2, period, along);
            var (measured, exact) = (Solve(piece), Solve(drawn));
            output.WriteLine($"   {piece.OpenVoxels} open voxels against {drawn.OpenVoxels}, {measured} against {exact}: {(measured.PressurePaPerM / exact.PressurePaPerM) - 1:P2}");
            Assert.InRange(measured.PressurePaPerM / exact.PressurePaPerM, 1 - Limit, 1 + Limit);
        }
    }

    /// <summary>Walls across a square space of 12 × 12 mm, each with two round holes, and an opening at each end of the 60 mm.</summary>
    /// <param name="places">Where along x the walls of 3 mm start.</param>
    /// <param name="holes">How wide the holes in each are, or 4 mm for all.</param>
    private ChannelSizes Baffled(IReadOnlyList<float> places, IReadOnlyList<float>? holes = null, float voxel = 0.5f)
    {
        using var library = KernelLibrary.Open(voxel);
        var (vdb, marks) = (Path.Combine(_folder, "part.vdb"), Path.Combine(_folder, "marks.vdb"));
        using var space = new Plate(new(0, 2, 2), new(60, 14, 14)).Build(library);
        foreach (var (index, at) in places.Index())
        {
            using var wall = new Plate(new(at, 0, 0), new(at + 3, 16, 16)).Build(library);
            foreach (var y in new[] { 5, 11 })
                wall.BoolSubtract(new BoltHole(new(at - 1, y, 8), Vector3.UnitX, holes?[index] ?? 4, 5).Build(library));
            space.BoolSubtract(wall);
        }
        using var part = new Plate(new(0, 0, 0), new(60, 16, 16)).Build(library);
        part.BoolSubtract(space);
        var fluids = new Fluids();
        fluids.Fill("hot", space);
        fluids.Open("hot_in", "hot", new Plate(new(-1, 0, 0), new(1, 16, 16)).Build(library));
        fluids.Open("hot_out", "hot", new Plate(new(59, 0, 0), new(61, 16, 16)).Build(library));
        part.SaveToVdbFile(vdb);
        fluids.Save(library, marks);
        using var opened = PicoGKPart.Open(vdb, voxel);
        return Assert.Single(opened.FindFluidPaths(marks, [new("hot", "hot_in", "hot_out")], TestContext.Current.CancellationToken, sizes: true).Channels!);
    }

    /// <summary>Three rows of holed walls side by side. The fluid goes through them all at once, or through one after the other.</summary>
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void A_fluid_that_turns_round_and_comes_back_gets_no_simulated_number(bool turns)
    {
        const float voxel = 0.5f;
        using var library = KernelLibrary.Open(voxel);
        var (vdb, marks) = (Path.Combine(_folder, "part.vdb"), Path.Combine(_folder, "marks.vdb"));
        Voxels Box(float x, float y, float z, float toX, float toY, float toZ) => new Plate(new(x, y, z), new(toX, toY, toZ)).Build(library);
        using var space = Box(4, 2, 2, 76, 38, 14);
        foreach (var at in new[] { 15, 25, 35, 45, 55, 62.5f })
        {
            using var wall = Box(at, 0, 0, at + 3, 40, 16);
            foreach (var y in new[] { 4.5f, 10.5f, 17, 23, 29.5f, 35.5f })
                wall.BoolSubtract(new BoltHole(new(at - 1, y, 8), Vector3.UnitX, 4, 5).Build(library));
            space.BoolSubtract(wall);
        }
        // Each leaves a gap at one end if the fluid is to turn there, and at both if it isn't.
        space.BoolSubtract(Box(turns ? 0 : 10, 13, 0, 70, 15, 16));
        space.BoolSubtract(Box(10, 25, 0, turns ? 80 : 70, 27, 16));
        space.BoolAdd(Box(0, 4, 4, 5, 11, 12));
        space.BoolAdd(Box(75, 29, 4, 80, 36, 12));
        using var part = Box(0, 0, 0, 80, 40, 16);
        part.BoolSubtract(space);
        var fluids = new Fluids();
        fluids.Fill("hot", space);
        fluids.Open("hot_in", "hot", Box(-1, 0, 0, 1, 40, 16));
        fluids.Open("hot_out", "hot", Box(79, 0, 0, 81, 40, 16));
        part.SaveToVdbFile(vdb);
        fluids.Save(library, marks);
        using var opened = PicoGKPart.Open(vdb, voxel);
        var it = Assert.Single(opened.FindFluidPaths(marks, [new("hot", "hot_in", "hot_out")], TestContext.Current.CancellationToken, sizes: true).Channels!);

        Assert.Equal(ChannelOutline.Lattice, it.Outline);
        if (!turns)
        {
            Assert.Equal(10, Assert.IsType<LatticeRepeat>(it.Repeat).PeriodMm, 0.05);
            return;
        }
        Assert.Equal((null, NoRepeat.NotOneWay), (it.Repeat, it.NoRepeat));
        var (solved, why) = new LatticeFlows(() => null, TestContext.Current.CancellationToken).Solve(new(it, 0.01, Water));
        Assert.Null(solved);
        Assert.Contains("turns round and comes back", why);
    }

    [Fact]
    public void A_search_that_took_too_long_isnt_called_a_shape_without_repeats()
    {
        var late = Made(0.5, 8) with { Repeat = null, NoRepeat = NoRepeat.OutOfTime };
        Assert.Contains("took too long", new LatticeFlows(() => null, TestContext.Current.CancellationToken).Solve(new(late, 1e-4, Water)).Why);
    }

    [Fact]
    public void A_repeat_is_found_wherever_the_shape_repeats()
    {
        var it = Baffled([.. Enumerable.Range(0, 6).Select(i => 4.5f + (i * 10))]);
        Assert.Equal(ChannelOutline.Lattice, it.Outline);
        var repeat = Assert.IsType<LatticeRepeat>(it.Repeat);
        Assert.Equal(10, repeat.PeriodMm, 0.05);
        Assert.InRange(repeat.CoveredMm, 50, 60);
    }

    [Fact]
    public void Without_a_repeat_there_is_no_simulated_number()
    {
        // The holes get wider from wall to wall. Only the plain space between two of them looks the same after a shift, and after any.
        var growing = Baffled([4, 14, 24, 34, 44, 54], [2.5f, 3, 3.5f, 4, 4.5f, 5]);
        Assert.Equal(ChannelOutline.Lattice, growing.Outline);
        Assert.Null(growing.Repeat);
        var (solved, why) = new LatticeFlows(() => null, TestContext.Current.CancellationToken).Solve(new(growing, 0.01, Water));
        Assert.Null(solved);
        Assert.Contains("repeats at least twice", why);
        Assert.Contains("formula for a pipe", why);
    }

    [Fact]
    public void A_repeat_that_changes_along_the_way_counts_only_where_it_holds()
    {
        // Every 8 mm for the first four, and then something else.
        var it = Baffled([3, 11, 19, 27, 40, 45.5f]);
        var repeat = Assert.IsType<LatticeRepeat>(it.Repeat);
        Assert.Equal(8, repeat.PeriodMm, 0.05);
        Assert.InRange(repeat.CoveredMm, 16, 40.5);
    }

    private static readonly Checks.Fluids.FluidProperties Water = new(998, 4180, 0.001, 0.6);

    /// <summary>A piece made of the numbers alone: a square space of 24 voxels with a wall across that has a hole.</summary>
    private static ChannelSizes Made(double voxelMm, double hydraulicMm)
    {
        var depths = new float[26 * 26 * 26];
        for (var i = 0; i < depths.Length; i++)
        {
            var (x, y, z) = (i % 26, (i / 26 % 26) - 12.5f, (i / 676) - 12.5f);
            var inBox = 12 - MathF.Max(MathF.Abs(y), MathF.Abs(z));
            depths[i] = MathF.Min(inBox, MathF.Max(MathF.Abs(x - 12.5f) - 2, 7 - MathF.Sqrt((y * y) + (z * z))));
        }
        return new("hot", ChannelOutline.Lattice, 1, 100, 3000, hydraulicMm, 40, null, Vector3.UnitX, 0, ChannelDoubt.NotStraight, Repeat: new LatticeRepeat(depths, 26, 26, 26, voxelMm, 24, 72));
    }

    [Fact]
    public void Two_voxel_sizes_are_compared_and_what_is_missing_is_said()
    {
        var cancel = TestContext.Current.CancellationToken;
        var it = new FlowingFluids.FlowInLattice(Made(0.5, 8), 1e-4, Water);
        var (solved, why) = new LatticeFlows(() => null, cancel).Solve(it);
        Assert.Null(why);
        Assert.True(solved!.Difference < 0.1, $"{solved}");
        Assert.Equal(36, solved.LengthMm, 9);
        Assert.Equal(solved.VoxelMm * 1.5, solved.ComparedWithMm, 9);

        // The larger voxels alone, as every fluid gets first. Going on from there gives the same.
        var flows = new LatticeFlows(() => null, cancel);
        Assert.Equal((null, solved.ComparedWithMm), (flows.Solve(it, alsoFine: false).Solved!.Difference, flows.Solve(it, alsoFine: false).Solved!.VoxelMm));
        Assert.Equal(solved, flows.Solve(it).Solved);

        // Too little memory, or no time, for either.
        var full = new LatticeFlows(() => 1, cancel).Solve(it);
        Assert.Null(full.Solved);
        Assert.Contains("couldn't simulate", full.Why);
        var late = new LatticeFlows(() => null, new CancellationToken(canceled: true)).Solve(it);
        Assert.Null(late.Solved);
        Assert.Contains("no time left", late.Why);

        // Only the first one fitted.
        var runs = 0;
        var (rough, _) = new LatticeFlows(() => runs++ == 0 ? null : 1, cancel).Solve(it);
        Assert.Null(rough!.Difference);
        Assert.Contains("too little memory", rough.NotFiner);
        Assert.Equal(solved.ComparedWithMm, rough.VoxelMm, 9);

        // Channels so narrow in such a large box that there can't be enough voxels across them.
        var (none, few) = new LatticeFlows(() => null, cancel).Solve(it with { Channels = Made(0.5, 0.5) });
        Assert.Null(none);
        Assert.Contains("fewer than 9 voxels across", few);
    }

    /// <summary>The heat goes on from the flow with the smaller voxels, and from smaller voxels still when it needs them (#267).</summary>
    [Fact]
    public void The_heat_takes_the_same_repeat_and_what_is_missing_is_said()
    {
        var cancel = TestContext.Current.CancellationToken;
        var clock = System.Diagnostics.Stopwatch.StartNew();
        var it = new FlowingFluids.FlowInLattice(Made(0.5, 8), 1e-5, Water);
        var flows = new LatticeFlows(() => null, cancel);
        var (film, why) = flows.Heat(it);
        output.WriteLine($"{clock.Elapsed}: {film} {why}");
        Assert.Null(why);
        var flow = flows.Solve(it).Solved!;
        Assert.Equal((flow.VoxelMm, flow.Reynolds, flow.IsSteady), (film!.VoxelMm, film.Reynolds, film.IsSteady));
        Assert.True(double.IsFinite(film.Nusselt) && film.Nusselt > 0);
        Assert.Contains("Patina voxel flow solver 1 and Patina voxel heat solver 1", film.Solver);
        Assert.Same(film, flows.Heat(it).Film);

        // Faster, and with fewer voxels across: the fastest point carries heat too fast for those voxels, so the flow is solved again with
        // smaller ones. Few voxels keep it quick.
        var fast = it with { Channels = Made(0.5, 16), MassFlowKgPerS = 2.5e-4 };
        var faster = new LatticeFlows(() => null, cancel);
        var (finer, reason) = faster.Heat(fast);
        output.WriteLine($"{clock.Elapsed}: {finer} {reason}");
        Assert.Null(reason);
        var coarse = faster.Solve(fast).Solved!;
        Assert.True(finer!.VoxelMm < coarse.VoxelMm, $"{finer}");

        // Without room for more voxels than the flow had, there is no number.
        var repeat = it.Channels.Repeat!;
        var room = repeat.CountFor((int)Math.Round(repeat.PeriodMm / coarse.VoxelMm));
        var (none, full) = new LatticeFlows(() => null, cancel, room).Heat(fast);
        output.WriteLine($"{clock.Elapsed}: {full}");
        Assert.Null(none);
        Assert.StartsWith("Patina couldn't simulate the heat in this lattice, so this is the formula for a pipe. The flow carries heat too fast for the voxels that fit", full);

        // Nothing to go on, no time, or no memory.
        Assert.Contains("simulate the heat", new LatticeFlows(() => null, cancel).Heat(it with { Channels = Made(0.5, 0.5) }).Why);
        Assert.Contains("no time left", new LatticeFlows(() => null, new CancellationToken(canceled: true)).Heat(it).Why);
        var runs = 0;
        var (_, memory) = new LatticeFlows(() => runs++ < 2 ? null : 1, cancel).Heat(it);
        Assert.Contains("too little memory", memory);

        // Without the flow with the smaller voxels, the larger ones have too few across for the heat.
        var flowRuns = 0;
        var (notFine, missing) = new LatticeFlows(() => flowRuns++ < 1 ? null : 1, cancel).Heat(it);
        Assert.Null(notFine);
        Assert.Contains("smaller voxels that the heat needs couldn't be solved. There was too little memory", missing);
        output.WriteLine($"{clock.Elapsed}");
    }

    private static readonly string Core = CoreOf(20, 24);

    /// <summary>A gyroid core 48 mm long with cells of 8 mm, and two fluids.</summary>
    private static string CoreOf(int wide, int high) => """
        [MaxSize(60, 40, 40)]
        public sealed class Test : IDesign
        {
            public Fluids Fluids { get; } = new();

            public Voxels Build(Library lib)
            {
                var core = new GyroidCore(new(0, 0, 0), new(48, WIDE, HIGH), 8, 0.9f) { Rim = 1.5f, Header = 3, Window = 6, Port = 4.5f };
                foreach (var isFirst in new[] { true, false })
                {
                    var name = isFirst ? "hot" : "cold";
                    Fluids.Fill(name, core.Space(lib, isFirst));
                    Fluids.Open(name + "_in", name, core.Mouth(lib, isFirst, atEnd: !isFirst));
                    Fluids.Open(name + "_out", name, core.Mouth(lib, isFirst, atEnd: isFirst));
                }
                return core.Build(lib);
            }
        }
        """.Replace("WIDE", $"{wide}").Replace("HIGH", $"{high}");

    [Fact]
    public async Task A_lattice_gets_a_simulated_number_that_decides_nothing()
    {
        await using var worker = await WorkerProcess.Start();
        Fluid Flowing(string name, double celsius) => new() { Name = name, Inlet = $"{name}_in", Outlet = $"{name}_out", Known = KnownFluid.Water, VolumeFlowM3PerS = 1e-6, InletCelsius = celsius };
        Requirement Drop(string name, double max) => new() { Check = "pressure_drop", Max = [max], Fluid = name };
        worker.Requirements = new() { List = [Drop("hot", 1e6), Drop("cold", 0.001), new() { Check = "single_body" }], Fluids = [Flowing("hot", 50), Flowing("cold", 20)] };

        var result = await worker.Build(Core, 0.25);

        // Far below one limit and far above the other.
        Assert.Equal([Protocol.Outcome.Inconclusive, Protocol.Outcome.Inconclusive, Protocol.Outcome.Pass], result.Checks.Select(it => it.Outcome));
        foreach (var it in result.Checks.Take(2))
        {
            output.WriteLine($"{it.Values[0]} {it.Explanation} {it.Method}");
            Assert.Null(it.Because);
            Assert.Contains("The simulated flow of", it.Explanation);
            Assert.Contains("can never pass or fail", it.Explanation);
            Assert.Contains("Patina voxel flow solver", it.Method);
            Assert.True(it.Values[0] > 0);
        }
    }

    [Fact]
    public async Task A_lattice_gets_a_simulated_heat_number_that_decides_nothing()
    {
        await using var worker = await WorkerProcess.Start();
        Fluid Flowing(string name, double celsius) => new() { Name = name, Inlet = $"{name}_in", Outlet = $"{name}_out", Known = KnownFluid.Water, VolumeFlowM3PerS = 2e-7, InletCelsius = celsius };
        Requirement Heat(double min) => new() { Check = "heat_transfer", Min = [min] };
        worker.Requirements = new() { Material = "alsi10mg-lpbf-as-built", List = [Heat(1e-3), Heat(1e6)], Fluids = [Flowing("hot", 50), Flowing("cold", 20)] };

        // A smaller section, so that both fluids fit in the time.
        var result = await worker.Build(CoreOf(14, 18), 0.3);

        // Far above one limit and far below the other.
        foreach (var it in result.Checks)
        {
            output.WriteLine($"{it.Values[0]} {it.Explanation} {it.Method}");
            Assert.Equal((Protocol.Outcome.Inconclusive, null), (it.Outcome, it.Because));
            Assert.Contains("with a simulated Nusselt number for the lattice", it.Explanation);
            Assert.Contains("can never pass or fail", it.Explanation);
            Assert.Contains("The Nusselt number of \"hot\" is from Patina voxel flow solver 1 and Patina voxel heat solver 1", it.Method);
            Assert.Contains("The Nusselt number of \"cold\" is from", it.Method);
            Assert.True(it.Values[0] > 0);
        }
        Assert.Equal(result.Checks[0].Values, result.Checks[1].Values);
    }

    /// <summary>The build with smaller voxels needs the time more, and solves the flow itself.</summary>
    [Fact]
    public async Task Waits_for_the_smaller_voxels_that_another_check_needs()
    {
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = new()
        {
            List = [new() { Check = "pressure_drop", Max = [100], Fluid = "hot" }, new() { Check = "min_wall", Min = [0.9] }],
            Fluids =
            [
                new() { Name = "hot", Inlet = "hot_in", Outlet = "hot_out", Known = KnownFluid.Water, VolumeFlowM3PerS = 1e-6, InletCelsius = 50 },
                new() { Name = "cold", Inlet = "cold_in", Outlet = "cold_out" },
            ],
        };

        var result = await worker.Build(Core, 0.3);

        Assert.NotNull(result.Checks[1].FinerVoxelSizeMm);
        Assert.Contains("because min_wall needs smaller voxels first", result.Checks[0].Explanation);
        Assert.Contains("only a rough guide", result.Checks[0].Explanation);
    }

    private static FlowSolution Solve(FlowPiece piece) =>
        new VoxelFlowSolver().Solve(new FlowProblem(piece, 2e-6, 998, 0.001), cancel: TestContext.Current.CancellationToken);

    /// <summary>The same piece from the function, without a part. It is below 0 in the fluid.</summary>
    private static FlowPiece Drawn(Func<Vector3, float> function, Vector3 min, Vector3 max, float start, double period, int along)
    {
        var size = period / along;
        var (wide, high) = ((int)Math.Ceiling((max.Y - min.Y) / size), (int)Math.Ceiling((max.Z - min.Z) / size));
        var depths = new float[along * wide * high];
        for (var i = 0; i < depths.Length; i++)
        {
            var p = new Vector3(start, min.Y, min.Z) + (new Vector3((i % along) + 0.5f, (i / along % wide) + 0.5f, (i / along / wide) + 0.5f) * (float)size);
            depths[i] = p.Y < max.Y && p.Z < max.Z ? -function(p) : -1;
        }
        return new FlowPiece(along, wide, high, size, depths);
    }

    private Geometry.FluidPaths Build(Library library, GyroidCore core)
    {
        var (vdb, marks) = (Path.Combine(_folder, "part.vdb"), Path.Combine(_folder, "marks.vdb"));
        var fluids = new Fluids();
        using var solid = core.Build(library);
        foreach (var isFirst in new[] { true, false })
        {
            var name = isFirst ? "hot" : "cold";
            fluids.Fill(name, core.Space(library, isFirst));
            fluids.Open($"{name}_in", name, core.Mouth(library, isFirst, atEnd: !isFirst));
            fluids.Open($"{name}_out", name, core.Mouth(library, isFirst, atEnd: isFirst));
        }
        solid.SaveToVdbFile(vdb);
        fluids.Save(library, marks);
        using var part = PicoGKPart.Open(vdb, library.fVoxelSize);
        return part.FindFluidPaths(marks, [new("hot", "hot_in", "hot_out"), new("cold", "cold_in", "cold_out")], TestContext.Current.CancellationToken, sizes: true);
    }
}
