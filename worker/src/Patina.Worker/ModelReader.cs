using System.Globalization;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Patina.Sdk;
using Diagnostic = Patina.Protocol.Diagnostic;

namespace Patina.Worker;

/// <summary>A [Param] field. Min and Max are infinite when there is no limit.</summary>
public sealed record ModelParameter(
    string Name, string Label, string? Unit, double Min, double Max, double Default, SpecialType Type);

/// <summary>
/// Finds the design class and its parameters in the compiler's view of the code. Reading them here, instead of asking
/// the running model, means that generated code can't misreport them.
/// </summary>
internal static class ModelReader
{
    private const string NoDesign = "PATINA001";
    private const string SeveralDesigns = "PATINA002";
    private const string BadDesign = "PATINA003";
    private const string BadParameter = "PATINA004";
    private const string BadSize = "PATINA005";
    private const string LostRegions = "PATINA007";
    private const string LostFluids = "PATINA008";

    public static (string TypeName, MaxSize MaxSize, IReadOnlyList<ModelParameter> Parameters) Read(
        CSharpCompilation compilation, SyntaxTree tree, CancellationToken cancel)
    {
        var semantics = compilation.GetSemanticModel(tree);
        var contract = compilation.GetTypeByMetadataName(typeof(IDesign).FullName!)!;
        var designs = tree.GetRoot(cancel).DescendantNodes()
            .OfType<TypeDeclarationSyntax>()
            .Select(node => semantics.GetDeclaredSymbol(node, cancel))
            .OfType<INamedTypeSymbol>()
            .Distinct<INamedTypeSymbol>(SymbolEqualityComparer.Default)
            .Where(type => type is { IsAbstract: false, TypeKind: TypeKind.Class }
                && type.AllInterfaces.Contains(contract, SymbolEqualityComparer.Default))
            .ToList();

        if (designs.Count == 0)
        {
            throw ModelCompiler.Failure([ModelCompiler.At(tree.GetRoot(cancel).GetLocation(), NoDesign,
                "The model needs a class that implements IDesign, such as \"public sealed class Bracket : IDesign\".")]);
        }
        if (designs.Count > 1)
        {
            throw ModelCompiler.Failure([ModelCompiler.At(designs[1].Locations[0], SeveralDesigns,
                $"Only one class can implement IDesign, but both {designs[0].Name} and {designs[1].Name} do.")]);
        }

        var design = designs[0];
        var errors = new List<Diagnostic>();
        if (design.IsGenericType || design.ContainingType is not null
            || !design.InstanceConstructors.Any(it => it is { Parameters.Length: 0, DeclaredAccessibility: Accessibility.Public }))
        {
            errors.Add(ModelCompiler.At(design.Locations[0], BadDesign,
                $"{design.Name} must be a plain class, not nested or generic, with a public constructor that takes nothing."));
        }

        var declared = Lineage(design).SelectMany(it => it.GetAttributes()).FirstOrDefault(it => it.AttributeClass?.ToDisplayString() == typeof(MaxSizeAttribute).FullName);
        double[] sides = declared is null ? [] : [.. declared.ConstructorArguments.Select(it => it.Value as double? ?? 0)];
        if (sides.Length != 3 || !sides.All(side => double.IsFinite(side) && side > 0))
        {
            errors.Add(ModelCompiler.At(design.Locations[0], BadSize,
                $"{design.Name} must declare the largest box it can ever fill, in mm, such as \"[MaxSize(60, 40, 60)]\" above the class."));
        }

        var parameters = new List<ModelParameter>();
        // A field in a base class with the same name is hidden, so only the first counts.
        foreach (var field in Fields(design).DistinctBy(it => it.Name))
        {
            var attribute = field.GetAttributes().FirstOrDefault(it => it.AttributeClass?.ToDisplayString() == typeof(ParamAttribute).FullName);
            if (attribute is null)
                continue;
            if (Parameter(field, attribute, compilation, cancel, out var parameter) is { } problem)
                errors.Add(ModelCompiler.At(field.Locations[0], BadParameter, $"{field.Name} {problem}"));
            else
                parameters.Add(parameter!);
        }
        if (MarksLost(typeof(Regions), nameof(IDesign.Regions), design, contract, tree, semantics, cancel) is { } lost)
        {
            errors.Add(ModelCompiler.At(lost, LostRegions,
                $"Patina can't see these regions, because they aren't in the property that it reads. Write \"public Regions Regions {{ get; }} = new();\" in {design.Name}, and mark every region with that."));
        }
        if (MarksLost(typeof(Fluids), nameof(IDesign.Fluids), design, contract, tree, semantics, cancel) is { } lostFluid)
        {
            errors.Add(ModelCompiler.At(lostFluid, LostFluids,
                $"Patina can't see these fluids, because they aren't in the property that it reads. Write \"public Fluids Fluids {{ get; }} = new();\" in {design.Name}, and mark every fluid and opening with that."));
        }
        if (errors.Count > 0)
            throw ModelCompiler.Failure(errors);

        return (design.ToDisplayString(SymbolDisplayFormat.CSharpErrorMessageFormat), new MaxSize(sides[0], sides[1], sides[2]), parameters);
    }

