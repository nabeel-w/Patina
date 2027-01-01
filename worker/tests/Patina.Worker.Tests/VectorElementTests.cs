using System.Numerics;
using System.Runtime.CompilerServices;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Patina.Sdk;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>
/// .NET 10 can set x instead of the element asked for in v[axis] = value, where it knows the vector and the value in advance.
/// That refused a correct direction in <see cref="Plate.Face"/>, and could as well have moved a region (#207), or given a model another shape than it says (#279).
/// </summary>
public sealed class VectorElementTests
{
    // Optimised from the first call, with everything but the axis known in advance, which is where .NET gets v[axis] = 9 wrong.
    [MethodImpl(MethodImplOptions.NoInlining | MethodImplOptions.AggressiveOptimization)]
    private static Vector3 Known(int axis) => new Vector3(5, 6, 7).With(axis, 9);

    [Fact]
    public void With_sets_the_element_that_it_is_asked_for()
    {
        Assert.Equal(new(9, 6, 7), Known(0));
        Assert.Equal(new(5, 9, 7), Known(1));
        Assert.Equal(new(5, 6, 9), Known(2));
        Assert.Throws<ArgumentOutOfRangeException>(() => Known(3));
    }

    [Fact]
    public void No_code_sets_an_element_of_a_vector_by_its_index()
    {
        // The compiler says what each name is, because points[i] = p and at[axis] += 1 are fine for an array.
        // Patina's own models too, because agents and people copy from them.
        var root = Models.Repository;
        string[] folders = ["worker/src", "worker/tools", "examples", "bench", "packages/reference/examples"];
        var made = new[] { "obj", "bin" }.Select(it => $"{Path.DirectorySeparatorChar}{it}{Path.DirectorySeparatorChar}").ToArray();
        var files = folders.SelectMany(it => Directory.EnumerateFiles(Path.Combine(root, it), "*.cs", SearchOption.AllDirectories))
            .Where(it => !made.Any(it.Contains)).ToArray();
        Assert.True(files.Length > 100, $"Only {files.Length} files were found in {root}.");
        Assert.Empty(Setting(files.Select(it => (it, File.ReadAllText(it)))));
    }

    [Theory]
    [InlineData("v[i] = 1;")]
    [InlineData("v[i] += 1;")]
    [InlineData("v[i]++;")]
    [InlineData("--v[i];")]
    [InlineData("v[2] = 1;")]
    [InlineData("many[i][1] = many[i].X = 3;")]
    [InlineData("numbers[i] = v[i] = 2;")]
    [InlineData("(v[i], numbers[i]) = (1, 2);")]
    [InlineData("((numbers[i], v[i]), i) = ((1, 2), 3);")]
    [InlineData("v = new Vector3 { [i] = 1 };")]
    [InlineData("v = v.WithElement(i, 1);")]
    [InlineData("var flat = Vector2.Zero; flat[i] = 1;")]
    [InlineData("var four = Vector4.Zero; four[i] = 1;")]
    [InlineData("var turn = Quaternion.Identity; turn[i] = 1;")]
    [InlineData("var box = new BBox3(v, v); box.vecMin[i] = 1;")]
    public void A_model_that_sets_an_element_by_its_index_is_refused(string code)
    {
        var error = Assert.Single(Refused(code));
        Assert.Equal(("PATINA009", 9), (error.Code, error.Line));
        Assert.Contains("by its index, because .NET 10 has a fault", error.Message);
    }

    [Theory]
    [InlineData("v.Z = v[i]; v = v with { X = 1 };")]
    [InlineData("numbers[i] = 1; numbers[i]++; many[i] = v; many[i].Y += 1;")]
    [InlineData("var all = new Dictionary<int, Vector3> { [i] = v }; all[i] = v;")]
    [InlineData("var turn = Matrix4x4.Identity; turn[1, 2] = 1;")]
    public void Other_code_that_looks_like_it_is_accepted(string code) => Assert.Empty(Refused(code));

    [Fact]
    public void The_error_says_what_to_write_instead()
    {
        Assert.Contains("write v = new Vector3(axis == 0 ? value : v.X, axis == 1 ? value : v.Y, axis == 2 ? value : v.Z). If the axis is always the same, write v.Z = value.",
            Refused("v[i] = 1;")[0].Message);
        // And that is accepted.
        Assert.Empty(Refused("var (axis, value) = (2, 1f); v = new Vector3(axis == 0 ? value : v.X, axis == 1 ? value : v.Y, axis == 2 ? value : v.Z); v.Z = value;"));
    }

    /// <summary>What a model is told whose line 9 is this code.</summary>
    private static IReadOnlyList<Protocol.Diagnostic> Refused(string code)
    {
        var model = Models.WithBuild($"var v = Vector3.Zero; var (i, numbers, many) = (1, new float[3], new Vector3[3]);\n{code}\nreturn Sphere(lib);");
        try
        {
            ModelCompiler.Compile(model, screen: true, TestContext.Current.CancellationToken);
            return [];
        }
        catch (BuildException error)
        {
            return error.Diagnostics!;
        }
    }

    /// <summary>The file, line and code of each place that sets an element of a vector by its index.</summary>
    private static string[] Setting(IEnumerable<(string Path, string Code)> files)
    {
        // What the projects get from ImplicitUsings. Code that doesn't compile here, for want of a package, can still be searched.
        const string usings = "global using System; global using System.Collections.Generic; global using System.IO; global using System.Linq; global using System.Numerics; global using System.Threading; global using System.Threading.Tasks;";
        var trees = files.Append(("Usings.cs", usings)).Select(it => CSharpSyntaxTree.ParseText(it.Item2, path: it.Item1)).ToArray();
        var references = ((string)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES")!).Split(Path.PathSeparator)
            .Where(it => !Path.GetFileName(it).StartsWith("Patina.", StringComparison.OrdinalIgnoreCase))
            .Select(it => MetadataReference.CreateFromFile(it));
        var compilation = CSharpCompilation.Create("search", trees, references, new(OutputKind.DynamicallyLinkedLibrary, allowUnsafe: true));
        return [.. trees.SelectMany(tree =>
        {
            return VectorElements.Set(compilation.GetSemanticModel(tree), tree.GetRoot(), default)
                .Select(it => $"{Path.GetFileName(tree.FilePath)}:{it.Node.GetLocation().GetLineSpan().StartLinePosition.Line + 1}: {it.Node.Parent}");
        })];
    }
}
