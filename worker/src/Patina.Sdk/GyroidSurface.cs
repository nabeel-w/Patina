using System.Numerics;

namespace Patina.Sdk;

/// <summary>The middle of a gyroid's walls.</summary>
/// <param name="start">Where a cell starts, in mm.</param>
/// <param name="cell">Size of a cell along each axis, in mm.</param>
internal readonly struct GyroidSurface(Vector3 start, Vector3 cell)
{
    /// <summary>With thicker walls than this part of a cell, the channels close.</summary>
    public const float MostWall = 0.35f;

    private readonly Vector3 _turns = new(2 * MathF.PI / cell.X, 2 * MathF.PI / cell.Y, 2 * MathF.PI / cell.Z);

    /// <summary>The distance to the middle of the wall, in mm. Positive in one channel and negative in the other.</summary>
    public float Distance(Vector3 p)
    {
        var (value, slope) = Wave(p);
        // The slope changes on the way to the wall, so use the average of both ends. With the slope here alone, a 1 mm wall
        // with a 4 mm cell came out 0.83 mm thick. The slope is zero in the middle of a channel, far from any wall.
        var least = _turns.LengthSquared() / 12;
        var (_, atWall) = Wave(p - (slope * (value / MathF.Max(slope.LengthSquared(), least))));
        return 2 * value / MathF.Max(slope.Length() + atWall.Length(), 2 * MathF.Sqrt(least));
    }

    private (float Value, Vector3 Slope) Wave(Vector3 p)
    {
        var s = (p - start) * _turns;
        var (sinX, cosX) = MathF.SinCos(s.X);
        var (sinY, cosY) = MathF.SinCos(s.Y);
        var (sinZ, cosZ) = MathF.SinCos(s.Z);
        return ((sinX * cosY) + (sinY * cosZ) + (sinZ * cosX),
            new Vector3((cosX * cosY) - (sinZ * sinX), (cosY * cosZ) - (sinX * sinY), (cosZ * cosX) - (sinY * sinZ)) * _turns);
    }
}
