using Patina.Protocol;
using Xunit;

namespace Patina.Worker.Tests;

public class BuildTests
{
    private static readonly string Good = Models.WithBuild("return Sphere(lib);");

    // Exact volume is 4/3 π r³. One percent allows for 0.5 mm voxels on a 10 mm radius.
    [Fact]
    public async Task Measures_a_known_shape()
    {
        await using var worker = await WorkerProcess.Start();

        var result = await worker.Build(Good);

        var exact = 4.0 / 3.0 * Math.PI * 1000.0;
        Assert.InRange(result.VolumeMm3, exact * 0.99, exact * 1.01);
        Assert.InRange(result.Bounds.Max.X - result.Bounds.Min.X, 19.5, 20.5);
        Assert.True(new FileInfo(result.StlPath).Length > 84); // Longer than the header of an STL with no triangles.
        Assert.True(File.Exists(result.VdbPath));
        // Nothing temporary is left behind.
        Assert.Equal(["part.stl", "part.vdb"], Directory.GetFileSystemEntries(worker.OutputFolder).Select(Path.GetFileName).Order());
    }

    [Fact]
    public async Task Builds_the_example_bracket_with_changed_parameters()
    {
        await using var worker = await WorkerProcess.Start();

        var normal = await worker.Build(Models.Bracket);
        var thicker = await worker.Build(Models.Bracket, 0.5, ("Plate", 6));

        Assert.Equal((5, 5), (normal.Parameters[0].Default, normal.Parameters[0].Value));
        Assert.Equal((5, 6), (thicker.Parameters[0].Default, thicker.Parameters[0].Value));
        Assert.Equal(["Plate", "Cell", "Wall"], normal.Parameters.Select(it => it.Name));
        Assert.Equal(1.6, normal.Parameters[2].Default);
        // Exact volume of two t mm plates sharing an edge is 40 (60 t + t (60 - t)). The web between them is 40 (35 - t)²,
        // partly filled by the lattice. The share it fills is the same for both, so the first build predicts the second.
        static double Plates(double t) => 40 * (60 * t + t * (60 - t));
        static double Web(double t) => 40 * (35 - t) * (35 - t);
        var filled = (normal.VolumeMm3 - Plates(5)) / Web(5);
        Assert.InRange(filled, 0.3, 0.7);
        var expected = Plates(6) + filled * Web(6);
        Assert.InRange(thicker.VolumeMm3, expected * 0.99, expected * 1.01);
        Assert.True(thicker.VolumeMm3 > normal.VolumeMm3 * 1.05);
        Assert.InRange(normal.Bounds.Max.X - normal.Bounds.Min.X, 59.5, 60.5);
        Assert.InRange(normal.Bounds.Max.Y - normal.Bounds.Min.Y, 39.5, 40.5);
        Assert.InRange(normal.Bounds.Max.Z - normal.Bounds.Min.Z, 59.5, 60.5);
    }

    [Fact]
    public async Task Compile_errors_say_where_and_why()
    {
        await using var worker = await WorkerProcess.Start();

        var error = await worker.FailToBuild("public class Test : IDesign\n{\n    public Voxels Build(Library lib) => lib.MakeBracket();\n}");

        Assert.Equal(FailureKind.Compile, error.Data!.Kind);
        var diagnostic = Assert.Single(error.Data.Diagnostics!);
        Assert.Equal((3, 45, "CS1061"), (diagnostic.Line, diagnostic.Column, diagnostic.Code));
        Assert.Contains("MakeBracket", diagnostic.Message);
    }

    [Theory]
    [InlineData("public class Test { }", "PATINA001", "IDesign")]
    [InlineData("class A : IDesign { public Voxels Build(Library l) => null; } class B : IDesign { public Voxels Build(Library l) => null; }", "PATINA002", "Only one class")]
    [InlineData("class A : IDesign { public A(int x) { } public Voxels Build(Library l) => null; }", "PATINA003", "constructor")]
    [InlineData("class A : IDesign { [Param(\"X\")] public float X = MathF.Sqrt(2); public Voxels Build(Library l) => null; }", "PATINA004", "constant")]
    [InlineData("class A : IDesign { [Param(\"X\")] public string X = \"\"; public Voxels Build(Library l) => null; }", "PATINA004", "float")]
    [InlineData("class A : IDesign { [Param(\"X\", Min = 5)] public float X = 1; public Voxels Build(Library l) => null; }", "PATINA004", "outside")]
    [InlineData("class A : IDesign { [Param(\"X\")] float X = 1; public Voxels Build(Library l) => null; }", "PATINA004", "public")]
    public void Models_that_break_the_rules_are_explained(string source, string code, string expected)
    {
        var error = Assert.Throws<BuildException>(() => ModelCompiler.Compile(source, TestContext.Current.CancellationToken));

        var diagnostic = Assert.Single(error.Diagnostics!);
        Assert.Equal(code, diagnostic.Code);
        Assert.Contains(expected, diagnostic.Message);
    }

