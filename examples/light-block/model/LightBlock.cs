using System.Numerics;
using Patina.Sdk;
using PicoGK;

/// <summary>A light block: a solid rim, a gyroid inside, and holes that let the powder out.</summary>
[MaxSize(40, 40, 24)]
public sealed class LightBlock : IDesign
{
    [Param("Gyroid cell", Unit = "mm", Min = 6, Max = 12)] public float Cell = 9f;
    [Param("Gyroid wall", Unit = "mm", Min = 1.2, Max = 1.6)] public float Wall = 1.4f;
    [Param("Rim", Unit = "mm", Min = 1.5, Max = 4)] public float Rim = 2f;

    public Voxels Build(Library lib) =>
        new GyroidBlock(new Vector3(0, 0, 0), new Vector3(39, 39, 24), Cell, Wall) { Rim = Rim }.Build(lib);
}
