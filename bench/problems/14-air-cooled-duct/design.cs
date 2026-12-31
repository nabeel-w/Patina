using System.Numerics;
using Patina.Sdk;
using PicoGK;

/// <summary>An open duct with fins from its floor to its roof for the air, and a row of flat channels for the water under it.</summary>
[MaxSize(100, 60, 25)]
public sealed class AirCooledDuct : IDesign
{
    [Param("Fins", Min = 6, Max = 16)] public int Count = 16;
    [Param("Fin thickness", Unit = "mm", Min = 1.2, Max = 1.3)] public float Fin = 1.25f;
    [Param("Gap between fins", Unit = "mm", Min = 2, Max = 2.1)] public float Gap = 2f;
    [Param("Duct height", Unit = "mm", Min = 8, Max = 15)] public float High = 14f;

    private const float Length = 98, Floor = 1.25f, Outside = 1.5f;
    private const float Water = 3, Row = 78, Header = 7, Port = 6;

    public Fluids Fluids { get; } = new();

    public Voxels Build(Library lib)
    {
        // The floor between the two is at z = 0. The fins make one gap more than there are fins.
        var wide = (Count * Fin) + ((Count + 1) * Gap);
        var y = (wide / 2) + Outside;
        var bottom = -(Water + Outside);
        var block = new Plate(new(-Length / 2, -y, bottom), new(Length / 2, y, Floor + High + Outside)).Build(lib);

        var middle = Floor + (High / 2);
        var duct = new Channels(new(-Length / 2, 0, middle), new(Length / 2, 0, middle), Vector3.UnitY, wide, High);
        var air = duct.Build(lib);
        // They end a little before both mouths, so that each stays one opening.
        air.BoolSubtract(new Fins(new(0, 0, Floor), new(0, 0, High), new(Length - (8 * lib.fVoxelSize), 0, 0), Fin, Gap, Count) { Tip = 1 }.Build(lib));
        Cut(lib, block, "air", air);
        Fluids.Open("air_in", "air", duct.EndMouth(lib));
        Fluids.Open("air_out", "air", duct.StartMouth(lib));

        // Seven channels, against the air.
        const int Channels = 7;
        const float Wall = 1.25f;
        var row = new Channels(new(-Row / 2, 0, -Water / 2), new(Row / 2, 0, -Water / 2), Vector3.UnitY, (wide - ((Channels - 1) * Wall)) / Channels, Water) { Count = Channels, Wall = Wall };
        const float At = (Row + Header) / 2;
        var from = new Manifold(row, new(-At, 0, bottom), Port) { Depth = Header };
        var to = new Manifold(row, new(At, 0, bottom), Port) { Depth = Header, AtEnd = true };
        var water = row.Build(lib);
        water.BoolAdd(from.Build(lib));
        water.BoolAdd(to.Build(lib));
        Cut(lib, block, "water", water);
        Fluids.Open("water_in", "water", from.Mouth(lib));
        Fluids.Open("water_out", "water", to.Mouth(lib));
        return block;
    }

    private void Cut(Library lib, Voxels block, string fluid, Voxels space)
    {
        using var solid = block.voxDuplicate();
        block.BoolSubtract(space);
        space.BoolIntersect(solid);
        Fluids.Fill(fluid, space);
    }
}
