using System.Xml.Linq;

namespace Patina.ApiReference;

/// <summary>Reads a C# XML documentation file, such as PicoGK.xml.</summary>
public sealed class Documentation
{
    private readonly Dictionary<string, XElement> _members;

    private Documentation(Dictionary<string, XElement> members) => _members = members;

    public IEnumerable<string> Ids => _members.Keys;

    public static Documentation Load(string path)
    {
        if (!File.Exists(path))
        {
            throw new FileNotFoundException(
                $"PicoGK's documentation file is missing at {path}. Run \"bun run setup\", then build the tool again.", path);
        }
        var members = new Dictionary<string, XElement>(StringComparer.Ordinal);
        foreach (var member in XDocument.Load(path).Descendants("member"))
        {
            var name = member.Attribute("name")?.Value;
            if (name is not null) members.TryAdd(name, member);
        }
        return new Documentation(members);
    }

    public MemberDocumentation? Find(string id) => _members.TryGetValue(id, out var element) ? new MemberDocumentation(element) : null;
}

public sealed class MemberDocumentation(XElement element)
{
    public string? Summary => Text(element.Element("summary"));

    public string? Returns => Text(element.Element("returns"));

    public string? Parameter(string name) =>
        Text(element.Elements("param").FirstOrDefault(p => p.Attribute("name")?.Value == name));

    /// <summary>Flattens a documentation element to one line of plain text. References become the short name they point to.</summary>
    private static string? Text(XElement? node)
    {
        if (node is null) return null;
        var text = string.Concat(node.Nodes().Select(Flatten));
        text = Generator.Whitespace().Replace(text, " ").Trim();
        return text.Length == 0 ? null : text;
    }

    private static string Flatten(XNode node) => node switch
    {
        XText text => text.Value,
        XElement { Name.LocalName: "see" or "seealso" } see => see.Value.Length > 0 ? see.Value : ShortName(see.Attribute("cref")?.Value ?? see.Attribute("langword")?.Value ?? ""),
        XElement { Name.LocalName: "paramref" or "typeparamref" } reference => reference.Attribute("name")?.Value ?? "",
        XElement { Name.LocalName: "para" or "br" } paragraph => " " + string.Concat(paragraph.Nodes().Select(Flatten)) + " ",
        XElement other => string.Concat(other.Nodes().Select(Flatten)),
        _ => "",
    };

    private static string ShortName(string cref)
    {
        var name = cref.Contains(':', StringComparison.Ordinal) ? cref[(cref.IndexOf(':', StringComparison.Ordinal) + 1)..] : cref;
        var bracket = name.IndexOf('(', StringComparison.Ordinal);
        if (bracket >= 0) name = name[..bracket];
        var parts = name.Split('.');
        // Keep the type with a member, as in Voxels.BoolAdd.
        return parts.Length >= 2 && cref.Length > 1 && cref[0] is 'M' or 'P' or 'F' or 'E'
            ? $"{parts[^2]}.{parts[^1]}"
            : parts[^1];
    }
}
