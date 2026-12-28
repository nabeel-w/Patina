using System.Numerics;
using PicoGK;

namespace Patina.Sdk;

/// <summary>
/// Fills any shape with a gyroid, a lattice of thin curved walls. It has no rim, so the walls end where the shape does. That
/// can leave loose pieces, unless the shape reaches 1 mm into solid material there, and sealed pockets or thin edges. Check for
/// these. For a closed box, <see cref="GyroidBlock"/> avoids them.
/// </summary>
/// <param name="cell">Size of one cell, in mm.</param>
/// <param name="wall">Thickness of the walls, in mm. At least 3 voxels and at most 0.35 of the cell, or its channels close.</param>
public sealed class GyroidInfill(float cell, float wall)
{
    /// <summary>Where a cell starts, in mm. Move it to move the lattice inside the shape.</summary>
    public Vector3 Origin { get; init; }

    /// <summary>Returns the gyroid inside the shape, which stays as it is.</summary>
    public Voxels Fill(Voxels shape)
    {
        ArgumentNullException.ThrowIfNull(shape);
        Solid.Need(float.IsFinite(cell) && cell > 0 && float.IsFinite(wall) && Solid.IsFinite(Origin), "A gyroid infill needs a cell and a wall above 0 mm.");
        Solid.Need(wall <= GyroidSurface.MostWall * cell, $"A gyroid with {cell:0.##} mm cells needs walls of at most {GyroidSurface.MostWall * cell:0.##} mm, or its channels close. Make the walls thinner or the cell larger.");
        Solid.NeedThickness(shape.lib, wall, "The wall of a gyroid infill");
        return shape.voxIntersectImplicit(new Walls(new GyroidSurface(Origin, new Vector3(cell)), wall));
    }

    private sealed class Walls(GyroidSurface surface, float wall) : IImplicit
    {
        public float fSignedDistance(in Vector3 p) => MathF.Abs(surface.Distance(p)) - (wall / 2);
    }
}
