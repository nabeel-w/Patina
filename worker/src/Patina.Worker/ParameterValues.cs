using System.Globalization;
using Microsoft.CodeAnalysis;
using Patina.Protocol;

namespace Patina.Worker;

internal static class ParameterValues
{
    /// <summary>Combines the requested values with the defaults. Refuses unknown names and values outside the limits.</summary>
    public static IReadOnlyList<Parameter> Resolve(
        IReadOnlyList<ModelParameter> parameters, IReadOnlyDictionary<string, double> requested)
    {
        foreach (var name in requested.Keys.Where(name => parameters.All(it => it.Name != name)))
        {
            var known = parameters.Count == 0 ? "It has none." : $"It has {string.Join(", ", parameters.Select(it => it.Name))}.";
            throw Invalid($"The model has no parameter called \"{name}\". {known}");
        }
        return [.. parameters.Select(it => Resolve(it, requested.TryGetValue(it.Name, out var value) ? value : it.Default))];
    }

    private static Parameter Resolve(ModelParameter parameter, double value)
    {
        var unit = parameter.Unit is null ? "" : $" {parameter.Unit}";
        if (value < parameter.Min)
            throw Invalid($"{parameter.Name} is {Text(value)}{unit}, but must be at least {Text(parameter.Min)}{unit}.");
        if (value > parameter.Max)
            throw Invalid($"{parameter.Name} is {Text(value)}{unit}, but must be at most {Text(parameter.Max)}{unit}.");
        if (parameter.Type == SpecialType.System_Int32 && value != Math.Truncate(value))
            throw Invalid($"{parameter.Name} is {Text(value)}{unit}, but must be a whole number.");
        var largest = parameter.Type switch
        {
            SpecialType.System_Int32 => int.MaxValue,
            SpecialType.System_Single => float.MaxValue,
            _ => double.MaxValue,
        };
        if (!(Math.Abs(value) <= largest))
            throw Invalid($"{parameter.Name} is {Text(value)}{unit}, which is too large. Use a smaller number.");
        return new Parameter
        {
            Name = parameter.Name,
            Label = parameter.Label,
            Unit = parameter.Unit,
            Min = double.IsFinite(parameter.Min) ? parameter.Min : null,
            Max = double.IsFinite(parameter.Max) ? parameter.Max : null,
            Default = parameter.Default,
            Value = value,
            Whole = parameter.Type == SpecialType.System_Int32 ? true : null,
        };
    }

    private static string Text(double value) => value.ToString(CultureInfo.InvariantCulture);

    private static BuildException Invalid(string message) => new(FailureKind.InvalidParameter, message);
}
