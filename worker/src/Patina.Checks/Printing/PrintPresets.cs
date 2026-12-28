using Patina.Checks.Materials;
using YamlDotNet.Core;
using YamlDotNet.Serialization;
using YamlDotNet.Serialization.NamingConventions;

namespace Patina.Checks.Printing;

/// <summary>Default limits for one way of printing. Suggestions only: the user approves the limits that count.</summary>
/// <param name="OverhangAngle">Smallest angle to the build plate that prints without supports, in degrees.</param>
/// <param name="OverhangWidth">Flat strips up to this wide print without supports, in mm.</param>
/// <param name="BridgeWidth">Flat strips held up on two opposite sides print up to this wide, in mm.</param>
/// <param name="MinWall">Thinner walls are likely to have defects, in mm.</param>
public sealed record PrintPreset(
    string Id, string Name, SourcedValue OverhangAngle, SourcedValue OverhangWidth, SourcedValue BridgeWidth,
    SourcedValue MinWall);

/// <summary>A preset file has a mistake. The message says where it is and how to fix it.</summary>
public sealed class PrintPresetException(string message, Exception? inner = null) : Exception(message, inner);

/// <summary>Patina's presets, and any the user adds. Both use the same file format and rules, as materials do.</summary>
public sealed class PrintPresets
{
    // Unknown keys are errors by default, so a misspelt limit can't vanish.
    private static readonly IDeserializer Yaml = new DeserializerBuilder()
        .WithNamingConvention(UnderscoredNamingConvention.Instance)
        .WithDuplicateKeyChecking()
        .Build();

    private readonly Dictionary<string, PrintPreset> _byId = [];

    private PrintPresets(IEnumerable<PrintPreset> presets, string origin)
    {
        foreach (var preset in presets)
        {
            if (!_byId.TryAdd(preset.Id, preset))
                throw new PrintPresetException($"{origin}: the id \"{preset.Id}\" is already used. Choose another id.");
        }
    }

    public static PrintPresets Starter { get; } = ReadStarter();

    public IReadOnlyCollection<PrintPreset> All => _byId.Values;

    public PrintPreset? Find(string id) => _byId.GetValueOrDefault(id);

    /// <summary>
    /// Returns these presets plus those in a user's file. An existing id is refused, not replaced, so that a name in a report
    /// always means the same values.
    /// </summary>
    public PrintPresets WithFile(string path)
    {
        string text;
        try
        {
            text = File.ReadAllText(path);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            throw new PrintPresetException($"Could not read the preset file {path}: {error.Message}", error);
        }
        return With(text, path);
    }

    /// <summary>Returns these presets plus those in <paramref name="yaml"/>.</summary>
    /// <param name="yaml">The contents of a preset file.</param>
    /// <param name="origin">What to call the file in error messages.</param>
    public PrintPresets With(string yaml, string origin) => new([.. All, .. Read(yaml, origin)], origin);

    private static PrintPresets ReadStarter()
    {
        const string name = "printing.yaml";
        using var stream = typeof(PrintPresets).Assembly.GetManifestResourceStream(name)!;
        using var reader = new StreamReader(stream);
        return new(Read(reader.ReadToEnd(), name), name);
    }

    private static IEnumerable<PrintPreset> Read(string yaml, string origin)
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
            throw new PrintPresetException($"{origin}, line {error.Start.Line}: {reason}", error);
        }
        if (file?.Presets is null)
            throw new PrintPresetException($"{origin}: the file needs a \"presets\" list.");
        return [.. file.Presets.Select(entry => ToPreset(entry, origin))];
    }

    private static PrintPreset ToPreset(PresetEntry? entry, string origin)
    {
        if (entry is null)
            throw new PrintPresetException($"{origin}: remove the empty entry from \"presets\".");
        if (string.IsNullOrWhiteSpace(entry.Id))
            throw new PrintPresetException($"{origin}: a preset has no id.");
        if (string.IsNullOrWhiteSpace(entry.Name))
            throw new PrintPresetException($"{origin}: {entry.Id} has no name.");
        return new(
            entry.Id,
            entry.Name,
            ToValue(entry.OverhangAngle, "overhang_angle", "deg", value => value is > 0 and <= 90, "over 0 and at most 90"),
            ToValue(entry.OverhangWidth, "overhang_width", "mm", value => value >= 0, "of 0 or more"),
            ToValue(entry.BridgeWidth, "bridge_width", "mm", value => value >= 0, "of 0 or more"),
            ToValue(entry.MinWall, "min_wall", "mm", value => value > 0, "above 0"));

        SourcedValue ToValue(ValueEntry? value, string limit, string unit, Func<double, bool> isAllowed, string allowed)
        {
            var where = $"{origin}: {entry.Id} {limit}";
            if (value?.Value is not { } number || !double.IsFinite(number) || !isAllowed(number))
                throw new PrintPresetException($"{where} needs a value {allowed}.");
            if (value.Unit != unit)
                throw new PrintPresetException($"{where} has the unit \"{value.Unit}\". Use \"{unit}\".");
            if (string.IsNullOrWhiteSpace(value.Condition))
                throw new PrintPresetException($"{where} has no condition. Say what it applies to, for example \"AlSi10Mg on our printer\".");
            if (string.IsNullOrWhiteSpace(value.Source))
                throw new PrintPresetException($"{where} has no source. Say where the value came from, even if you measured it.");
            return new(number, unit, value.Condition, value.Source, value.Url);
        }
    }

    private sealed class FileEntry
    {
        public List<PresetEntry?>? Presets { get; set; }
    }

    private sealed class PresetEntry
    {
        public string? Id { get; set; }
        public string? Name { get; set; }
        public ValueEntry? OverhangAngle { get; set; }
        public ValueEntry? OverhangWidth { get; set; }
        public ValueEntry? BridgeWidth { get; set; }
        public ValueEntry? MinWall { get; set; }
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
