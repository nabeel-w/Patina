using System.Numerics;
using Patina.Sdk;
using PicoGK;

/// <summary>A block with a gyroid inside. Oil goes through the ends, and water in and out at the top, the other way.</summary>
[MaxSize(60, 25, 35)]
public sealed class GyroidCooler : IDesign
{
    [Param("Cell", Unit = "mm", Min = 7, Max = 9)] public float Cell = 8f;
    [Param("Wall between oil and water", Unit = "mm", Min = 0.9, Max = 1.1)] public float Wall = 1f;

    public Fluids Fluids { get; } = new();

    public Voxels Build(Library lib)
    {
        var core = new GyroidCore(new(0, 0, 0), new(60, 24, 32), Cell, Wall);
        var part = core.Build(lib);
        Fluids.Fill("oil", core.Space(lib, true));
        Fluids.Open("oil_in", "oil", core.Mouth(lib, true, atEnd: false));
        Fluids.Open("oil_out", "oil", core.Mouth(lib, true, atEnd: true));
        Fluids.Fill("water", core.Space(lib, false));
        Fluids.Open("water_in", "water", core.Mouth(lib, false, atEnd: true));
        Fluids.Open("water_out", "water", core.Mouth(lib, false, atEnd: false));
        return part;
    }
}
