using System.Globalization;
using System.Numerics;
using System.Text.RegularExpressions;
using Patina.Protocol;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>Named regions, through a real worker.</summary>
public sealed class RegionTests
{
    /// <summary>A plate of 40 × 30 × 5 mm with a hole, where Build ends with the given code.</summary>
    private static string Plate(string marks) => $$"""
        [MaxSize(60, 60, 60)]
        public sealed class Test : IDesign
        {
            [Param("Length", Unit = "mm", Min = 20, Max = 50)] public float Length = 40f;
            [Param("Hole position", Unit = "mm", Min = 5, Max = 45)] public float At = 10f;

            public Regions Regions { get; } = new();

            public Voxels Build(Library lib)
            {
                var plate = new Plate(new(0, 0, 0), new(Length, 30, 5));
                var hole = new BoltHole(new(At, 15, 0), Vector3.UnitZ, 6, 5);
                var part = plate.Build(lib);
                part.BoolSubtract(hole.Build(lib));
                {{marks}}
                return part;
            }
        }
        """;

    private const string Marks = "Regions.Mark(\"bolt_hole\", hole.Wall(lib)); Regions.Mark(\"load-face\", plate.Face(lib, Vector3.UnitZ));";

    private static readonly double Hole = Math.PI * 6 * 5, Top = (40 * 30) - (Math.PI * 9);

    [Fact]
    public async Task Regions_are_measured_and_follow_the_parameters()
    {
        await using var worker = await WorkerProcess.Start();

        var first = await worker.Build(Plate(Marks), 0.25);
        var second = await worker.Build(Plate(Marks), 0.25, ("Length", 50), ("At", 30));

        Assert.Equal(["bolt_hole", "load-face"], first.Regions.Select(it => it.Name).Order());
        Near(Hole, 2 * Math.PI * 6, Area(first, "bolt_hole"));
        Near(Top, 140 + (Math.PI * 6), Area(first, "load-face"));
        Near(Hole, 2 * Math.PI * 6, Area(second, "bolt_hole"));
        Near(Top + 300, 160 + (Math.PI * 6), Area(second, "load-face"));
        Assert.InRange(Middle(first, "bolt_hole"), 9.9, 10.1);
        Assert.InRange(Middle(second, "bolt_hole"), 29.9, 30.1);

        // One voxel is left out along every edge, and half of one more can be lost to rounding.
        static void Near(double area, double edges, double found) => Assert.InRange(found, area - (1.5 * 0.25 * edges), area * 1.005);
    }

    // The plate is 5 mm thick, and 7 mm of solid is left between the hole and the nearest side.
    [Fact]
    public async Task A_wall_can_be_checked_in_one_region()
    {
        await using var worker = await WorkerProcess.Start();
        Requirement Wall(double min, string? region) => new() { Check = "min_wall", Min = [min], Region = region };
        worker.Requirements = new() { List = [Wall(6, "load-face"), Wall(4, "load-face"), Wall(6, "bolt_hole"), Wall(6, null)] };

        var checks = (await worker.Build(Plate(Marks), 0.25)).Checks;

        Assert.Equal([Outcome.Fail, Outcome.Pass, Outcome.Pass, Outcome.Fail], checks.Select(it => it.Outcome));
        Assert.InRange(checks[0].Values[0], 4.8, 5.1);
        Assert.Contains("the region \"load-face\" (", checks[1].Explanation);
    }

    [Fact]
    public async Task The_same_name_twice_is_one_region()
    {
        await using var worker = await WorkerProcess.Start();
        var both = await worker.Build(Plate(
            "Regions.Mark(\"faces\", plate.Face(lib, Vector3.UnitZ)); Regions.Mark(\"faces\", plate.Face(lib, -Vector3.UnitZ));"));

        Assert.InRange(Assert.Single(both.Regions).AreaMm2, 1.8 * Top, 2 * Top);
        Assert.InRange(both.Regions[0].Bounds.Max.Z - both.Regions[0].Bounds.Min.Z, 4.9, 5.1);
    }

