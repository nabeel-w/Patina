using System.Numerics;
using Patina.Geometry;
using Patina.Protocol;
using PicoGK;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>What is kept of each simulation, from a model through a real worker to the file.</summary>
[Collection(typeof(UsesPicoGKDirectly))]
public sealed class SimulationFileTests
{
    /// <summary>A bar of 60 × 10 × 10 mm along x, held at one end.</summary>
    private const string Bar = """
        [MaxSize(80, 60, 60)]
        public sealed class Bar : IDesign
        {
            public Regions Regions { get; } = new();

            public Voxels Build(Library lib)
            {
                var bar = new Plate(new(0, 0, 0), new(60, 10, 10));
                Regions.Mark("root", bar.Face(lib, -Vector3.UnitX));
                Regions.Mark("tip", bar.Face(lib, Vector3.UnitX));
                return bar.Build(lib);
            }
        }
        """;

    private static Requirement Need(string check, double limit, string load) => new() { Check = check, Max = [limit], Load = load };

    [Fact]
    public async Task Each_load_is_saved_with_the_part_its_stress_and_its_movement()
    {
        await using var worker = await WorkerProcess.Start();
        worker.KeepFields = true;
        worker.Requirements = new Requirements
        {
            Material = "ti-6al-4v-lpbf-as-built",
            Loads =
            [
                new Load { Name = "push down", Region = "tip", ForceN = [0, 0, -200] },
                new Load { Name = "pull", Region = "tip", ForceN = [5000, 0, 0] },
                // It lands where the part is held, so it can't be simulated.
                new Load { Name = "on the support", Region = "root", ForceN = [100, 0, 0] },
            ],
            Supports = [new Support { Region = "root", Fixed = [Axis.X, Axis.Y, Axis.Z] }],
            List = [Need("deflection", 1, "push down"), Need("max_stress", 1000, "pull"), Need("deflection", 1, "on the support"), Need("max_stress", 1000, "push down")],
        };
        var result = await worker.Build(Bar, 1);
        Assert.NotNull(result.Simulations);
        Assert.Equal(["on the support", "pull", "push down"], result.Simulations.Select(it => it.Load));

        var (failed, pull, push) = (result.Simulations[0], result.Simulations[1], result.Simulations[2]);
        Assert.Contains("support", failed.Error);
        Assert.Null(failed.VdbPath);
        Assert.Null(failed.StressMpa);
        Assert.All([pull, push], it =>
        {
            Assert.Null(it.Error);
            Assert.StartsWith("Patina voxel solver ", it.Solver);
            Assert.Equal((1, 2, 6000), (it.VoxelSizeMm, it.ComparedWithMm, it.Elements));
            Assert.InRange(it.Steps!.Value, 2, 1000);
            Assert.InRange(it.Unbalanced!.Value, 0, 1e-8);
        });

        // The end moves the most, and the nearest region says so in words.
        Assert.Equal(result.Checks[0].Values[0], push.MovementMm!.Value, 1e-9);
        Assert.Equal("tip", push.MovementMm.Region);
        Assert.InRange(push.MovementMm.RegionMm!.Value, 0, 3);
        Assert.Equal("root", push.StressMpa!.Region);
        Assert.Equal(result.Checks[1].Values[0], pull.StressMpa!.Value, 1e-9);

        // An agent sees these numbers whatever was asked, so it gets the same doubts as the checks have.
        foreach (var (run, check) in new[] { (pull, result.Checks[1]), (push, result.Checks[3]) })
        {
            var doubt = run.Doubts?.SingleOrDefault(it => it.StartsWith("Highest stress: "));
            Assert.Equal(!check.Explanation.Contains("Patina can't say yet whether that is enough"), doubt is not null);
            if (doubt is not null)
                Assert.Contains(doubt["Highest stress: ".Length..], check.Explanation);
        }
        Assert.Contains(result.Simulations, it => it.Doubts is not null);

        using var library = KernelLibrary.Open(1);
        using var file = new OpenVdbFile(library, pull.VdbPath!);
        Assert.Equal(["movement_mm", "part", "von_mises_mpa"], Enumerable.Range(0, file.nFieldCount()).Select(file.strFieldName).Order(StringComparer.Ordinal));
        using var part = file.voxGet("part");
        using var stress = file.oGetScalarField("von_mises_mpa");
        using var movement = file.oGetVectorField("movement_mm");
        Assert.InRange(part.mshAsMesh().nTriangleCount(), 100, int.MaxValue);
        // 5000 N on 100 mm² is 50 MPa. The bar gets longer by F x / (E A).
        foreach (var x in new[] { 20, 30, 45 })
        {
            Assert.True(stress.bGetValue(new Vector3(x, 5, 5), out var mpa));
            Assert.Equal(50, mpa, 50 * 0.01);
            Assert.True(movement.bGetValue(new Vector3(x, 5, 5), out var moved));
            Assert.Equal(5000.0 * x / (110_000 * 100), moved.X, 5000.0 * 60 / (110_000 * 100) * 0.03);
        }
        Assert.False(stress.bGetValue(new Vector3(30, 5, 15), out _)); // Beside the bar.
        Assert.NotEqual(pull.VdbPath, push.VdbPath);
    }

