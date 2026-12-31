using System.Numerics;
using Patina.Sdk;
using PicoGK;

/// <summary>A flat plate with twelve narrow channels under the chip, and the hoses at two opposite edges.</summary>
[MaxSize(60, 50, 10)]
public sealed class ColdPlate : IDesign
{
    [Param("Channels", Min = 6, Max = 12)] public int Count = 12;
    [Param("Channel width", Unit = "mm", Min = 2, Max = 2.75)] public float Width = 2.25f;
    [Param("Channel height", Unit = "mm", Min = 3, Max = 5)] public float Height = 4f;
    [Param("Metal under the chip", Unit = "mm", Min = 1.5, Max = 3.5)] public float Lid = 2f;

    private const float Length = 40, Header = 7, Port = 7, Wall = 1.25f, Outside = 1.5f;

    public Fluids Fluids { get; } = new();

    public Voxels Build(Library lib)
    {
        // The chip is on top, at z = 0, and the hoses are below.
        var wide = (Count * Width) + ((Count - 1) * Wall);
        var x = (Length / 2) + Header + Outside;
        var y = Math.Max(21, (wide / 2) + Outside);
        var bottom = -(Lid + Height + Outside);
        var block = new Plate(new(-x, -y, bottom), new(x, y, 0)).Build(lib);

        var level = -(Lid + (Height / 2));
        var row = new Channels(new(-Length / 2, 0, level), new(Length / 2, 0, level), Vector3.UnitY, Width, Height) { Count = Count, Wall = Wall };
        const float At = (Length + Header) / 2;
        var from = new Manifold(row, new(-At, 0, bottom), Port) { Depth = Header };
        var to = new Manifold(row, new(At, 0, bottom), Port) { Depth = Header, AtEnd = true };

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
