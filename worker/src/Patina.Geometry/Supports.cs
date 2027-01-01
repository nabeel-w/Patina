using System.Numerics;
using PicoGK;

namespace Patina.Geometry;

/// <summary>
/// Measures the space that supports would fill: from each triangle that needs them, straight down to the part or the build plate. What a
/// slicer makes is never solid, and it may lean supports or spread them out, so this is an estimate.
/// </summary>
internal static class Supports
{
    // How far down a walk goes before it looks again. Further out, the distance to the nearest surface says how far is safe.
    private const float StepVoxels = 0.5f;

    public static SupportSpace Measure(DistanceField field, Mesh surface, Vector3 up, IReadOnlyList<int[]> patches)
    {
        var plate = float.PositiveInfinity;
        for (var i = 0; i < surface.nVertexCount(); i++)
            plate = MathF.Min(plate, Vector3.Dot(surface.vecVertexAt(i), up));

        int[] triangles = [.. patches.SelectMany(it => it)];
        var (areas, volumes) = (new double[triangles.Length], new double[triangles.Length]);
        Parallel.For(0, triangles.Length, i =>
        {
            surface.GetTriangle(triangles[i], out var a, out var b, out var c);
            // Seen from below. One that faces up, as roughness makes, takes off what its neighbours have too much.
            areas[i] = -Vector3.Dot(Vector3.Cross(b - a, c - a), up) / 2;
            volumes[i] = areas[i] * Drop(field, (a + b + c) / 3, up, plate);
        });
        // One after another, so that the answer doesn't depend on how the threads took turns.
        return new SupportSpace(Math.Max(0, volumes.Sum()), Math.Max(0, areas.Sum()), patches.Count(it => it.Length > 0));
    }

    /// <summary>How far it is from a point on an underside straight down to the next solid, or to the plate.</summary>
    private static float Drop(DistanceField field, Vector3 from, Vector3 up, float plate)
    {
        var toPlate = Vector3.Dot(from, up) - plate;
        var step = StepVoxels * field.VoxelSizeMm;
        var (moved, last) = (step, 0f);
        while (moved < toPlate)
        {
            var distance = field.Distance(from - up * moved);
            if (distance < 0)
                return moved - step * Math.Clamp(distance / (distance - last), 0, 1);
            last = distance;
            step = MathF.Max(distance, StepVoxels * field.VoxelSizeMm);
            moved += step;
        }
        return MathF.Max(0, toPlate);
    }
}
