using System.Numerics;
using Patina.Sdk;
using PicoGK;

/// <summary>A strip held at one end and pressed at the other, whose movement can be worked out by hand.</summary>
[MaxSize(130, 20, 10)]
public sealed class TestStrip : IDesign
{
    [Param("Thickness", Unit = "mm", Min = 3, Max = 8)] public float Thickness = 5f;
    [Param("Width", Unit = "mm", Min = 8, Max = 20)] public float Width = 10f;

    public Regions Regions { get; } = new();

    public Voxels Build(Library lib)
    {
        var strip = new Plate(new(0, 0, 0), new(100, Width, Thickness));
        Regions.Mark("held_end", strip.Face(lib, -Vector3.UnitX));
        Regions.Mark("free_end", strip.Face(lib, Vector3.UnitX));
        return strip.Build(lib);
    }
}