    [Fact]
    public async Task A_simulation_on_larger_voxels_leaves_no_gaps_in_the_file()
    {
        await using var worker = await WorkerProcess.Start();
        worker.KeepFields = true;
        worker.LargestSimulationVoxelMm = 2;
        worker.Requirements = Pushed;
        var run = Assert.Single((await worker.Build(Bar, 0.5)).Simulations!);
        Assert.Equal(2, run.VoxelSizeMm);

        using var library = KernelLibrary.Open(0.5f);
        using var file = new OpenVdbFile(library, run.VdbPath!);
        using var movement = file.oGetVectorField("movement_mm");
        var last = 0f;
        for (var x = 10f; x <= 50; x += 0.5f)
        {
            Assert.True(movement.bGetValue(new Vector3(x, 5, 5), out var moved), $"There is nothing at {x} mm.");
            Assert.InRange(-moved.Z, last, 1);
            last = -moved.Z;
        }
    }

    [Fact]
    public async Task Only_a_build_that_asks_for_the_files_writes_them()
    {
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = Pushed;
        var run = Assert.Single((await worker.Build(Bar, 1)).Simulations!);
        Assert.NotNull(run.MovementMm);
        Assert.Null(run.VdbPath);
        Assert.Empty(Directory.EnumerateFiles(worker.OutputFolder, "simulation-*"));
    }

    private static readonly Requirements Pushed = new()
    {
        Material = "ti-6al-4v-lpbf-as-built",
        Loads = [new Load { Name = "push", Region = "tip", ForceN = [0, 0, -200] }],
        Supports = [new Support { Region = "root", Fixed = [Axis.X, Axis.Y, Axis.Z] }],
        List = [Need("deflection", 1, "push")],
    };

    /// <summary>The file is only an extra, so nothing about it may cost a result.</summary>
    private static (bool Tried, bool Finished) SaveCube(SimulationLimits? limits, Action? before = null)
    {
        var (tried, finished) = (false, false);
        var part = new SimulatedCheckTests.Cube(save: values =>
        {
            tried = true;
            before?.Invoke();
            Assert.Equal(11 * 11 * 11, values.Count());
            finished = true;
        });
        using var simulation = new Simulation(part, "regions", limits, "folder");
        var check = Assert.Single(RequirementChecks.Run(part, new(1000, default, new(10)), Pushed, simulation));
        Assert.Single(check.Values);
        var run = Assert.Single(simulation.Runs);
        Assert.Null(run.Error);
        Assert.Equal(finished, run.VdbPath is not null);
        return (tried, finished);
    }

    [Fact]
    public void A_file_that_can_not_be_saved_costs_no_result()
    {
        Assert.Equal((true, true), SaveCube(null));
        Assert.Equal((true, false), SaveCube(null, () => throw new OutOfMemoryException()));
        Assert.Equal((true, false), SaveCube(null, () => throw new IOException()));
    }

    [Fact]
    public void Saving_stops_when_most_of_the_time_is_used() =>
        Assert.Equal((true, false), SaveCube(new SimulationLimits(TimeSpan.FromSeconds(5), 1e6), () => Thread.Sleep(3100)));

    [Fact]
    public void Nothing_is_saved_when_the_memory_is_nearly_used()
    {
        // As Simulation does, or memory left by earlier tests would be measured here and be gone when it looks.
        GC.Collect(GC.MaxGeneration, GCCollectionMode.Aggressive, blocking: true, compacting: true);
        using var process = System.Diagnostics.Process.GetCurrentProcess();
        // Enough for a cube of a thousand voxels, but over 80% is in use already.
        Assert.Equal((false, false), SaveCube(new SimulationLimits(TimeSpan.FromMinutes(1), ProcessMemory.Used(process) / 1e6 * 1.15)));
    }

    [Fact]
    public async Task Without_a_load_nothing_is_kept()
    {
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = new Requirements { List = [new Requirement { Check = "single_body" }] };
        Assert.Null((await worker.Build(Bar, 1)).Simulations);
    }
}
