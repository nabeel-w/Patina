using System.Numerics;
using System.Runtime.CompilerServices;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Patina.Sdk;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>
/// .NET 10 can set x instead of the element asked for in v[axis] = value, where it knows the vector and the value in advance.
/// That refused a correct direction in <see cref="Plate.Face"/>, and could as well have moved a region (#207).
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
        var root = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(ThisFile())!, "..", "..", ".."));
        string[] folders = ["worker/src", "worker/tools", "examples", "bench", "packages/reference/examples"];
        var made = new[] { "obj", "bin" }.Select(it => $"{Path.DirectorySeparatorChar}{it}{Path.DirectorySeparatorChar}").ToArray();
        var files = folders.SelectMany(it => Directory.EnumerateFiles(Path.Combine(root, it), "*.cs", SearchOption.AllDirectories))
            .Where(it => !made.Any(it.Contains)).ToArray();
        Assert.True(files.Length > 100, $"Only {files.Length} files were found in {root}.");
        Assert.Empty(Setting(files.Select(it => (it, File.ReadAllText(it)))));
    }

    [Fact]
    public void The_search_finds_each_way_to_set_an_element()
    {
        const string code = """
            class Example
            {
                Vector3 _field;
                void Set(Vector3[] many, float[] numbers, Vector2 flat, int i)
                {
                    var v = Vector3.Zero;
                    v[i] = 1;
                    v[i] += 1;
                    flat[i]++;
                    _field[i] = numbers[i] = 2;
                    many[i][1] = 3;
                    (v[i], numbers[i]) = (1, 2);
                    numbers[i] = v[i];
                    many[i] = v;
                    many[i].X = 4;
                }
            }
            """;
        Assert.Equal([7, 8, 9, 10, 11, 12], Setting([("Example.cs", code)]).Select(it => int.Parse(it.Split(':')[1])));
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
            var meaning = compilation.GetSemanticModel(tree);
            return tree.GetRoot().DescendantNodes().OfType<ElementAccessExpressionSyntax>()
                .Where(it => IsSet(it) && meaning.GetTypeInfo(it.Expression).Type is { Name: "Vector2" or "Vector3" or "Vector4" } type
                    && type.ContainingNamespace.ToString() == "System.Numerics")
                .Select(it => $"{Path.GetFileName(tree.FilePath)}:{it.GetLocation().GetLineSpan().StartLinePosition.Line + 1}: {it.Parent}");
        })];
    }

    private static bool IsSet(ElementAccessExpressionSyntax it) => it.Parent switch
    {
        AssignmentExpressionSyntax set => set.Left == it,
        PostfixUnaryExpressionSyntax or PrefixUnaryExpressionSyntax { RawKind: (int)SyntaxKind.PreIncrementExpression or (int)SyntaxKind.PreDecrementExpression } => true,
        ArgumentSyntax { Parent: TupleExpressionSyntax { Parent: AssignmentExpressionSyntax set } tuple } => set.Left == tuple,
        _ => false,
    };

    private static string ThisFile([CallerFilePath] string path = "") => path;
}
