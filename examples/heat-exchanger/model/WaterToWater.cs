using System.Numerics;
using Patina.Sdk;
using PicoGK;

/// <summary>
/// The water to water exchanger T1 of Dang and others (2012): 10 channels of 0.5 × 0.3 mm on each side of a sheet, joined by
/// manifolds. Theirs has manifolds of 3 mm, plastic covers and square ports. This one has manifolds of 2 mm, and is a single metal part
/// with round ports.
/// </summary>
[MaxSize(46, 26.5, 5)]
public sealed class WaterToWater : IDesign
{
    [Param("Channels for each fluid", Min = 4, Max = 12)] public int Count = 10;
    [Param("Channel width", Unit = "mm", Min = 0.4, Max = 1)] public float Width = 0.5f;
    [Param("Channel depth", Unit = "mm", Min = 0.2, Max = 0.5)] public float Depth = 0.3f;
    [Param("Wall between channels", Unit = "mm", Min = 0.3, Max = 1)] public float Wall = 0.5f;
    [Param("Sheet with the channels in it", Unit = "mm", Min = 1.2, Max = 2)] public float Sheet = 1.2f;

    private const float Length = 32, Manifold = 2, Port = 2, Cover = 1;

    public Fluids Fluids { get; } = new();

    public Voxels Build(Library lib)
    {
        var high = (Sheet / 2) + Cover;
        var block = new Plate(new(-23, -13.25f, -high), new(23, 13.25f, high)).Build(lib);
        // The hot water is above and goes along x. The cold water is below and comes back.
        Carve(lib, block, "hot", 1, high);
        Carve(lib, block, "cold", -1, high);
        return block;
    }

    private void Carve(Library lib, Voxels block, string fluid, int side, float high)
    {
        var middle = side * (Sheet - Depth) / 2;
        var row = new Channels(new(-side * Length / 2, 0, middle), new(side * Length / 2, 0, middle), Vector3.UnitY, Width, Depth) { Count = Count, Wall = Wall };
        var at = side * (Length + Manifold) / 2;
        var from = new Manifold(row, new(-at, 0, side * high), Port) { Depth = Manifold };
        var to = new Manifold(row, new(at, 0, side * high), Port) { Depth = Manifold, AtEnd = true };

        var space = row.Build(lib);
        space.BoolAdd(from.Build(lib));
        space.BoolAdd(to.Build(lib));
        using var solid = block.voxDuplicate();
        block.BoolSubtract(space);
        space.BoolIntersect(solid);
        Fluids.Fill(fluid, space);
        Fluids.Open($"{fluid}_in", fluid, from.Mouth(lib));
        Fluids.Open($"{fluid}_out", fluid, to.Mouth(lib));
    }
}
