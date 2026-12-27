using System.Text;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.Emit;
using Microsoft.CodeAnalysis.Text;
using Patina.Protocol;
using Patina.Sdk;
using Diagnostic = Patina.Protocol.Diagnostic;

namespace Patina.Worker;

/// <summary>A compiled model, and what was learned from its code without running it.</summary>
public sealed record CompiledModel(byte[] Assembly, string TypeName, MaxSize MaxSize, IReadOnlyList<ModelParameter> Parameters);

/// <summary>Turns a model file into an assembly. Never loads or runs it.</summary>
public static class ModelCompiler
{
    private const int MostDiagnostics = 50;

    // Lets a model leave out the usual usings. It is a separate file, so line numbers are not affected.
    private const string CommonUsings = """
        global using System;
        global using System.Collections.Generic;
        global using System.Linq;
        global using System.Numerics;
        global using Patina.Sdk;
        global using PicoGK;
        """;

    private static readonly CSharpParseOptions ParseOptions = new(LanguageVersion.Latest);

    // .NET, PicoGK and Patina.Sdk are all a model can use.
    private static readonly Lazy<IReadOnlyList<MetadataReference>> References = new(() =>
    [
        .. Directory.GetFiles(Path.Combine(AppContext.BaseDirectory, "refs"), "*.dll")
            .Append(typeof(IDesign).Assembly.Location)
            .Append(typeof(PicoGK.Library).Assembly.Location)
            .Select(path => MetadataReference.CreateFromFile(path)),
    ]);

    /// <param name="screen">Only tests turn this off, to try code that <see cref="ModelScreen"/> would refuse.</param>
    public static CompiledModel Compile(string source, bool screen, CancellationToken cancel)
    {
        var model = Parse(source, cancel);
        var compilation = CSharpCompilation.Create(
            "PatinaModel",
            [Parse(CommonUsings, cancel), model],
            References.Value,
            new CSharpCompilationOptions(
                OutputKind.DynamicallyLinkedLibrary,
                optimizationLevel: OptimizationLevel.Release,
                nullableContextOptions: NullableContextOptions.Annotations));

        using var assembly = new MemoryStream();
        // Embedded debug information gives line numbers when a model throws.
        var emitted = compilation.Emit(
            assembly, options: new EmitOptions(debugInformationFormat: DebugInformationFormat.Embedded), cancellationToken: cancel);
        if (!emitted.Success)
        {
            throw Failure([.. emitted.Diagnostics
                .Where(diagnostic => diagnostic.Severity == DiagnosticSeverity.Error)
                .Select(diagnostic => At(diagnostic.Location, diagnostic.Id, diagnostic.GetMessage()))]);
        }

        if (screen && ModelScreen.Check(compilation, model, cancel) is { Count: > 0 } refused)
            throw Failure(refused);

        var (typeName, maxSize, parameters) = ModelReader.Read(compilation, model, cancel);
        return new CompiledModel(assembly.ToArray(), typeName, maxSize, parameters);
    }

    private static SyntaxTree Parse(string source, CancellationToken cancel) =>
        CSharpSyntaxTree.ParseText(SourceText.From(source, Encoding.UTF8), ParseOptions, "Model.cs", cancel);

    internal static Diagnostic At(Location location, string code, string message)
    {
        // Ignores #line, which could otherwise point somewhere else.
        var start = location.GetLineSpan().StartLinePosition;
        return new Diagnostic { Line = start.Line + 1, Column = start.Character + 1, Code = code, Message = message };
    }

    internal static BuildException Failure(IReadOnlyList<Diagnostic> all)
    {
        var count = all.Count == 1 ? "1 compile error" : $"{all.Count} compile errors";
        return new BuildException(FailureKind.Compile, $"The model has {count}. Fix the code and build again.")
        {
            Diagnostics = [.. all.OrderBy(error => (error.Line, error.Column)).Take(MostDiagnostics)],
        };
    }
}
