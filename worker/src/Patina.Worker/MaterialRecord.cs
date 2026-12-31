using Patina.Checks.Materials;
using Patina.Protocol;

namespace Patina.Worker;

/// <summary>Copies a material's values and their sources into a build's result, for the report.</summary>
internal static class MaterialRecord
{
    /// <summary>Null if no material was named, or the list has none with this id. The checks then say what is missing.</summary>
    public static MaterialUsed? Of(string? id) => id is not null && MaterialList.Starter.Find(id) is { } it
        ? new()
        {
            Id = it.Id,
            Name = it.Name,
            Properties =
            [
                .. Property("density", it.Density),
                .. Property("youngs_modulus", it.YoungsModulus),
                .. Property("poissons_ratio", it.PoissonsRatio),
                .. Property("yield_strength", it.YieldStrength),
                .. Property("thermal_conductivity", it.ThermalConductivity),
                .. Property("thermal_expansion", it.ThermalExpansion),
            ],
        }
        : null;

    private static IEnumerable<MaterialProperty> Property(string name, SourcedValue? it) => it is null ? [] :
        [new() { Name = name, Value = it.Value, Unit = it.Unit, Condition = it.Condition, Source = it.Source, Url = it.Url }];
}
