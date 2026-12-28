using System.Numerics;
using Patina.Sdk;
using PicoGK;

/// <summary>A tube, open at both ends so that powder can leave, with a flange for the centre plate and a pad for the motor.</summary>
[MaxSize(160, 30, 30)]
public sealed class DroneArm : IDesign
{
    [Param("Tube diameter", Unit = "mm", Min = 20, Max = 25)] public float Across = 24f;
    [Param("Tube wall", Unit = "mm", Min = 1.2, Max = 2.5)] public float Wall = 1.8f;
    [Param("Screw hole", Unit = "mm", Min = 2.5, Max = 3.4)] public float Hole = 3.2f;

    public Regions Regions { get; } = new();

    public Voxels Build(Library lib)
    {
        const float Flange = 5, Motor = 150, Middle = 15;
        var part = new Plate(new(0, 0, 0), new(Flange, 30, 30)).Build(lib);
        part.BoolAdd(new Boss(new(Flange, Middle, Middle), Vector3.UnitX, Across, 160 - Flange).Build(lib));
        var pad = new Plate(new(Motor - 10, 5, 20), new(Motor + 10, 25, 30));
        part.BoolAdd(pad.Build(lib));
        part.BoolSubtract(new BoltHole(new(0, Middle, Middle), Vector3.UnitX, Across - (2 * Wall), 160).Build(lib));
        Regions.Mark("motor_mount", pad.Face(lib, Vector3.UnitZ));

        foreach (var a in new[] { -1f, 1f })
        {
            foreach (var b in new[] { -1f, 1f })
            {
                var hole = new BoltHole(new(0, Middle + (a * 11.5f), Middle + (b * 11.5f)), Vector3.UnitX, Hole, Flange);
                part.BoolSubtract(hole.Build(lib));
                Regions.Mark("centre_plate_holes", hole.Wall(lib));
                // Four motor screws on a circle of 16 mm. Their nuts are reached through the open end of the tube.
                part.BoolSubtract(new BoltHole(new(Motor + (a * 5.66f), Middle + (b * 5.66f), 20), Vector3.UnitZ, Hole, 10).Build(lib));
            }
        }
        return part;
    }
}
