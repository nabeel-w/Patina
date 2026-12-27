namespace Patina.ApiReference;

/// <summary>
/// Reads the examples in packages/reference/examples. Each starts with two comment lines:
/// <c>// Title: …</c> and <c>// Uses: Type.Member, …</c>. The worker tests compile and run every one.
/// </summary>
public static class Examples
{
    public static IReadOnlyList<ExampleEntry> Load(string folder)
    {
        if (!Directory.Exists(folder))
        {
            throw new DirectoryNotFoundException($"The examples folder is missing at {folder}. Run the tool from the repository root.");
        }
        return Directory.GetFiles(folder, "*.cs")
            .Order(StringComparer.Ordinal)
            .Select(Read)
            .ToList();
    }

    private static ExampleEntry Read(string path)
    {
        var code = File.ReadAllText(path).Replace("\r\n", "\n", StringComparison.Ordinal);
        var lines = code.Split('\n');
        var title = Header(lines, "Title", path);
        var uses = Header(lines, "Uses", path)
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .ToList();
        return new ExampleEntry(Path.GetFileNameWithoutExtension(path), title, uses, code);
    }

    private static string Header(string[] lines, string name, string path)
    {
        var prefix = $"// {name}:";
        var line = lines.FirstOrDefault(l => l.StartsWith(prefix, StringComparison.Ordinal))
            ?? throw new FormatException($"{Path.GetFileName(path)} has no \"{prefix}\" line. Add one at the top of the file.");
        return line[prefix.Length..].Trim();
    }
}
