using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Diagnostic = Patina.Protocol.Diagnostic;

namespace Patina.Worker;

/// <summary>
/// Refuses calls that a model has no use for, such as reading files, and code that .NET gets wrong
/// (<see cref="VectorElements"/>), with an error that says what to do instead. This
/// helps whoever wrote the model. It is not a security boundary: the sandbox is what stops hostile code.
/// </summary>
internal static class ModelScreen
{
    private const string NotAllowed = "PATINA006";

    private const string Files = "models can't read or write files. Patina saves the part that Build returns. If you need values from a file, put them in the code or make them a [Param]";
    private const string Network = "models can't use the network. Put the values in the code, or make them a [Param]";
    private const string Programs = "models can't start or look at other programs. Do the work in C# with PicoGK";
    private const string Reflection = "models can't inspect or load code while they run. Call the type directly";
    private const string Native = "models can't call system libraries or use raw memory. Use PicoGK and ordinary C#";
    private const string Threads = "models can't start threads or tasks. Use an ordinary loop";
    private const string Machine = "a part must come out the same on every computer, at any time. Use a constant or a [Param]";
    private const string Input = "nobody can type an answer while a model runs. Use a [Param]";
    private const string Window = "models run without a window. Return the voxels from Build, and Patina shows them";
    private const string OwnLibrary = "Patina has already started PicoGK with the right voxel size. Use the Library passed to Build";
    private const string Other = "it is not one of the namespaces a model can use. Models can use System, its Collections, Globalization, Linq, Numerics and Text namespaces, PicoGK and Patina.Sdk";

    private static readonly HashSet<string> AllowedNamespaces =
    [
        "System", "System.Collections", "System.Collections.Concurrent", "System.Collections.Frozen", "System.Collections.Generic",
        "System.Collections.Immutable", "System.Collections.ObjectModel", "System.Globalization", "System.Linq", "System.Numerics",
        "System.Text", "PicoGK", "PicoGK.Shapes", "Patina.Sdk",
        "System.Diagnostics.CodeAnalysis", // Only notes for the compiler.
    ];

    /// <summary>Types outside the allowed namespaces that are harmless and useful.</summary>
    private static readonly HashSet<string> AllowedTypes =
    [
        "System.Diagnostics.Debug",
        "System.Diagnostics.Stopwatch",
        "System.IO.StringReader",
        "System.IO.StringWriter",
        "System.IO.TextReader", // What StringReader is based on.
        "System.IO.TextWriter", // The type of Console.Out and Console.Error.
        "System.Runtime.CompilerServices.CallerArgumentExpressionAttribute",
        "System.Runtime.CompilerServices.CallerLineNumberAttribute",
        "System.Runtime.CompilerServices.CallerMemberNameAttribute",
        "System.Runtime.CompilerServices.MethodImplAttribute",
        "System.Runtime.CompilerServices.MethodImplOptions",
    ];

    /// <summary>Why a namespace is refused. The longest match wins.</summary>
    private static readonly (string Namespace, string Reason)[] RefusedNamespaces =
    [
        ("System.Diagnostics", Programs),
        ("System.Dynamic", Reflection),
        ("System.IO", Files),
        ("System.IO.MemoryMappedFiles", Files),
        ("System.IO.Pipes", Programs),
        ("System.Linq.Expressions", Reflection),
        ("System.Net", Network),
        ("System.Reflection", Reflection),
        ("System.Runtime", Native),
        ("System.Runtime.Loader", Reflection),
        ("System.Threading", Threads),
        ("Microsoft.Win32", Machine),
    ];

    /// <summary>Types refused inside an allowed namespace.</summary>
    private static readonly Dictionary<string, string> RefusedTypes = new()
    {
        ["System.Activator"] = Reflection,
        ["System.AppContext"] = Machine,
        ["System.AppDomain"] = Reflection,
        ["System.Environment"] = Machine,
        ["System.Linq.ParallelEnumerable"] = Threads,
        ["System.Linq.ParallelQuery"] = Threads,
        ["System.OperatingSystem"] = Machine,
        ["System.TimeZoneInfo"] = Machine,
        ["System.Type"] = Reflection,
        ["PicoGK.Viewer"] = Window,
    };

    /// <summary>Members allowed inside a refused type.</summary>
    private static readonly HashSet<string> AllowedMembers = ["System.Environment.NewLine"];

    /// <summary>Members refused inside an allowed type.</summary>
    private static readonly Dictionary<string, string> RefusedMembers = new()
    {
        ["System.Console.In"] = Input,
        ["System.Console.OpenStandardInput"] = Input,
        ["System.Console.Read"] = Input,
        ["System.Console.ReadKey"] = Input,
        ["System.Console.ReadLine"] = Input,
        ["System.DateTime.Now"] = Machine,
        ["System.DateTime.Today"] = Machine,
        ["System.DateTime.UtcNow"] = Machine,
        ["System.DateTimeOffset.Now"] = Machine,
        ["System.DateTimeOffset.UtcNow"] = Machine,
        ["PicoGK.Library.Go"] = Window,
        ["PicoGK.Library.Library"] = OwnLibrary,
    };

