using System.Numerics;
using Patina.Sdk;
using PicoGK;

/// <summary>Sixteen small channels side by side, between two wide spaces along the long edges. Both hoses are at the same narrow side.</summary>
[MaxSize(70, 95, 15)]
public sealed class BatteryCooler : IDesign
{
    [Param("Channels", Min = 10, Max = 20)] public int Count = 16;
    [Param("Channel width and height", Unit = "mm", Min = 2, Max = 3)] public float Channel = 2f;
    [Param("Room along the edges, wide", Unit = "mm", Min = 8, Max = 12)] public float Depth = 10f;
    [Param("Room along the edges, high", Unit = "mm", Min = 8, Max = 12)] public float Room = 10f;

    private const float Length = 40, Across = 85, Hose = 8, Outside = 1.5f;

    public Fluids Fluids { get; } = new();

    public Voxels Build(Library lib)
    {
        var wall = (Across - (Count * Channel)) / (Count - 1);
        const float Side = (Across / 2) + Outside;
        var half = new Vector3((Length / 2) + Depth + Outside, Side, (Room / 2) + Outside);
        var block = new Plate(-half, half).Build(lib);

        var row = new Channels(new(-Length / 2, 0, 0), new(Length / 2, 0, 0), Vector3.UnitY, Channel, Channel) { Count = Count, Wall = wall };
        var at = (Length + Depth) / 2;
        var higher = (Room - Channel) / 2;
        // On the same side, the water loses speed along one space where it gains speed along the other, which keeps the channels more even.
        var from = new Manifold(row, new(-at, -Side, 0), Hose) { Depth = Depth, Extra = higher };
        var to = new Manifold(row, new(at, -Side, 0), Hose) { Depth = Depth, Extra = higher, AtEnd = true };

        var space = row.Build(lib);
        space.BoolAdd(from.Build(lib));
        space.BoolAdd(to.Build(lib));
        using var solid = block.voxDuplicate();
        block.BoolSubtract(space);
        space.BoolIntersect(solid);
        Fluids.Fill("water", space);
        Fluids.Open("water_in", "water", from.Mouth(lib));
        Fluids.Open("water_out", "water", to.Mouth(lib));
        return block;
    }
}