    [Fact]
    public async Task A_model_does_not_have_to_mark_any()
    {
        await using var worker = await WorkerProcess.Start();

        Assert.Empty((await worker.Build(Plate(""))).Regions);
        Assert.Empty((await worker.Build(Models.WithBuild("return Sphere(lib);"))).Regions);
    }

    [Fact]
    public async Task A_region_with_none_of_the_surface_in_it_stops_the_build()
    {
        await using var worker = await WorkerProcess.Start();

        // One is far away and the other is inside the solid plate.
        var error = await worker.FailToBuild(Plate(
            $"{Marks} Regions.Mark(\"away\", Voxels.voxSphere(lib, new(20, 15, 40), 3)); Regions.Mark(\"inside\", Voxels.voxSphere(lib, new(30, 15, 2.5f), 1));"));

        Assert.Equal(FailureKind.MissingRegion, error.Data!.Kind);
        Assert.Contains("\"away\", \"inside\"", error.Message);
        Assert.DoesNotContain("bolt_hole", error.Message);
        Assert.Empty(Directory.GetFiles(worker.OutputFolder));
    }

    /// <summary>An agent built the same wrong place four times, because nothing said where the surface was (#286).</summary>
    [Fact]
    public async Task A_region_without_any_surface_says_where_the_nearest_is()
    {
        await using var worker = await WorkerProcess.Start();
        static string Ball(string at) => Plate($"Regions.Mark(\"away\", Voxels.voxSphere(lib, new({at}), 2));");

        var error = await worker.FailToBuild(Ball("25f, 20f, 40f"));

        Assert.Contains("The middle of \"away\" is at (25, 20, 40) mm, and the nearest surface is about 35", error.Message);
        // Right to within a voxel, because it is a corner of the surface's triangles.
        var place = Regex.Match(error.Message, @"away, at \((\S+), (\S+), (\S+)\) mm").Groups.Values.Skip(1)
            .Select(it => float.Parse(it.Value, CultureInfo.InvariantCulture)).ToArray();
        Assert.Equal(3, place.Length);
        Assert.True(Vector3.Distance(new(place), new(25, 20, 5)) <= 0.5, error.Message);
        Assert.Contains("correct the part instead", error.Message);
        // The same shape, at the place that the message names.
        var found = Assert.Single((await worker.Build(Ball(string.Join(", ", place.Select(it => FormattableString.Invariant($"{it}f")))))).Regions);
        Assert.InRange(found.AreaMm2, Math.PI * 4 * 0.7, Math.PI * 4 * 1.3);
    }

    [Fact]
    public async Task An_empty_region_says_nothing_about_a_place()
    {
        await using var worker = await WorkerProcess.Start();

        var error = await worker.FailToBuild(Plate("Regions.Mark(\"nothing\", new Voxels(lib));"));

        Assert.Contains("\"nothing\", but none of the part's surface is inside", error.Message);
        Assert.DoesNotContain("the nearest surface is", error.Message);
    }

    [Theory]
    [InlineData(Marks, "marks only the regions")]
    [InlineData("", "marks no regions")]
    public async Task A_region_that_the_requirements_name_has_to_be_marked(string marks, string has)
    {
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = new() { List = [], Regions = ["bolt_hole", "shelf_face", "shelf_face"] };

        var error = await worker.FailToBuild(Plate(marks));

        Assert.Equal(FailureKind.MissingRegion, error.Data!.Kind);
        Assert.Contains("\"shelf_face\"", error.Message);
        Assert.Contains(has, error.Message);

        worker.Requirements = new() { List = [], Regions = ["bolt_hole"] };
        Assert.Equal(2, (await worker.Build(Plate(Marks))).Regions.Count);
    }

    [Theory]
    [InlineData("Regions.Mark(\"two words\", hole.Wall(lib));", "can't be the name of a region")]
    [InlineData("Regions.Mark(\"line\\n\", hole.Wall(lib));", "can't be the name of a region")]
    [InlineData("for (var i = 0; i < 101; i++) Regions.Mark($\"r{i}\", hole.Wall(lib));", "at most 100 regions")]
    public async Task Bad_names_and_too_many_are_refused(string marks, string message)
    {
        await using var worker = await WorkerProcess.Start();

        var error = await worker.FailToBuild(Plate(marks));

        Assert.Equal(FailureKind.ModelError, error.Data!.Kind);
        Assert.Contains(message, error.Message);
    }

