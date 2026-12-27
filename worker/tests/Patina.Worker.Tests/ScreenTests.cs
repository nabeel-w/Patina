using Patina.Protocol;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>Screening gives early, helpful errors. That it can be got around is expected: see <see cref="SandboxTests"/>.</summary>
public class ScreenTests
{
    [Theory]
    [InlineData("System.IO.File.ReadAllText(\"a\");", "System.IO.File.ReadAllText", "[Param]")]
    [InlineData("new System.IO.FileStream(\"a\", System.IO.FileMode.Open);", "System.IO.FileStream", "[Param]")]
    [InlineData("new System.Net.Http.HttpClient();", "System.Net.Http.HttpClient", "network")]
    [InlineData("System.Net.Dns.GetHostName();", "System.Net.Dns.GetHostName", "network")]
    [InlineData("System.Diagnostics.Process.Start(\"ls\");", "System.Diagnostics.Process.Start", "other programs")]
    [InlineData("GetType().GetMethods();", "System.Type.GetMethods", "inspect")]
    [InlineData("System.Reflection.Assembly.Load(\"a\");", "System.Reflection.Assembly.Load", "inspect")]
    [InlineData("Activator.CreateInstance<Test>();", "System.Activator.CreateInstance", "inspect")]
    [InlineData("dynamic a = 1;", "dynamic", "inspect")]
    [InlineData("System.Runtime.InteropServices.Marshal.AllocHGlobal(1);", "System.Runtime.InteropServices.Marshal.AllocHGlobal", "system libraries")]
    [InlineData("a(); [System.Runtime.InteropServices.DllImport(\"libc\")] static extern int a();", "System.Runtime.InteropServices.DllImportAttribute", "system libraries")]
    [InlineData("new System.Threading.Thread(() => { }).Start();", "System.Threading.Thread.Start", "ordinary loop")]
    [InlineData("System.Threading.Tasks.Parallel.For(0, 1, i => { });", "System.Threading.Tasks.Parallel.For", "ordinary loop")]
    [InlineData("Environment.Exit(0);", "System.Environment.Exit", "constant")]
    [InlineData("_ = Environment.ProcessorCount;", "System.Environment.ProcessorCount", "constant")]
    [InlineData("Console.ReadLine();", "System.Console.ReadLine", "[Param]")]
    [InlineData("new System.Xml.XmlDocument();", "System.Xml.XmlDocument", "namespaces a model can use")]
    [InlineData("Library.Go(1, () => { });", "PicoGK.Library.Go", "without a window")]
    [InlineData("Library.oViewer();", "PicoGK.Library.oViewer", "without a window")]
    [InlineData("new Library(1);", "PicoGK.Library", "passed to Build")]
    [InlineData("Sphere(lib).SaveToVdbFile(\"a\");", "PicoGK.Voxels.SaveToVdbFile", "Patina saves the part")]
    [InlineData("Sphere(lib).mshAsMesh().SaveToStlFile(\"a\");", "PicoGK.Mesh.SaveToStlFile", "Patina saves the part")]
    [InlineData("Voxels.voxFromVdbFile(lib, \"a\");", "PicoGK.Voxels.voxFromVdbFile", "Patina saves the part")]
    [InlineData("Mesh.mshFromStlFile(\"a\");", "PicoGK.Mesh.mshFromStlFile", "Patina saves the part")]
    [InlineData("using var a = new Utils.TempFolder();", "PicoGK.Utils.TempFolder", "Patina saves the part")]
    [InlineData("Utils.strHomeFolder();", "PicoGK.Utils.strHomeFolder", "Patina saves the part")]
    [InlineData("_ = Library.strLogFolder;", "PicoGK.Library.strLogFolder", "Patina saves the part")]
    [InlineData("new[] { 1 }.AsParallel().ForAll(i => { });", "System.Linq.ParallelEnumerable.ForAll", "ordinary loop")]
    [InlineData("_ = DateTime.Now;", "System.DateTime.Now", "same on every computer")]
    [InlineData("OperatingSystem.IsMacOS();", "System.OperatingSystem.IsMacOS", "same on every computer")]
    [InlineData("new LogFile();", "PicoGK.LogFile", "Patina saves the part")]
    public void Refused_calls_are_named_and_explained(string call, string name, string advice)
    {
        var error = Assert.Single(Refusals(Models.WithBuild($"{call} return Sphere(lib);")));

        Assert.Equal(("PATINA006", 8), (error.Code, error.Line));
        Assert.StartsWith($"{name} can't be used in a model, because ", error.Message);
        Assert.Contains(advice, error.Message);
    }

