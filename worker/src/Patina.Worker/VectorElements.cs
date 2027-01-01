using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Diagnostic = Patina.Protocol.Diagnostic;

namespace Patina.Worker;

/// <summary>
/// Finds code that sets an element of a vector by its index, as in v[axis] = value. Where .NET 10 knows the vector and the
/// value in advance, it can set x whatever the index is, without a word (#207, dotnet/runtime #140155). A model would then
/// have another shape than its code says (#279). When .NET has the fix, this can go.
/// </summary>
internal static class VectorElements
{
    private const string SetByIndex = "PATINA009";

    private static readonly Dictionary<string, string[]> Elements = new()
    {
        ["Vector2"] = ["X", "Y"],
        ["Vector3"] = ["X", "Y", "Z"],
        ["Vector4"] = ["X", "Y", "Z", "W"],
        ["Quaternion"] = ["X", "Y", "Z", "W"],
    };

    /// <summary>An error for each place, which says what to write instead.</summary>
    public static IEnumerable<Diagnostic> Check(SemanticModel semantics, SyntaxNode root, CancellationToken cancel) =>
        from it in Set(semantics, root, cancel)
        let parts = Elements[it.Type].Select((name, i) => $"axis == {i} ? value : v.{name}")
        select ModelCompiler.At(it.Node.GetLocation(), SetByIndex,
            $"a model can't set an element of a {it.Type} by its index, because .NET 10 has a fault that can set X instead, without an error. "
            + $"Instead of v[axis] = value, write v = new {it.Type}({string.Join(", ", parts)}). If the axis is always the same, write v.{Elements[it.Type][^1]} = value.");

    /// <summary>The places, with the name of the type. Code that doesn't compile can be searched too.</summary>
    public static IEnumerable<(SyntaxNode Node, string Type)> Set(SemanticModel semantics, SyntaxNode root, CancellationToken cancel)
    {
        foreach (var node in root.DescendantNodes())
        {
            var type = node switch
            {
                ElementAccessExpressionSyntax it when IsSet(it) => semantics.GetTypeInfo(it.Expression, cancel).Type,
                // new Vector3 { [axis] = value }
                ImplicitElementAccessSyntax it when IsSet(it) => semantics.GetSymbolInfo(it, cancel).Symbol?.ContainingType,
                // v.WithElement(axis, value), which is how the index sets it.
                InvocationExpressionSyntax it when semantics.GetSymbolInfo(it, cancel).Symbol is IMethodSymbol { Name: "WithElement" } method => method.ReturnType,
                _ => null,
            };
            if (type is not null && Elements.ContainsKey(type.Name) && type.ContainingNamespace?.ToDisplayString() == "System.Numerics")
                yield return (node, type.Name);
        }
    }

    private static bool IsSet(SyntaxNode node)
    {
        // (v[0], other) = (1, 2)
        while (node.Parent is ParenthesizedExpressionSyntax or TupleExpressionSyntax or ArgumentSyntax { Parent: TupleExpressionSyntax })
            node = node.Parent;
        return node.Parent switch
        {
            AssignmentExpressionSyntax it => it.Left == node,
            ForEachVariableStatementSyntax it => it.Variable == node,
            PostfixUnaryExpressionSyntax it => it.RawKind is (int)SyntaxKind.PostIncrementExpression or (int)SyntaxKind.PostDecrementExpression,
            PrefixUnaryExpressionSyntax it => it.RawKind is (int)SyntaxKind.PreIncrementExpression or (int)SyntaxKind.PreDecrementExpression,
            _ => false,
        };
    }
}
