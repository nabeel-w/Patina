namespace Patina.Sdk;

/// <summary>
/// Marks a public float, double or int field that the user can change. The field's starting value is its default,
/// and must be a constant because Patina reads it without running the model.
/// </summary>
[AttributeUsage(AttributeTargets.Field)]
public sealed class ParamAttribute(string label) : Attribute
{
    public string Label { get; } = label;

    /// <summary>For example "mm" or "deg". Leave out for a count or a ratio.</summary>
    public string? Unit { get; set; }

    /// <summary>The smallest value allowed. Leave out for no limit.</summary>
    public double Min { get; set; } = double.NegativeInfinity;

    /// <summary>The largest value allowed. Leave out for no limit.</summary>
    public double Max { get; set; } = double.PositiveInfinity;
}
