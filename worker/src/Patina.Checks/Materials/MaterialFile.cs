using YamlDotNet.Core;
using YamlDotNet.Serialization;
using YamlDotNet.Serialization.NamingConventions;

namespace Patina.Checks.Materials;

/// <summary>Reads a material file and refuses anything that could be misread.</summary>
internal static class MaterialFile
{
    // Unknown keys are errors by default, so a misspelt property can't vanish.
    private static readonly IDeserializer Yaml = new DeserializerBuilder()
        .WithNamingConvention(UnderscoredNamingConvention.Instance)
        .WithDuplicateKeyChecking()
        .Build();

    public static IReadOnlyList<Material> Read(string yaml, string origin)
    {
        FileEntry? file;
        try
        {
            file = Yaml.Deserialize<FileEntry?>(yaml);
        }
        catch (YamlException error)
        {
            // The inner error, when there is one, says what was wrong with the value.
            var reason = error.InnerException?.Message ?? error.Message;
            throw new MaterialException($"{origin}, line {error.Start.Line}: {reason}", error);
        }
        if (file?.Materials is null) throw new MaterialException($"{origin}: the file needs a \"materials\" list.");
        return [.. file.Materials.Select(entry => ToMaterial(entry, origin))];
    }

    private static Material ToMaterial(MaterialEntry? entry, string origin)
    {
        if (entry is null) throw new MaterialException($"{origin}: remove the empty entry from \"materials\".");
        if (string.IsNullOrWhiteSpace(entry.Id)) throw new MaterialException($"{origin}: a material has no id.");
        if (string.IsNullOrWhiteSpace(entry.Name)) throw new MaterialException($"{origin}: {entry.Id} has no name.");

        var properties = entry.Properties ?? new();
        var material = new Material(entry.Id, entry.Name)
        {
            Density = ToValue(properties.Density, "density", Units.Density),
            YoungsModulus = ToValue(properties.YoungsModulus, "youngs_modulus", Units.Stress),
            PoissonsRatio = ToValue(properties.PoissonsRatio, "poissons_ratio", Units.Ratio),
            YieldStrength = ToValue(properties.YieldStrength, "yield_strength", Units.Stress),
            ThermalConductivity = ToValue(properties.ThermalConductivity, "thermal_conductivity", Units.Conductivity),
            ThermalExpansion = ToValue(properties.ThermalExpansion, "thermal_expansion", Units.Expansion),
        };
        if (material.PoissonsRatio is { Value: >= 0.5 })
            throw new MaterialException($"{origin}: {entry.Id} poissons_ratio must be below 0.5.");
        return material;

        SourcedValue? ToValue(ValueEntry? value, string property, IReadOnlyDictionary<string, double> units)
        {
            if (value is null) return null;
            var where = $"{origin}: {entry.Id} {property}";
            if (value.Value is not { } number || !double.IsFinite(number) || number <= 0)
                throw new MaterialException($"{where} needs a value above 0. Leave the property out if it is unknown.");
            if (value.Unit is null || !units.ContainsKey(value.Unit))
            {
                var allowed = string.Join(" or ", units.Keys.Select(unit => $"\"{unit}\""));
                throw new MaterialException($"{where} has the unit \"{value.Unit}\". Use {allowed}.");
            }
            if (string.IsNullOrWhiteSpace(value.Condition))
            {
                throw new MaterialException(
                    $"{where} has no condition. Say what was tested, for example \"as built, along Z\".");
            }
            if (string.IsNullOrWhiteSpace(value.Source))
            {
                throw new MaterialException(
                    $"{where} has no source. Say where the value came from, even if you measured it.");
            }
            return new(number, value.Unit, value.Condition, value.Source, value.Url);
        }
    }

    private sealed class FileEntry
    {
        public List<MaterialEntry?>? Materials { get; set; }
    }

    private sealed class MaterialEntry
    {
        public string? Id { get; set; }
        public string? Name { get; set; }
        public PropertyEntries? Properties { get; set; }
    }

    private sealed class PropertyEntries
    {
        public ValueEntry? Density { get; set; }
        public ValueEntry? YoungsModulus { get; set; }
        public ValueEntry? PoissonsRatio { get; set; }
        public ValueEntry? YieldStrength { get; set; }
        public ValueEntry? ThermalConductivity { get; set; }
        public ValueEntry? ThermalExpansion { get; set; }
    }

    private sealed class ValueEntry
    {
        public double? Value { get; set; }
        public string? Unit { get; set; }
        public string? Condition { get; set; }
        public string? Source { get; set; }
        public string? Url { get; set; }
    }
}
