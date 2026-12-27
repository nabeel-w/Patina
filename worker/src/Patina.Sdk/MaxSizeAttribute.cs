namespace Patina.Sdk;

/// <summary>
/// The largest box the part will ever fill, in mm, whatever its parameters are set to. Patina uses it to refuse a voxel
/// size that would need too much memory, before running the model. A part that turns out larger is an error.
/// </summary>
[AttributeUsage(AttributeTargets.Class)]
public sealed class MaxSizeAttribute(double x, double y, double z) : Attribute
{
    public double X { get; } = x;

    public double Y { get; } = y;

    public double Z { get; } = z;
}
