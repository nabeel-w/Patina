namespace Patina.ApiReference;

/// <summary>The reference as written to packages/reference/picogk.json.</summary>
public sealed record Reference(
    string Package,
    string Version,
    string GeneratedBy,
    ReferenceCounts Counts,
    IReadOnlyList<TypeEntry> Types,
    IReadOnlyList<ExampleEntry> Examples);

public sealed record ReferenceCounts(int Types, int Members, int Documented, int Undocumented);

public sealed record TypeEntry(
    string Name,
    string FullName,
    string Namespace,
    string Kind,
    string? BaseType,
    string Signature,
    bool Documented,
    string? Summary,
    IReadOnlyList<MemberEntry> Members);

public sealed record MemberEntry(
    string Name,
    string Kind,
    string Signature,
    bool Static,
    bool Documented,
    string? Summary,
    IReadOnlyList<ParameterEntry>? Parameters,
    string? Returns);

public sealed record ParameterEntry(string Name, string Type, string? Summary);

public sealed record ExampleEntry(string Name, string Title, IReadOnlyList<string> Uses, string Code);