    [Fact]
    public void Models_cannot_use_the_worker()
    {
        var source = Good.Replace("return Sphere(lib);", "Patina.Worker.Builder.Build(null, null, default); return null;");

        Assert.Throws<BuildException>(() => ModelCompiler.Compile(source, TestContext.Current.CancellationToken));
    }

    [Theory]
    [InlineData("Radius", 99, "at most 20 mm")]
    [InlineData("Radius", 0.5, "at least 1 mm")]
    [InlineData("Height", 5, "It has Radius")]
    public async Task Parameters_are_checked_before_the_model_runs(string name, double value, string expected)
    {
        await using var worker = await WorkerProcess.Start();

        var error = await worker.FailToBuild(Good, (name, value));

        Assert.Equal(FailureKind.InvalidParameter, error.Data!.Kind);
        Assert.Contains(expected, error.Message);
    }

    [Theory]
    [InlineData("Console.WriteLine(\"got here\"); int[] a = []; return a[Radius > 0 ? 3 : 0] == 0 ? null : null;", FailureKind.ModelError, "line 7")]
    [InlineData("return null;", FailureKind.ModelError, "returned null")]
    [InlineData("return Voxels.voxSphere(new Library(1f), Vector3.Zero, 10f);", FailureKind.ModelError, "use the Library it is given")]
    [InlineData("return new Voxels(lib);", FailureKind.InvalidOutput, "empty")]
    [InlineData("Environment.FailFast(\"stop\"); return null;", FailureKind.Crashed, "before saving")]
    [InlineData("return Build(lib);", FailureKind.Crashed, "before saving")] // Stack overflow.
    [InlineData("System.Runtime.InteropServices.Marshal.WriteInt32(IntPtr.Zero + 8, 1); return null;", null, "")]
    [InlineData("Environment.Exit(0); return null;", FailureKind.Crashed, "before saving")]
    [InlineData("System.IO.File.WriteAllText(\"part.vdb\", \"not voxels\"); Environment.Exit(0); return null;", FailureKind.InvalidOutput, "can't be read")]
    public async Task The_worker_survives_models_that_fail(string body, FailureKind? kind, string expected)
    {
        await using var worker = await WorkerProcess.Start();

        var error = await worker.FailToBuild(Models.WithBuild(body));

        if (kind is not null)
            Assert.Equal(kind, error.Data!.Kind);
        Assert.Contains(expected, error.Message);
        Assert.Empty(Directory.GetFileSystemEntries(worker.OutputFolder));
        Assert.True((await worker.Build(Good)).VolumeMm3 > 0);
    }

    [Fact]
    public async Task What_a_model_prints_is_only_a_log()
    {
        await using var worker = await WorkerProcess.Start();

        var result = await worker.Build(Models.WithBuild(
            "Console.WriteLine(\"{\\\"VolumeMm3\\\":1}\"); Console.Write(new string('x', 1_000_000)); return Sphere(lib);"));

        Assert.StartsWith("{\"VolumeMm3\":1}", result.Log);
        Assert.InRange(result.Log.Length, 1, 64 * 1024);
        Assert.True(result.VolumeMm3 > 4000);
    }

    [Fact]
    public async Task Models_do_not_see_the_workers_environment()
    {
        Environment.SetEnvironmentVariable("PATINA_TEST_SECRET", "do-not-leak");
        await using var worker = await WorkerProcess.Start();

        var result = await worker.Build(Models.WithBuild(
            "foreach (System.Collections.DictionaryEntry it in Environment.GetEnvironmentVariables()) Console.WriteLine(it.Key + \"=\" + it.Value); return Sphere(lib);"));

        Assert.Contains("DOTNET_ROOT", result.Log);
        Assert.DoesNotContain("do-not-leak", result.Log);
    }

    [Fact]
    public async Task A_link_in_place_of_the_part_is_refused()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Creating links on Windows needs extra rights.");
        await using var worker = await WorkerProcess.Start();

        var error = await worker.FailToBuild(Models.WithBuild(
            "System.IO.File.CreateSymbolicLink(\"part.vdb\", \"/etc/hosts\"); Environment.Exit(0); return null;"));

        Assert.Equal(FailureKind.Crashed, error.Data!.Kind);
    }
}
