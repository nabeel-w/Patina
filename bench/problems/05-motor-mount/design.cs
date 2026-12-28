using System.Numerics;
using Patina.Sdk;
using PicoGK;

/// <summary>
/// Two plates joined by a floor and two webs. Everything stands on the build plate, so only the holes need care. The webs
/// leave room for the motor's shaft between them.
/// </summary>
[MaxSize(80, 42, 42)]
public sealed class MotorMount : IDesign
{
    [Param("Plate thickness", Unit = "mm", Min = 3, Max = 6)] public float Thick = 4f;
    [Param("Web thickness", Unit = "mm", Min = 1.5, Max = 4)] public float Web = 2.5f;
    [Param("Web height", Unit = "mm", Min = 10, Max = 30)] public float High = 25f;
    [Param("Screw hole", Unit = "mm", Min = 3, Max = 4.5)] public float Hole = 4.5f;
    [Param("Motor screw spacing", Unit = "mm", Min = 28, Max = 32)] public float Spacing = 31f;

    public Regions Regions { get; } = new();

    public Voxels Build(Library lib)
    {
        const float Out = 80, Side = 42, Middle = 21, Shaft = 18, Apart = 23;
        var part = new Plate(new(0, Middle - 21, 0), new(Thick, Middle + 21, Side)).Build(lib);
        var motor = new Plate(new(Out - Thick, Middle - 21, 0), new(Out, Middle + 21, Side));
        part.BoolAdd(motor.Build(lib));

        var (from, to) = (Thick - 1, Out - Thick + 1);
        var (low, high) = (Middle - (Apart / 2), Middle + (Apart / 2));
        part.BoolAdd(new Plate(new(from, low, 0), new(to, high, 4)).Build(lib));
        part.BoolAdd(new Plate(new(from, low, 0), new(to, low + Web, High)).Build(lib));
        part.BoolAdd(new Plate(new(from, high - Web, 0), new(to, high, High)).Build(lib));

        part.BoolSubtract(new BoltHole(new(Out - Thick, Middle, 21), Vector3.UnitX, Shaft, Thick) { Teardrop = true, TeardropAngle = 60 }.Build(lib));
        Regions.Mark("motor_face", motor.Face(lib, Vector3.UnitX));
        foreach (var y in new[] { -Spacing / 2, Spacing / 2 })
        {
            foreach (var z in new[] { -Spacing / 2, Spacing / 2 })
            {
                var frame = new BoltHole(new(0, Middle + y, 21 + z), Vector3.UnitX, Hole, Thick) { Teardrop = true, TeardropAngle = 60 };
                part.BoolSubtract(frame.Build(lib));
                Regions.Mark("frame_holes", frame.Wall(lib));
                part.BoolSubtract(new BoltHole(new(Out - Thick, Middle + y, 21 + z), Vector3.UnitX, Hole, Thick) { Teardrop = true, TeardropAngle = 60 }.Build(lib));
            }
        }
        return part;
    }
}