    [Theory]
    [InlineData("using F = System.IO.File;", "F.Delete(\"a\");")]
    [InlineData("using static System.IO.File;", "Delete(\"a\");")]
    [InlineData("using System.IO;", "global::System.IO.File.Delete(\"a\");")]
    [InlineData("using System.IO;", "Action<string> a = File.Delete; a(\"a\");")]
    public void Another_way_to_write_a_call_makes_no_difference(string directive, string call)
    {
        var error = Assert.Single(Refusals($"{directive}\n{Models.WithBuild($"{call} return Sphere(lib);")}"));

        Assert.StartsWith("System.IO.File.Delete ", error.Message);
    }

    [Fact]
    public void A_call_over_several_lines_is_reported_once_where_its_name_is()
    {
        var error = Assert.Single(Refusals(Models.WithBuild("Sphere(lib)\n.mshAsMesh()\n.SaveToStlFile(\n\"a\"); return null;")));

        Assert.Equal((10, 2), (error.Line, error.Column));
    }

    [Fact]
    public void Every_refused_line_is_listed()
    {
        var errors = Refusals(Models.WithBuild("var a = System.IO.File.ReadAllText(\"a\").Length;\nEnvironment.Exit(a); return null;"));

        Assert.Equal([8, 9], errors.Select(it => it.Line));
    }

    [Theory]
    [InlineData("Console.WriteLine(1); Console.Error.WriteLine($\"{Radius:F1}\"); Console.Out.Flush();")]
    [InlineData("var a = new List<float> { 1, 2 }.Where(it => it > 1).Select(MathF.Sqrt).ToArray(); Array.Sort(a);")]
    [InlineData("var a = System.Diagnostics.Stopwatch.StartNew(); Console.WriteLine(a.Elapsed.TotalSeconds);")]
    [InlineData("var a = new System.Text.StringBuilder().Append(1.5.ToString(System.Globalization.CultureInfo.InvariantCulture)).ToString();")]
    [InlineData("using System.IO.TextReader a = new System.IO.StringReader(\"1\"); Console.WriteLine(a.ReadLine() + Environment.NewLine);")]
    [InlineData("static bool a([System.Diagnostics.CodeAnalysis.NotNullWhen(true)] out string? b) { b = null; return false; } a(out _);")]
    [InlineData("static void a(float b, [System.Runtime.CompilerServices.CallerArgumentExpression(nameof(b))] string c = \"\") { } a(1);")]
    [InlineData("var a = new Random(1).NextSingle(); if (a > 2) throw new ArgumentException(nameof(Radius)); GC.Collect();")]
    [InlineData("var a = Matrix4x4.CreateRotationX(1); Library.Log(\"{0}\", Vector3.Transform(Vector3.One, a)); (int X, int Y) b = (1, 2);")]
    [InlineData("using var a = Sphere(lib); a.BoolSubtract(Voxels.voxSphere(lib, Vector3.Zero, 2)); a.Offset(1); a.CalculateProperties(out var b, out var c);")]
    [InlineData("[System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.AggressiveInlining)] static int a() => 1; a();")]
    public void Ordinary_code_is_accepted(string code)
    {
        Assert.Empty(Refusals(Models.WithBuild($"{code} return Sphere(lib);")));
    }

    /// <summary>The bracket, and every example that agents are shown. An example must not teach something we refuse.</summary>
    [Fact]
    public void Our_own_examples_are_accepted()
    {
        Assert.Empty(Refusals(Models.Bracket));

        var examples = Directory.GetFiles(Path.Combine(Models.Repository, "packages/reference/examples"), "*.cs");
        Assert.NotEmpty(examples);
        const string design = "[MaxSize(1, 1, 1)] public class Design : IDesign { public Voxels Build(Library lib) => null; }";
        Assert.All(examples, it => Assert.Empty(Refusals($"{File.ReadAllText(it)}\n{design}")));
    }

    [Fact]
    public async Task Nothing_runs_when_a_call_is_refused()
    {
        Assert.SkipUnless(OperatingSystem.IsMacOS(), "The real worker needs a sandbox.");
        await using var worker = await WorkerProcess.Start();

        var error = await worker.FailToBuild(Models.WithBuild("Console.WriteLine(\"ran\"); Environment.Exit(0); return null;"));

        Assert.Equal(FailureKind.Compile, error.Data!.Kind);
        Assert.Null(error.Data.Log);
        Assert.Empty(Directory.GetFileSystemEntries(worker.OutputFolder));
    }

    /// <summary>What screening says. A model that doesn't compile fails the test.</summary>
    private static IReadOnlyList<Diagnostic> Refusals(string source)
    {
        try
        {
            ModelCompiler.Compile(source, screen: true, TestContext.Current.CancellationToken);
            return [];
        }
        catch (BuildException error)
        {
            Assert.All(error.Diagnostics!, it => Assert.True(it.Code == "PATINA006", $"line {it.Line}: {it.Code} {it.Message}"));
            return error.Diagnostics!;
        }
    }
}
