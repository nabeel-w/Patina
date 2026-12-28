using System.Numerics;
using Patina.Geometry;
using Patina.Protocol;
using Patina.Sdk;
using Patina.Solver;
using PicoGK;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>Loads and supports on real PicoGK parts. The shapes are ours, so no generated code runs.</summary>
[Collection(typeof(UsesPicoGKDirectly))]
public sealed class SimulationTests : IDisposable
{
    private static readonly ElasticMaterial Material = new(70_000, 0.33);

    private readonly string _folder = Directory.CreateTempSubdirectory("patina-test-").FullName;

    public void Dispose() => TemporaryFolder.Delete(_folder);

    // Sizes that fit the 5 mm plate, and one that doesn't.
    public static TheoryData<float> Sizes => [1f, 0.5f, 0.25f, 0.3f];

    [Theory]
    [MemberData(nameof(Sizes))]
    public void The_total_force_is_what_was_asked_for_at_any_voxel_size(float voxel)
    {
        using var part = Plate(voxel);
        var problem = Problem(part, "push");

        Assert.Equal(12, problem.Forces.Sum(it => it.XN), 1e-6);
        Assert.Equal(-500, problem.Forces.Sum(it => it.ZN), 1e-6);
        // Even over the top, so it acts at the middle of what is left of it around the hole.
        var top = (40 * 30) - (Math.PI * 9);
        var middle = ((40 * 30 * 20) - (Math.PI * 9 * 10)) / top;
        Assert.Equal(middle, problem.Forces.Sum(it => it.ZN * it.Node.X * voxel) / -500, voxel);
    }

    [Theory]
    [MemberData(nameof(Sizes))]
    public void A_pressure_has_the_force_of_the_real_surface(float voxel)
    {
        using var part = Plate(voxel);

        // On the top: the pressure times its area, with the strip along each edge that the mark leaves out.
        var top = (40 * 30) - (Math.PI * 9);
        var down = -Problem(part, "press").Forces.Sum(it => it.ZN);
        Assert.InRange(down, 2 * top * 0.99, 2 * top * 1.02);

        // All around the hole it cancels out, although the stairs of the voxels don't look the same on every side.
        var around = Problem(part, "burst");
        var pushed = around.Forces.Sum(it => Math.Sqrt((it.XN * it.XN) + (it.YN * it.YN)));
        // It is only 5 voxels deep at 1 mm, of which 2 are marked.
        Assert.InRange(pushed, 2 * Math.PI * 6 * 5 * 0.99, 2 * Math.PI * 6 * 5 * 1.06);
        Assert.InRange(Math.Abs(around.Forces.Sum(it => it.XN)), 0, pushed * 0.01);
        Assert.InRange(Math.Abs(around.Forces.Sum(it => it.YN)), 0, pushed * 0.01);
        // Outwards from the middle of the hole at (10, 15), into the plate.
        Assert.All(around.Forces.Where(it => Math.Abs(it.XN) > pushed * 1e-4),
            it => Assert.Equal(Math.Sign((it.Node.X * voxel) - 10), Math.Sign(it.XN)));
    }

    // PicoGK's triangles are uneven along an edge, which can look like a corner.
    [Theory]
    [InlineData(0.5f)]
    [InlineData(0.3f)]
    public void The_rim_of_a_hole_is_not_a_sharp_corner(float voxel)
    {
        using var part = Plate(voxel);
        var cubes = part.FindSolid(cancel: TestContext.Current.CancellationToken);
        SurfacePatch[] surface = [.. part.FindSurface().Select(it => new SurfacePatch(it.MiddleMm, it.AreaMm2))];
        var places = new SharpPlaces(
            new VoxelGrid(cubes.CountX, cubes.CountY, cubes.CountZ, voxel, cubes.Fill), cubes.OriginMm, surface, [], TestContext.Current.CancellationToken);
        Assert.Null(places.Find(surface, [.. surface.Select(_ => 1.0)]));
    }

    [Theory]
    [MemberData(nameof(Sizes))]
    public void Every_place_gets_what_is_missing_beside_it(float voxel)
    {
        // The top and the wall of the hole are one region here. The top is much larger, but the hole is what needs the most.
        using var part = Plate(voxel);
        var wet = part.FindRegionSurfaces(Path.Combine(_folder, "regions.vdb")).Single(it => it.Name == "wet");
        var (top, around) = (0.0, 0.0);
        foreach (var it in wet.WholeMm2)
            (top, around) = (top + Math.Max(0, it.Z), around + new Vector2(it.X, it.Y).Length());
        Assert.InRange(top, ((40 * 30) - (Math.PI * 9)) * 0.98, ((40 * 30) - (Math.PI * 9)) * 1.02);
        Assert.InRange(around, Math.PI * 6 * 5 * 0.95, Math.PI * 6 * 5 * 1.1);
    }

