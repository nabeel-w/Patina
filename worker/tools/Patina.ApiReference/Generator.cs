using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace Patina.ApiReference;

/// <summary>
/// Builds the PicoGK reference from the installed assembly and its XML documentation. The assembly is the source of
/// truth for what exists, because PicoGK.xml leaves out undocumented members. The XML only adds descriptions.
/// </summary>
public static partial class Generator
{
    public const string OutputPath = "packages/reference/picogk.json";
    public const string ExamplesPath = "packages/reference/examples";

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = true,
        NewLine = "\n",
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    /// <summary>The PicoGK assembly that models are compiled against, through Patina.Sdk.</summary>
    public static Assembly PicoGK => typeof(PicoGK.Library).Assembly;

    public static Reference Build(Assembly assembly, string documentationPath, string examplesFolder)
    {
        var documentation = Documentation.Load(documentationPath);
        var types = assembly.GetExportedTypes()
            .Where(type => !IsHidden(type))
            .OrderBy(type => type.FullName, StringComparer.Ordinal)
            .Select(type => DescribeType(type, documentation))
            .ToList();
        var members = types.Sum(type => type.Members.Count);
        var documented = types.Sum(type => type.Members.Count(member => member.Documented));
        var version = assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion.Split('+')[0]
            ?? assembly.GetName().Version!.ToString(3);
        return new Reference(
            assembly.GetName().Name!,
            version,
            "worker/tools/Patina.ApiReference. Don't edit by hand: run `bun run --cwd packages/reference generate` instead.",
            new ReferenceCounts(types.Count, members, documented, members - documented),
            types,
            Examples.Load(examplesFolder));
    }

    public static string ToJson(Reference reference) => JsonSerializer.Serialize(reference, JsonOptions) + "\n";

    /// <summary>
    /// Whether a committed file holds the same reference. The comparison ignores layout, because the committed file is
    /// formatted by Biome along with the rest of the repository's JSON.
    /// </summary>
    public static bool IsSame(Reference reference, string committedJson)
    {
        try
        {
            return JsonNode.DeepEquals(JsonNode.Parse(committedJson), JsonNode.Parse(ToJson(reference)));
        }
        catch (JsonException)
        {
            return false;
        }
    }

    /// <summary>The XML file NuGet copies next to the assembly.</summary>
    public static string DocumentationPathFor(Assembly assembly) => Path.ChangeExtension(assembly.Location, ".xml");

    private static bool IsHidden(MemberInfo member) =>
        member.GetCustomAttribute<CompilerGeneratedAttribute>() is not null ||
        member.Name.Contains('<', StringComparison.Ordinal) ||
        member.GetCustomAttribute<ObsoleteAttribute>()?.IsError == true;

    private static TypeEntry DescribeType(Type type, Documentation documentation)
    {
        var doc = documentation.Find(DocumentationIds.For(type));
        // A delegate's signature says everything; its Invoke and BeginInvoke methods add nothing.
        var delegateType = typeof(Delegate).IsAssignableFrom(type);
        var members = type.GetMembers(BindingFlags.Public | BindingFlags.Instance | BindingFlags.Static | BindingFlags.DeclaredOnly)
            .Where(member => !delegateType && member is not Type && !IsHidden(member) && IsShown(member, type))
            .Select(member => DescribeMember(member, documentation))
            .OrderBy(member => member.Name, StringComparer.Ordinal)
            .ThenBy(member => member.Signature, StringComparer.Ordinal)
            .ToList();
        return new TypeEntry(
            Signatures.TypeName(type),
            type.FullName!.Replace('+', '.'),
            type.Namespace ?? "",
            Signatures.Kind(type),
            BaseTypeName(type),
            Signatures.Of(type),
            doc is not null,
            doc?.Summary,
            members);
    }

    /// <summary>The base class, when it is a public type in the same assembly, so lookups can find inherited members.</summary>
    private static string? BaseTypeName(Type type) =>
        type.BaseType is { } baseType && baseType.Assembly == type.Assembly && (baseType.IsPublic || baseType.IsNestedPublic)
            ? Signatures.TypeName(baseType)
            : null;

    private static bool IsShown(MemberInfo member, Type type) => member switch
    {
        // Property and event accessors appear as their property or event.
        MethodInfo method => !method.IsSpecialName || method.Name.StartsWith("op_", StringComparison.Ordinal),
        // Enum values are listed; the hidden value__ field is not.
        FieldInfo field => !(type.IsEnum && field.IsSpecialName),
        ConstructorInfo constructor => !constructor.IsStatic,
        _ => true,
    };

    private static MemberEntry DescribeMember(MemberInfo member, Documentation documentation)
    {
        var doc = documentation.Find(DocumentationIds.For(member));
        var parameters = member switch
        {
            MethodBase method => method.GetParameters(),
            PropertyInfo property => property.GetIndexParameters(),
            _ => null,
        };
        // Parameter types are in the signature, so parameters are listed only when PicoGK describes them.
        var entries = parameters is { Length: > 0 } && parameters.Any(p => doc?.Parameter(p.Name ?? "") is not null)
            ? parameters.Select(p => new ParameterEntry(p.Name ?? "", Signatures.TypeName(p.ParameterType), doc?.Parameter(p.Name ?? ""))).ToList()
            : null;
        return new MemberEntry(
            member is ConstructorInfo ? Signatures.TypeName(member.DeclaringType!) : member.Name,
            Signatures.Kind(member),
            Signatures.Of(member),
            Signatures.IsStatic(member),
            doc is not null,
            doc?.Summary,
            entries,
            doc?.Returns);
    }

    /// <summary>
    /// Documentation entries that match no member at all, public or not. An empty list shows the ids are worked out
    /// the same way the compiler writes them, so no documentation is lost.
    /// </summary>
    public static IReadOnlyList<string> UnmatchedDocumentation(Assembly assembly, string documentationPath)
    {
        const BindingFlags all = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.Static | BindingFlags.DeclaredOnly;
        var ids = new HashSet<string>(StringComparer.Ordinal);
        foreach (var type in assembly.GetTypes())
        {
            ids.Add(DocumentationIds.For(type));
            foreach (var member in type.GetMembers(all))
            {
                if (member is not Type) ids.Add(DocumentationIds.For(member));
            }
        }
        return Documentation.Load(documentationPath).Ids.Where(id => !ids.Contains(id)).Order(StringComparer.Ordinal).ToList();
    }

    [GeneratedRegex(@"\s+")]
    internal static partial Regex Whitespace();
}
