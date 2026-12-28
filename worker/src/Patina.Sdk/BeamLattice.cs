using System.Numerics;
using PicoGK;

namespace Patina.Sdk;

/// <summary>
/// A box of round beams that cross in the middle of each cell, from corner to corner. Everything inside is open, so powder can
/// leave. Whole cells have to fit, so they are stretched a little.
/// </summary>
/// <param name="min">Lowest corner of the box, in mm.</param>
/// <param name="max">Highest corner of the box, in mm.</param>
/// <param name="cell">Width of a cell along x and y, in mm. The real width can be up to a third smaller or half larger. Its height follows from the angle.</param>
/// <param name="beam">Diameter of the beams, in mm. At least 3 voxels and at most 0.35 of a cell's real width.</param>
public sealed class BeamLattice(Vector3 min, Vector3 max, float cell, float beam)
{
    private const float MostBeam = 0.35f;

    /// <summary>
    /// The smallest angle between the beams and the build plate, in degrees. From 20 to 75. The real angle is a little larger,
    /// because whole cells have to fit. For an overhang limit of 45°, use at least 50.
    /// </summary>
    public float Angle { get; init; } = 50;

    /// <summary>Builds the lattice. Join it to other shapes with an overlap, because shapes that only touch stay apart.</summary>
    public Voxels Build(Library lib)
    {
        var (countX, countY, countZ) = EnsureValid(lib);
        var size = (max - min) / new Vector3(countX, countY, countZ);
        using var lattice = new Lattice(lib);
        for (var i = 0; i < countX; i++)
        {
            for (var j = 0; j < countY; j++)
            {
                for (var k = 0; k < countZ; k++)
                {
                    var low = min + (new Vector3(i, j, k) * size);
                    var high = low + size;
                    lattice.AddBeam(low, high, beam / 2, beam / 2);
                    lattice.AddBeam(new(high.X, low.Y, low.Z), new(low.X, high.Y, high.Z), beam / 2, beam / 2);
                    lattice.AddBeam(new(low.X, high.Y, low.Z), new(high.X, low.Y, high.Z), beam / 2, beam / 2);
                    lattice.AddBeam(new(high.X, high.Y, low.Z), new(low.X, low.Y, high.Z), beam / 2, beam / 2);
                }
            }
        }
        var beams = new Voxels(lib);
        beams.RenderLattice(lattice);
        var (centre, half) = ((min + max) / 2, (max - min) / 2);
        using var box = Solid.Render(lib, min, max, p => Solid.Box(p - centre, half));
        beams.BoolIntersect(box);
        return beams;
    }

    /// <summary>The ends of the beams in one face of the box, to mark as a region.</summary>
    /// <param name="direction">Where the face looks, along one axis: Vector3.UnitZ for the top, -Vector3.UnitZ for the bottom.</param>
    public Voxels Face(Library lib, Vector3 direction)
    {
        EnsureValid(lib);
        return Solid.Face(lib, "a beam lattice", min, max, direction);
    }

    private (int X, int Y, int Z) EnsureValid(Library lib)
    {
        ArgumentNullException.ThrowIfNull(lib);
        var size = max - min;
        Solid.Need(Solid.IsFinite(min) && Solid.IsFinite(max) && size.X > 0 && size.Y > 0 && size.Z > 0,
            "A beam lattice needs its lowest corner first and its highest corner second.");
        Solid.Need(float.IsFinite(cell) && cell > 0 && Angle is >= 20 and <= 75, "A beam lattice needs a cell above 0 mm and an angle from 20° to 75°.");
        Solid.NeedThickness(lib, beam, "A beam");
        var (x, y) = (MathF.Round(size.X / cell), MathF.Round(size.Y / cell));
        Solid.Need(x >= 1 && y >= 1, $"This beam lattice is too small for one {cell:0.##} mm cell. Make it larger, or the cell smaller.");
        var (width, depth) = (size.X / x, size.Y / y);
        Solid.Need(beam <= MostBeam * MathF.Min(width, depth), $"The cells of this beam lattice are {MathF.Min(width, depth):0.##} mm wide, which needs beams of at most {MostBeam * MathF.Min(width, depth):0.##} mm. Make the beams thinner or the cell larger.");
        // Rounding down makes the beams steeper, never flatter.
        var height = new Vector2(width, depth).Length() * MathF.Tan(Angle * MathF.PI / 180);
        var z = MathF.Floor((size.Z / height) + 1e-4f);
        Solid.Need(z >= 1, $"With beams at {Angle:0.#}° a cell of this lattice is {height:0.##} mm high, but there is only {size.Z:0.##} mm. Use a smaller cell or a smaller angle, or make it higher.");
        Solid.Need(x * y * z <= 1e6f, "This beam lattice has more than a million cells. Make them larger.");
        return ((int)x, (int)y, (int)z);
    }
}
