namespace Patina.Checks.Materials;

/// <summary>One property exactly as its source gives it, with where it came from and what was tested.</summary>
/// <param name="Value">The number, in <paramref name="Unit"/>.</param>
/// <param name="Unit">The source's unit, so the value can be compared with the source directly.</param>
/// <param name="Condition">What was measured: process, heat treatment, direction, temperature, spread.</param>
/// <param name="Source">Document and page, or a description of the user's own test.</param>
/// <param name="Url">Where to read the source, if it is public.</param>
public sealed record SourcedValue(double Value, string Unit, string Condition, string Source, string? Url = null);