    [Fact]
    public async Task Regions_that_are_new_each_time_are_an_error()
    {
        await using var worker = await WorkerProcess.Start();

        var error = await worker.FailToBuild(Plate(Marks).Replace("Regions { get; } = new();", "Regions => new();"));

        Assert.Equal(FailureKind.ModelError, error.Data!.Kind);
        Assert.Contains("what was marked is lost", error.Message);
    }

    /// <summary>The limits of each parameter, two at a time where they affect each other.</summary>
    [Theory]
    [InlineData(3, 3, 8, 1.5)]
    [InlineData(10, 8, 8, 2.8)]
    [InlineData(5, 4.5, 20, 1.5)]
    [InlineData(5, 4.5, 20, 2.8)]
    public async Task The_example_bracket_builds_at_every_limit_of_its_parameters(double plate, double hole, double cell, double wall)
    {
        await using var worker = await WorkerProcess.Start();

        var result = await worker.Build(Models.Bracket, 0.5, ("Plate", plate), ("Hole", hole), ("Cell", cell), ("Wall", wall));

        Assert.Equal(2, result.Regions.Count);
    }

    /// <summary>A model that writes the file itself, past every rule in Regions.</summary>
    [Theory]
    [InlineData("System.IO.File.WriteAllText(\"regions.vdb\", \"not voxels\");", "can't be read")]
    [InlineData("System.IO.File.WriteAllText(\"regions.vdb\", \"\");", "can't be read")]
    [InlineData("using var f = new OpenVdbFile(lib); f.nAdd(Sphere(lib), \"../../secret\"); f.SaveToFile(\"regions.vdb\");", "can't be read")]
    [InlineData("using var f = new OpenVdbFile(lib); f.nAdd(new ScalarField(Sphere(lib)), \"field\"); f.SaveToFile(\"regions.vdb\");", "can't be read")]
    [InlineData("using var f = new OpenVdbFile(lib); for (var i = 0; i < 101; i++) f.nAdd(Sphere(lib), $\"r{i}\"); f.SaveToFile(\"regions.vdb\");", "at most 100")]
    [InlineData("using var other = new Library(1f); using var f = new OpenVdbFile(other); f.nAdd(Voxels.voxSphere(other, Vector3.Zero, 10), \"coarse\"); f.SaveToFile(\"regions.vdb\");", "1 mm voxels instead of 0.5 mm")]
    public async Task A_regions_file_with_anything_else_in_it_is_refused(string attack, string message)
    {
        await using var worker = await WorkerProcess.Start(unscreened: true);

        var error = await worker.FailToBuild(Models.WithBuild($"{attack} return Sphere(lib);"));

        Assert.True(error.Data!.Kind == FailureKind.InvalidOutput, $"{error.Data.Kind}: {error.Message}");
        Assert.Contains(message, error.Message);
        Assert.DoesNotContain("secret", error.Message);
        // The worker goes on.
        Assert.Empty((await worker.Build(Models.WithBuild("return Sphere(lib);"))).Regions);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_regions_file_that_is_a_link_is_refused(bool dangling)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Making links needs extra rights on Windows.");
        await using var worker = await WorkerProcess.Start(unscreened: true);
        var target = Path.Combine(worker.OutputFolder, "other.vdb");
        if (!dangling)
            File.WriteAllText(target, "private");

        var error = await worker.FailToBuild(Models.WithBuild($"System.IO.File.CreateSymbolicLink(\"regions.vdb\", \"{target}\"); return Sphere(lib);"));

        Assert.Equal(FailureKind.Crashed, error.Data!.Kind);
        Assert.DoesNotContain("private", error.Message);
    }

    private static double Area(BuildResult result, string name) => result.Regions.Single(it => it.Name == name).AreaMm2;

    private static double Middle(BuildResult result, string name)
    {
        var bounds = result.Regions.Single(it => it.Name == name).Bounds;
        return (bounds.Min.X + bounds.Max.X) / 2;
    }
}
