using System.Numerics;
using Patina.Sdk;
using PicoGK;

/// <summary>Two layers of six flat channels, one over the other. Both waters go in at the same end and flow the same way.</summary>
[MaxSize(110, 45, 12)]
public sealed class ParallelFlowPlate : IDesign
{
    [Param("Channels for each water", Min = 3, Max = 6)] public int Count = 6;
    [Param("Channel width", Unit = "mm", Min = 3, Max = 5.75)] public float Width = 5.5f;
    [Param("Channel height", Unit = "mm", Min = 2, Max = 3)] public float Height = 2.5f;
    [Param("Walls inside", Unit = "mm", Min = 1.2, Max = 1.5)] public float Wall = 1.25f;

    private const float Length = 90, Header = 8, Port = 7, Outside = 1.5f;

    public Fluids Fluids { get; } = new();

    public Voxels Build(Library lib)
    {
        var high = Height + (Wall / 2) + Outside;
        var wide = (Count * Width) + ((Count - 1) * Wall);
        var half = new Vector3((Length / 2) + Header + Outside, (wide / 2) + Outside, high);
        var block = new Plate(-half, half).Build(lib);
        Carve(lib, block, "hot", 1, high);
        Carve(lib, block, "cold", -1, high);
        return block;
    }

    /// <param name="side">1 for the upper layer, -1 for the lower one.</param>
    private void Carve(Library lib, Voxels block, string fluid, int side, float high)
    {
        var level = side * (Height + Wall) / 2;
        var row = new Channels(new(-Length / 2, 0, level), new(Length / 2, 0, level), Vector3.UnitY, Width, Height) { Count = Count, Wall = Wall };
        const float At = (Length + Header) / 2;
        var from = new Manifold(row, new(-At, 0, side * high), Port) { Depth = Header };
        var to = new Manifold(row, new(At, 0, side * high), Port) { Depth = Header, AtEnd = true };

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
