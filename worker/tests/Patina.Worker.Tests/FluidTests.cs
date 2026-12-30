using Patina.Protocol;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>Fluids and their openings, through a real worker (#71).</summary>
public sealed class FluidTests
{
    /// <summary>A block of 20 × 30 × 12 mm with a round channel for "hot" and a square one for "cold", where Build ends with the given code.</summary>
    private static string Exchanger(string marks, string property = "public Fluids Fluids { get; } = new();") => $$"""
        [MaxSize(40, 40, 40)]
        public sealed class Test : IDesign
        {
            {{property}}

            public Voxels Build(Library lib)
            {
                var block = new Plate(new(0, 0, 0), new(20, 30, 12)).Build(lib);
                var hot = new BoltHole(new(0, 8, 6), Vector3.UnitX, 6, 20).Build(lib);
                hot.BoolIntersect(block);
                var cold = new Plate(new(0, 17, 3), new(20, 24, 9)).Build(lib);
                var part = block.voxBoolSubtract(hot);
                part.BoolSubtract(cold);
                {{marks}}
                return part;
            }

            private static Voxels Slab(Library lib, float x, float y) => new Plate(new(x - 1, y - 5, 0), new(x + 1, y + 5, 12)).Build(lib);
        }
        """;

    private const string Hot = "Fluids.Fill(\"hot\", hot); Fluids.Open(\"hot_in\", \"hot\", Slab(lib, 0, 8)); Fluids.Open(\"hot_out\", \"hot\", Slab(lib, 20, 8));";
    private const string Cold = "Fluids.Fill(\"cold\", cold); Fluids.Open(\"cold_in\", \"cold\", Slab(lib, 20, 20)); Fluids.Open(\"cold_out\", \"cold\", Slab(lib, 0, 20));";

    private static Fluid Named(string name) => new() { Name = name, Inlet = $"{name}_in", Outlet = $"{name}_out" };

    [Fact]
    public async Task Fluids_and_their_openings_are_measured()
    {
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = new() { List = [new() { Check = "single_body" }], Fluids = [Named("hot"), Named("cold")] };

        var result = await worker.Build(Exchanger(Hot + Cold), 0.25);

        Assert.Equal(Outcome.Pass, Assert.Single(result.Checks).Outcome);
        Assert.Equal(["cold", "hot"], result.Fluids!.Select(it => it.Name));
        var (round, square) = (Math.PI * 9 * 20, 7 * 6 * 20);
        Assert.InRange(result.Fluids![1].VolumeMm3, round * 0.97, round * 1.03);
        Assert.InRange(result.Fluids[0].VolumeMm3, square * 0.97, square * 1.03);
        Assert.Equal(["cold_in", "cold_out"], result.Fluids[0].Openings.Select(it => it.Name));
        Assert.InRange(result.Fluids[0].Openings[0].Bounds.Min.X, 18.75, 19.25);
        Assert.InRange(result.Fluids[0].Openings[1].Bounds.Max.X, 0.75, 1.25);
        // Nothing but the part is left in the folder.
        Assert.Equal(["part.stl", "part.vdb"], Directory.GetFiles(worker.OutputFolder).Select(Path.GetFileName).Order());
    }

    [Fact]
    public async Task A_model_does_not_have_to_mark_any()
    {
        await using var worker = await WorkerProcess.Start();

        Assert.Null((await worker.Build(Exchanger(""))).Fluids);
        Assert.Null((await worker.Build(Exchanger("", property: ""))).Fluids);
    }

    [Theory]
    [InlineData("Fluids.Fill(\"hot\", hot); hot.Offset(3); Fluids.Fill(\"cold\", cold); Fluids.Fill(\"cold\", hot);", "\"cold\" and \"hot\" share space around (")]
    [InlineData("Fluids.Fill(\"hot\", hot.voxOffset(1));", "The space of the fluid \"hot\" and the solid part overlap around (")]
    [InlineData("Fluids.Fill(\"hot\", hot); part.BoolAdd(new Plate(new(10, 3, 1), new(11.5f, 13, 11)).Build(lib));", "The space of the fluid \"hot\" and the solid part overlap around (1")]
    [InlineData("Fluids.Fill(\"hot\", new Voxels(lib));", "The space of the fluid \"hot\" is empty")]
    [InlineData("Fluids.Fill(\"hot\", hot); Fluids.Open(\"hot_in\", \"hot\", Slab(lib, 0, 20));", "\"hot_in\" doesn't reach into the space of the fluid \"hot\"")]
    [InlineData("Fluids.Fill(\"hot\", hot); Fluids.Open(\"hot_in\", \"hot\", Slab(lib, -1.2f, 8));", "\"hot_in\" doesn't reach into the space of the fluid \"hot\"")]
    [InlineData("Fluids.Fill(\"hot\", hot); Fluids.Fill(\"cold\", cold); Fluids.Open(\"hot_in\", \"hot\", Slab(lib, 0, 14));", "\"hot_in\" of the fluid \"hot\" also reaches into the fluid \"cold\"")]
    public async Task What_makes_no_sense_stops_the_build(string marks, string message)
    {
        await using var worker = await WorkerProcess.Start();

        var error = await worker.FailToBuild(Exchanger(marks));

        Assert.True(error.Data!.Kind == FailureKind.InvalidFluids, $"{error.Data.Kind}: {error.Message}");
        Assert.Contains(message, error.Message);
        Assert.EndsWith("build again.", error.Message);
        Assert.Empty(Directory.GetFiles(worker.OutputFolder));
    }

    [Theory]
    [InlineData("", "names the fluid \"hot\", which the model doesn't mark. The model marks no fluids.")]
    [InlineData(Cold, "names the fluid \"hot\", which the model doesn't mark. The model marks only \"cold\".")]
    [InlineData("Fluids.Fill(\"hot\", hot);", "names the opening \"hot_in\" of the fluid \"hot\", which the model doesn't mark. The model marks no openings for this fluid.")]
    [InlineData("Fluids.Fill(\"hot\", hot); Fluids.Open(\"hot_out\", \"hot\", Slab(lib, 20, 8));", "names the opening \"hot_in\" of the fluid \"hot\", which the model doesn't mark. For this fluid the model marks only \"hot_out\".")]
    [InlineData("Fluids.Fill(\"hot\", hot); Fluids.Fill(\"cold\", cold); Fluids.Open(\"hot_in\", \"cold\", Slab(lib, 0, 20));", "The model marks it for the fluid \"cold\".")]
    public async Task A_fluid_that_the_requirements_name_has_to_be_marked_with_its_openings(string marks, string message)
    {
        await using var worker = await WorkerProcess.Start();
        worker.Requirements = new() { List = [], Fluids = [Named("hot")] };

        var error = await worker.FailToBuild(Exchanger(marks));

        Assert.True(error.Data!.Kind == FailureKind.InvalidFluids, $"{error.Data.Kind}: {error.Message}");
        Assert.Contains(message, error.Message);
    }

    [Fact]
    public async Task Several_problems_are_listed_together_but_not_endlessly()
    {
        await using var worker = await WorkerProcess.Start();

        var error = await worker.FailToBuild(Exchanger("for (var i = 0; i < 4; i++) Fluids.Fill($\"f{i}\", hot);"));

        // Each of the 4 shares its space with 3 others, which makes 6 pairs.
        Assert.Contains("\"f0\" and \"f1\"", error.Message);
        Assert.Contains("\nMore problems like these: 1.\n", error.Message);
        Assert.Equal(7, error.Message.Split('\n').Length);
    }

    [Theory]
    [InlineData("Fluids.Fill(\"hot water\", hot);", "can't be the name of a fluid")]
    [InlineData("Fluids.Fill(\"hot\", hot); Fluids.Open(\"in\\n\", \"hot\", hot);", "can't be the name of an opening")]
    [InlineData("for (var i = 0; i < 9; i++) Fluids.Fill($\"f{i}\", hot);", "at most 8 fluids")]
    [InlineData("for (var i = 0; i < 33; i++) Fluids.Open($\"o{i}\", \"hot\", hot);", "at most 32 openings")]
    [InlineData("Fluids.Fill(\"hot\", hot); Fluids.Open(\"in\", \"hto\", hot);", "for the fluid hto, which has no space")]
    [InlineData("Fluids.Open(\"in\", \"hot\", hot); Fluids.Open(\"in\", \"cold\", hot);", "so it can't be for cold too")]
    public async Task Bad_names_and_too_many_are_refused(string marks, string message)
    {
        await using var worker = await WorkerProcess.Start();

        var error = await worker.FailToBuild(Exchanger(marks));

        Assert.Equal(FailureKind.ModelError, error.Data!.Kind);
        Assert.Contains(message, error.Message);
    }

    [Theory]
    [InlineData("public Fluids Fluids => new();", FailureKind.ModelError, "what was marked is lost")]
    [InlineData("public Fluids Fluids = new();", FailureKind.Compile, "PATINA008")]
    [InlineData("private readonly Fluids Fluids = new();", FailureKind.Compile, "PATINA008")]
    public async Task Fluids_that_Patina_would_not_see_are_an_error(string property, FailureKind kind, string message)
    {
        await using var worker = await WorkerProcess.Start();

        var error = await worker.FailToBuild(Exchanger(Hot, property));

        Assert.Equal(kind, error.Data!.Kind);
        Assert.Contains(message, error.Message + error.Data.Diagnostics?[0].Code);
    }

    [Fact]
    public async Task Fluids_that_use_a_name_twice_are_refused_before_anything_is_built()
    {
        await using var worker = await WorkerProcess.Start();
        foreach (var other in new[] { Named("hot"), new Fluid { Name = "cold", Inlet = "hot_in", Outlet = "cold_out" }, new Fluid { Name = "cold", Inlet = "a", Outlet = "a" } })
        {
            worker.Requirements = new() { List = [], Fluids = [Named("hot"), other] };

            var error = await worker.FailToBuild(Exchanger(Hot));

            Assert.Equal(FailureKind.InvalidParameter, error.Data!.Kind);
        }
    }

    private const string File = "using var f = new OpenVdbFile(lib); f.nAdd(Sphere(lib), \"fluid hot\"); ", Saved = "f.SaveToFile(\"fluids.vdb\");";

    /// <summary>A model that writes the file itself, past every rule in Fluids.</summary>
    [Theory]
    [InlineData("System.IO.File.WriteAllText(\"fluids.vdb\", \"not voxels\");", "can't be read")]
    [InlineData("System.IO.File.WriteAllText(\"fluids.vdb\", \"\");", "can't be read")]
    [InlineData(File + "f.nAdd(Sphere(lib), \"../../secret\"); " + Saved, "can't be read")]
    [InlineData(File + "f.nAdd(Sphere(lib), \"fluid secret name\"); " + Saved, "can't be read")]
    [InlineData(File + "f.nAdd(Sphere(lib), \"opening secret\"); " + Saved, "can't be read")]
    [InlineData(File + "f.nAdd(Sphere(lib), \"fluid \" + new string('s', 65)); " + Saved, "can't be read")]
    [InlineData(File + "f.nAdd(Sphere(lib), \"fluid hot\"); " + Saved, "can't be read")]
    [InlineData(File + "f.nAdd(Sphere(lib), \"opening secret in\"); " + Saved, "can't be read")]
    [InlineData(File + "f.nAdd(Sphere(lib), \"opening hot in\"); f.nAdd(Sphere(lib), \"fluid cold\"); f.nAdd(Sphere(lib), \"opening cold in\"); " + Saved, "can't be read")]
    [InlineData(File + "f.nAdd(new ScalarField(Sphere(lib)), \"fluid cold\"); " + Saved, "can't be read")]
    [InlineData(File + "for (var i = 0; i < 8; i++) f.nAdd(Sphere(lib), $\"fluid f{i}\"); " + Saved, "at most 8 fluids")]
    [InlineData(File + "for (var i = 0; i < 33; i++) f.nAdd(Sphere(lib), $\"opening hot o{i}\"); " + Saved, "at most 8 fluids and 32 openings")]
    [InlineData(File + "for (var i = 0; i < 60; i++) f.nAdd(Sphere(lib), $\"opening hot o{i}\"); " + Saved, "at most 8 fluids and 32 openings")]
    [InlineData("using var other = new Library(1f); using var f = new OpenVdbFile(other); f.nAdd(Voxels.voxSphere(other, Vector3.Zero, 10), \"fluid coarse\"); " + Saved, "1 mm voxels instead of 0.5 mm")]
    public async Task A_fluids_file_with_anything_else_in_it_is_refused(string attack, string message)
    {
        await using var worker = await WorkerProcess.Start(unscreened: true);

        var error = await worker.FailToBuild(Models.WithBuild($"{attack} return Sphere(lib);"));

        Assert.True(error.Data!.Kind == FailureKind.InvalidOutput, $"{error.Data.Kind}: {error.Message}");
        Assert.Contains(message, error.Message);
        Assert.DoesNotContain("secret", error.Message);
        // The worker goes on.
        Assert.Null((await worker.Build(Models.WithBuild("return Sphere(lib);"))).Fluids);
    }

    // Depending on where a file is cut, it can't be read, or OpenVDB asks for more memory than there is. Which one isn't ours to say.
    [Theory]
    [InlineData(30)]
    [InlineData(100)]
    [InlineData(200)]
    [InlineData(1000)]
    public async Task A_cut_fluids_file_stops_only_its_own_build(int bytes)
    {
        await using var worker = await WorkerProcess.Start(unscreened: true);

        var error = await worker.FailToBuild(Models.WithBuild(
            $"{File}{Saved} var b = System.IO.File.ReadAllBytes(\"fluids.vdb\"); System.IO.File.WriteAllBytes(\"fluids.vdb\", b[..{bytes}]); return Sphere(lib);"));

        Assert.Contains(error.Data!.Kind, new[] { FailureKind.InvalidOutput, FailureKind.InvalidFluids, FailureKind.OutOfMemory });
        Assert.Null((await worker.Build(Models.WithBuild("return Sphere(lib);"))).Fluids);
    }

    [Fact]
    public async Task A_fluids_file_that_is_a_link_is_refused()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Making links needs extra rights on Windows.");
        await using var worker = await WorkerProcess.Start(unscreened: true);
        var target = Path.Combine(worker.OutputFolder, "other.vdb");
        System.IO.File.WriteAllText(target, "private");

        var error = await worker.FailToBuild(Models.WithBuild($"System.IO.File.CreateSymbolicLink(\"fluids.vdb\", \"{target}\"); return Sphere(lib);"));

        Assert.Equal(FailureKind.Crashed, error.Data!.Kind);
        Assert.DoesNotContain("private", error.Message);
    }
}