    /// <summary>Returns an error for each refused call or line. The code must already compile.</summary>
    public static IReadOnlyList<Diagnostic> Check(CSharpCompilation compilation, SyntaxTree model, CancellationToken cancel)
    {
        var semantics = compilation.GetSemanticModel(model);
        var errors = new List<(Diagnostic Error, string Reason)>();
        foreach (var node in model.GetRoot(cancel).DescendantNodes())
        {
            // "using System.IO;" does nothing on its own, and "var" stands for a type that the right-hand side already names.
            if (node is not (ExpressionSyntax or AttributeSyntax or ConstructorInitializerSyntax)
                || node is IdentifierNameSyntax { IsVar: true }
                || node.FirstAncestorOrSelf<UsingDirectiveSyntax>() is not null)
            {
                continue;
            }
            if (Refuse(semantics, node, compilation.Assembly, cancel) is var (name, reason))
                errors.Add((ModelCompiler.At(NameIn(node).GetLocation(), NotAllowed, $"{name} can't be used in a model, because {reason}."), reason));
        }
        // One call is several nodes: the call itself, then the types it names. The whole call comes first, and is enough.
        return [.. errors.DistinctBy(it => (it.Error.Line, it.Reason)).Select(it => it.Error), .. VectorElements.Check(semantics, model.GetRoot(cancel), cancel)];
    }

    /// <summary>The last name in a call, so that a call written over several lines is reported on the right one.</summary>
    private static SyntaxNode NameIn(SyntaxNode node) => node switch
    {
        InvocationExpressionSyntax it => NameIn(it.Expression),
        MemberAccessExpressionSyntax it => it.Name,
        ConditionalAccessExpressionSyntax it => NameIn(it.WhenNotNull),
        MemberBindingExpressionSyntax it => it.Name,
        QualifiedNameSyntax it => it.Right,
        AliasQualifiedNameSyntax it => it.Name,
        ObjectCreationExpressionSyntax it => NameIn(it.Type),
        AttributeSyntax it => NameIn(it.Name),
        _ => node,
    };

    private static (string Name, string Reason)? Refuse(SemanticModel semantics, SyntaxNode node, IAssemblySymbol own, CancellationToken cancel)
    {
        var symbol = semantics.GetSymbolInfo(node, cancel).Symbol;
        if (symbol is IDynamicTypeSymbol)
            return ("dynamic", Reflection);
        var type = symbol switch
        {
            INamedTypeSymbol named => named,
            IMethodSymbol or IPropertySymbol or IFieldSymbol or IEventSymbol => symbol.ContainingType,
            _ => null,
        };
        if (type is null || SymbolEqualityComparer.Default.Equals(type.ContainingAssembly, own))
            return null;

        // In "File.Delete", the member is what counts.
        if (symbol is INamedTypeSymbol && node.Parent is MemberAccessExpressionSyntax access && access.Expression == node)
            return null;

        type = type.OriginalDefinition;
        var member = symbol is INamedTypeSymbol ? null : symbol;
        var name = Name(type);
        var full = member switch
        {
            null => name,
            IMethodSymbol { MethodKind: MethodKind.Constructor } => $"{name}.{type.Name}",
            _ => $"{name}.{member.Name}",
        };
        var shown = member is null or IMethodSymbol { MethodKind: MethodKind.Constructor } ? name : full;
        return Reason(type, name, full, member) is { } reason ? (shown, reason) : null;
    }

    private static string? Reason(INamedTypeSymbol type, string name, string full, ISymbol? member)
    {
        if (AllowedTypes.Contains(name) || AllowedMembers.Contains(full))
            return null;
        for (var outer = type; outer is not null; outer = outer.ContainingType)
        {
            if (RefusedTypes.TryGetValue(Name(outer), out var refused))
                return refused;
        }
        if (RefusedMembers.TryGetValue(full, out var reason))
            return reason;

        var space = type.ContainingNamespace.ToDisplayString();
        if (!AllowedNamespaces.Contains(space))
        {
            return RefusedNamespaces
                .Where(it => space == it.Namespace || space.StartsWith($"{it.Namespace}.", StringComparison.Ordinal))
                .OrderByDescending(it => it.Namespace.Length)
                .Select(it => it.Reason)
                .FirstOrDefault(Other);
        }
        if (!space.StartsWith("PicoGK", StringComparison.Ordinal))
            return null;
        if (full.Contains("Folder", StringComparison.Ordinal)) // Utils.TempFolder and helpers such as Utils.strHomeFolder.
            return Files;
        if (member is not IMethodSymbol method)
            return null;
        if (method.Parameters.Any(TakesFile))
            return Files;
        return method.Parameters.Select(it => it.Type).Append(method.ReturnType).Any(it => it.ToDisplayString() == "PicoGK.Viewer") ? Window : null;
    }

    // PicoGK names every such parameter after a file or path, as in strFilePath. A rule can't go stale as a list would.
    private static bool TakesFile(IParameterSymbol parameter) => parameter.Type.SpecialType == SpecialType.System_String
        ? parameter.Name.Contains("File", StringComparison.OrdinalIgnoreCase) || parameter.Name.Contains("Path", StringComparison.OrdinalIgnoreCase)
        : parameter.Type.ContainingNamespace?.ToDisplayString() == "System.IO";

    private static string Name(INamedTypeSymbol type) =>
        type.ToDisplayString(SymbolDisplayFormat.FullyQualifiedFormat
            .WithGlobalNamespaceStyle(SymbolDisplayGlobalNamespaceStyle.Omitted)
            .WithGenericsOptions(SymbolDisplayGenericsOptions.None)
            .WithMiscellaneousOptions(SymbolDisplayMiscellaneousOptions.None));
}
