namespace Patina.Checks.Materials;

/// <summary>Patina's starter materials, and any the user adds. Both use the same file format and rules.</summary>
public sealed class MaterialList
{
    private readonly Dictionary<string, Material> _byId = [];

    private MaterialList(IEnumerable<Material> materials, string origin)
    {
        foreach (var material in materials)
        {
            if (!_byId.TryAdd(material.Id, material))
                throw new MaterialException($"{origin}: the id \"{material.Id}\" is already used. Choose another id.");
        }
    }

    public static MaterialList Starter { get; } = ReadStarter();

    public IReadOnlyCollection<Material> Materials => _byId.Values;

    public Material? Find(string id) => _byId.GetValueOrDefault(id);

    /// <summary>
    /// Returns this list plus the materials in a user's file. An existing id is refused, not replaced, so that
    /// a name in a report always means the same values.
    /// </summary>
    public MaterialList WithFile(string path)
    {
        string text;
        try
        {
            text = File.ReadAllText(path);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            throw new MaterialException($"Could not read the material file {path}: {error.Message}", error);
        }
        return With(text, path);
    }

    /// <summary>Returns this list plus the materials in <paramref name="yaml"/>.</summary>
    /// <param name="yaml">The contents of a material file.</param>
    /// <param name="origin">What to call the file in error messages.</param>
    public MaterialList With(string yaml, string origin) =>
        new([.. Materials, .. MaterialFile.Read(yaml, origin)], origin);

    private static MaterialList ReadStarter()
    {
        const string name = "materials.yaml";
        using var stream = typeof(MaterialList).Assembly.GetManifestResourceStream(name)!;
        using var reader = new StreamReader(stream);
        return new(MaterialFile.Read(reader.ReadToEnd(), name), name);
    }
}