    [Fact]
    public void The_supports_push_back_with_the_whole_load()
    {
        // Held only by the hole near one end, so the other end goes down.
        using var part = Plate(0.5f);
        var problem = new Simulation(part, Path.Combine(_folder, "regions.vdb")).Create(
            Asked with { Supports = [Asked.Supports![1]] }, "push", Material);
        Assert.Equal((80, 60, 10), (problem.Part.CountX, problem.Part.CountY, problem.Part.CountZ));

        var solution = new VoxelStressSolver().Solve(problem, cancel: TestContext.Current.CancellationToken);

        Assert.Equal(-12, solution.SupportForceN.X, 0.001);
        Assert.Equal(500, solution.SupportForceN.Z, 0.001);
        Assert.True(solution.MovementMm(new Node(80, 30, 5))!.Value.Z < solution.MovementMm(new Node(0, 30, 5))!.Value.Z);
    }

    [Fact]
    public void A_part_that_is_not_held_says_so()
    {
        using var part = Plate(1);
        var loose = Asked with { Supports = [new Support { Region = "hole", Fixed = [Axis.X, Axis.Y] }] };
        var problem = new Simulation(part, Path.Combine(_folder, "regions.vdb")).Create(loose, "push", Material);
        var error = Assert.Throws<SolverException>(() => new VoxelStressSolver().Solve(problem, cancel: TestContext.Current.CancellationToken));
        Assert.StartsWith("The supports don't hold the part still, so it can slide or turn.", error.Message);
    }

    [Fact]
    public void A_load_that_does_not_make_sense_is_refused()
    {
        using var part = Plate(1);
        string Refused(Requirements asked, string load) => Assert.Throws<SolverException>(() =>
            new Simulation(part, Path.Combine(_folder, "regions.vdb")).Create(asked, load, Material)).Message;

        Assert.Contains("no load called \"pull\"", Refused(Asked, "pull"));
        Assert.Contains("either a force", Refused(Asked with { Loads = [new Load { Name = "none", Region = "top" }] }, "none"));
        Assert.Contains("doesn't mark the region side", Refused(Asked with { Loads = [new Load { Name = "a", Region = "side", PressureMpa = 1 }] }, "a"));
        Assert.Contains("doesn't mark the region top", Assert.Throws<SolverException>(() =>
            new Simulation(part, null).Create(Asked with { Supports = [] }, "push", Material)).Message);
    }

    private static readonly Requirements Asked = new()
    {
        List = [],
        Loads =
        [
            new Load { Name = "push", Region = "top", ForceN = [12, 0, -500] },
            new Load { Name = "press", Region = "top", PressureMpa = 2 },
            new Load { Name = "burst", Region = "hole", PressureMpa = 2 },
        ],
        Supports = [new Support { Region = "bottom", Fixed = [Axis.Z] }, new Support { Region = "hole", Fixed = [Axis.X, Axis.Y, Axis.Z] }],
    };

    private StressProblem Problem(PicoGKPart part, string load)
    {
        // A pressure in the hole can't be tested on a hole that is held.
        var asked = load == "burst" ? Asked with { Supports = [Asked.Supports![0]] } : Asked;
        return new Simulation(part, Path.Combine(_folder, "regions.vdb")).Create(asked, load, Material);
    }

    /// <summary>A plate of 40 × 30 × 5 mm with a 6 mm hole at (10, 15), saved and opened again as a build does.</summary>
    private PicoGKPart Plate(float voxel)
    {
        var (vdb, marks) = (Path.Combine(_folder, "part.vdb"), Path.Combine(_folder, "regions.vdb"));
        using (var library = new Library(voxel))
        {
            var plate = new Plate(new(0, 0, 0), new(40, 30, 5));
            var hole = new BoltHole(new(10, 15, 0), Vector3.UnitZ, 6, 5);
            var part = plate.Build(library);
            part.BoolSubtract(hole.Build(library));
            part.SaveToVdbFile(vdb);
            using var file = new OpenVdbFile(library);
            file.nAdd(plate.Face(library, Vector3.UnitZ), "top");
            file.nAdd(plate.Face(library, -Vector3.UnitZ), "bottom");
            file.nAdd(hole.Wall(library), "hole");
            using var wet = hole.Wall(library);
            wet.BoolAdd(plate.Face(library, Vector3.UnitZ));
            file.nAdd(wet, "wet");
            file.SaveToFile(marks);
        }
        return PicoGKPart.Open(vdb, voxel);
    }
}