    /// <summary>
    /// Where the model makes Regions without implementing IDesign.Regions, or null. The same for Fluids. A field instead of a
    /// property compiles, but the interface then says that there are none.
    /// </summary>
    private static Location? MarksLost(
        Type marks, string member, INamedTypeSymbol design, INamedTypeSymbol contract, SyntaxTree tree, SemanticModel semantics, CancellationToken cancel)
    {
        var property = contract.GetMembers(member).Single();
        var implemented = design.FindImplementationForInterfaceMember(property);
        if (implemented is not null && !SymbolEqualityComparer.Default.Equals(implemented.ContainingType, contract))
            return null;
        return tree.GetRoot(cancel).DescendantNodes().OfType<BaseObjectCreationExpressionSyntax>()
            .FirstOrDefault(it => semantics.GetTypeInfo(it, cancel).Type?.ToDisplayString() == marks.FullName)?.GetLocation();
    }

    private static IEnumerable<IFieldSymbol> Fields(INamedTypeSymbol design)
    {
        return Lineage(design).SelectMany(type => type.GetMembers().OfType<IFieldSymbol>());
    }

    /// <summary>The class, then the classes it is based on.</summary>
    private static IEnumerable<INamedTypeSymbol> Lineage(INamedTypeSymbol design)
    {
        for (var type = design; type is { SpecialType: SpecialType.None }; type = type.BaseType)
            yield return type;
    }

    /// <summary>Returns what is wrong with the field, or null and the parameter.</summary>
    private static string? Parameter(
        IFieldSymbol field, AttributeData attribute, Compilation compilation, CancellationToken cancel, out ModelParameter? parameter)
    {
        parameter = null;
        if (field.DeclaredAccessibility != Accessibility.Public || field.IsStatic || field.IsReadOnly || field.IsConst)
            return "must be public, and can't be static, readonly or const, because Patina sets it before each build.";
        if (field.Type.SpecialType is not (SpecialType.System_Single or SpecialType.System_Double or SpecialType.System_Int32))
            return "must be a float, double or int.";

        var options = attribute.NamedArguments.ToDictionary(it => it.Key, it => it.Value.Value);
        var min = Tidy(options.GetValueOrDefault(nameof(ParamAttribute.Min)) as double? ?? double.NegativeInfinity);
        var max = Tidy(options.GetValueOrDefault(nameof(ParamAttribute.Max)) as double? ?? double.PositiveInfinity);
        if (!(min <= max))
            return "has a Min that is larger than its Max.";

        // Setting it in a constructor isn't enough. Patina would not see that value, and would replace it.
        if (field.DeclaringSyntaxReferences[0].GetSyntax(cancel) is not VariableDeclaratorSyntax { Initializer.Value: { } value }
            || compilation.GetSemanticModel(value.SyntaxTree).GetConstantValue(value, cancel) is not { HasValue: true } constant
            || !TryNumber(constant.Value, out var start))
        {
            return "must start with a constant number, such as \"= 5f\", because Patina reads it without running the model.";
        }
        if (start < min || start > max)
            return "starts outside its own Min and Max.";

        parameter = new ModelParameter(
            field.Name,
            attribute.ConstructorArguments[0].Value as string ?? field.Name,
            options.GetValueOrDefault(nameof(ParamAttribute.Unit)) as string,
            min, max, start, field.Type.SpecialType);
        return null;
    }

    // Limits are stored as double, so one written as 1.6f arrives as 1.600000023841858 and would exclude 1.6.
    private static double Tidy(double limit) =>
        double.IsFinite(limit) && (float)limit == limit && TryNumber((float)limit, out var tidy) ? tidy : limit;

    // Going through text turns 1.6f into 1.6 instead of 1.600000023841858.
    private static bool TryNumber(object? value, out double number) =>
        double.TryParse(Convert.ToString(value, CultureInfo.InvariantCulture), CultureInfo.InvariantCulture, out number)
        && double.IsFinite(number);
}
