using System.Numerics;
using PicoGK;

namespace Patina.Sdk;

/// <summary>
/// The inside corner between two square faces, which <see cref="Rib"/> and <see cref="Fillet"/> fill. Seen from its end, X is the
/// distance from one face, Y the distance from the other, and Z runs along the edge.
/// </summary>
internal readonly struct Corner(Vector3 origin, Vector3 x, Vector3 y, Vector3 z)
{
    public Vector3 Place(Vector3 p) => new(Vector3.Dot(p - origin, x), Vector3.Dot(p - origin, y), Vector3.Dot(p - origin, z));

    public Vector3 At(float a, float b, float c) => origin + (x * a) + (y * b) + (z * c);

    /// <summary>The box around everything between two places, whichever way the corner is turned.</summary>
    public (Vector3 Min, Vector3 Max) Around(Vector3 from, Vector3 to) => Solid.Around(0,
        At(from.X, from.Y, from.Z), At(to.X, from.Y, from.Z), At(from.X, to.Y, from.Z), At(to.X, to.Y, from.Z),
        At(from.X, from.Y, to.Z), At(to.X, from.Y, to.Z), At(from.X, to.Y, to.Z), At(to.X, to.Y, to.Z));
}
