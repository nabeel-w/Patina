using System.Numerics;
using Patina.Sdk;
using PicoGK;

/// <summary>A flat arm on a mounting plate with four screws. The camera sits on its end, held by a 1/4 inch screw from below.</summary>
[MaxSize(70, 30, 30)]
public sealed class CameraArm : IDesign
{
    [Param("Arm height", Unit = "mm", Min = 6, Max = 11)] public float Deep = 10f;
    [Param("Arm width", Unit = "mm", Min = 14, Max = 26)] public float Wide = 20f;
    [Param("Frame screw hole", Unit = "mm", Min = 3, Max = 4.5)] public float Hole = 4.3f;

    public Regions Regions { get; } = new();

    public Voxels Build(Library lib)
    {
        const float Back = 4, Camera = 60, End = 70;
        var (low, high) = (15 - (Wide / 2), 15 + (Wide / 2));
        var (under, top) = (15 - (Deep / 2), 15 + (Deep / 2));

        var part = new Plate(new(0, 0, 0), new(Back, 30, 30)).Build(lib);
        part.BoolAdd(new Plate(new(Back - 1, low, under), new(End, high, top)).Build(lib));
        part.BoolAdd(new Fillet(new(Back, low, top), new(0, Wide, 0), Vector3.UnitX, Vector3.UnitZ, 2).Build(lib));
        part.BoolAdd(new Fillet(new(Back, low, under), new(0, Wide, 0), Vector3.UnitX, -Vector3.UnitZ, 2).Build(lib));

        // 1/4 inch is 6.35 mm.
        part.BoolSubtract(new BoltHole(new(Camera, 15, under), Vector3.UnitZ, 6.6f, Deep).Build(lib));
        Regions.Mark("camera_plate", new Plate(new(Camera - 10, low, under), new(End, high, top)).Face(lib, Vector3.UnitZ));

        foreach (var y in new[] { 4.5f, 25.5f })
        {
            foreach (var z in new[] { 4.5f, 25.5f })
            {
                var hole = new BoltHole(new(0, y, z), Vector3.UnitX, Hole, Back);
                part.BoolSubtract(hole.Build(lib));
                Regions.Mark("frame_holes", hole.Wall(lib));
            }
        }
        return part;
    }
}
