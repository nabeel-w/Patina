using System.Numerics;
using Patina.Sdk;
using PicoGK;

/// <summary>A back plate with a sloping arm and a lip that keeps the strap on. One screw above the arm and one below.</summary>
[MaxSize(28, 20, 60)]
public sealed class CoatHook : IDesign
{
    [Param("Back plate thickness", Unit = "mm", Min = 4, Max = 8)] public float Back = 5f;
    [Param("Arm thickness", Unit = "mm", Min = 6, Max = 20)] public float Thick = 12f;
    [Param("Screw hole", Unit = "mm", Min = 3, Max = 5)] public float Hole = 4.5f;

    public Regions Regions { get; } = new();

    public Voxels Build(Library lib)
    {
        const float LipTop = 43, ArmTop = 36, Strap = 18, Lip = 5;
        var (low, high) = (10 - (Thick / 2), 10 + (Thick / 2));

        // A wedge with an underside at 48°, cut off at the end of the lip, with a slot for the strap.
        var arm = new Rib(new(Back, 10, LipTop), new(28, 0, 0), new(0, 0, -31), Thick).Build(lib);
        arm.BoolIntersect(new Plate(new(0, 0, 0), new(Back + Strap + Lip, 20, 60)).Build(lib));
        arm.BoolSubtract(new Plate(new(Back, -2, ArmTop), new(Back + Strap, 22, 62)).Build(lib));
        arm.BoolAdd(new Fillet(new(Back + Strap, low, ArmTop), new(0, Thick, 0), -Vector3.UnitX, Vector3.UnitZ, 2).Build(lib));

        var part = new Plate(new(0, 0, 0), new(Back, 20, 60)).Build(lib);
        part.BoolAdd(arm);
        Regions.Mark("hook_tip", new Plate(new(Back + 6, low, 30), new(Back + Strap - 2, high, ArmTop)).Face(lib, Vector3.UnitZ));

        // A screwdriver reaches the upper one over the lip, and the lower one under the arm.
        foreach (var z in new[] { 6f, 53f })
        {
            var hole = new BoltHole(new(0, 10, z), Vector3.UnitX, Hole, Back) { Teardrop = true, TeardropAngle = 60 };
            part.BoolSubtract(hole.Build(lib));
            Regions.Mark("screw_holes", hole.Wall(lib));
        }
        return part;
    }
}
