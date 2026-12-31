using System.Numerics;
using Patina.Sdk;
using PicoGK;

/// <summary>Two layers of eight square channels, one over the other. Hot water goes in and out at the top, and cold water at the bottom, the other way.</summary>
[MaxSize(100, 40, 12)]
public sealed class CounterflowPlate : IDesign
{
    [Param("Channels for each water", Min = 4, Max = 8)] public int Count = 8;
    [Param("Channel width and height", Unit = "mm", Min = 2, Max = 3)] public float Channel = 3f;
    [Param("Walls inside", Unit = "mm", Min = 1.2, Max = 1.5)] public float Wall = 1.25f;
    [Param("Channel length", Unit = "mm", Min = 40, Max = 80)] public float Length = 78f;

    private const float Header = 8, Port = 7, Outside = 1.5f;

    public Fluids Fluids { get; } = new();

    public Voxels Build(Library lib)
    {
        var high = Channel + (Wall / 2) + Outside;
        var wide = (Count * Channel) + ((Count - 1) * Wall);
        var half = new Vector3((Length / 2) + Header + Outside, (wide / 2) + Outside, high);
        var block = new Plate(-half, half).Build(lib);
        Carve(lib, block, "hot", 1, high);
        Carve(lib, block, "cold", -1, high);
        return block;
    }

    /// <param name="side">1 for the upper layer, which flows along x. -1 for the lower one, which flows back.</param>
    private void Carve(Library lib, Voxels block, string fluid, int side, float high)
    {
        var level = side * (Channel + Wall) / 2;
        var end = side * Length / 2;
        var row = new Channels(new(-end, 0, level), new(end, 0, level), Vector3.UnitY, Channel, Channel) { Count = Count, Wall = Wall };
        var port = side * (Length + Header) / 2;
        var from = new Manifold(row, new(-port, 0, side * high), Port) { Depth = Header };
        var to = new Manifold(row, new(port, 0, side * high), Port) { Depth = Header, AtEnd = true };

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
