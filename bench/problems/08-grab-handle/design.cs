using System.Numerics;
using Patina.Sdk;
using PicoGK;

/// <summary>
/// A grip on two legs, each with a plate and one bolt above the leg. Everything stands on the build plate, so only the two
/// holes need care.
/// </summary>
[MaxSize(50, 125, 44)]
public sealed class GrabHandle : IDesign
{
    [Param("Grip depth", Unit = "mm", Min = 8, Max = 14)] public float Deep = 12f;
    [Param("Grip height", Unit = "mm", Min = 14, Max = 24)] public float High = 17f;
    [Param("Bolt hole", Unit = "mm", Min = 5, Max = 7)] public float Hole = 6.6f;

    public Regions Regions { get; } = new();

    public Voxels Build(Library lib)
    {
        const float Out = 50, Back = 8, Left = 12.5f, Right = 112.5f; // The bolts are 100 mm apart.
        var half = Deep / 2;
        var part = new Plate(new(Out - Deep, Left - half, 0), new(Out, Right + half, High)).Build(lib);
        foreach (var (y, name) in new[] { (Left, "left_mount"), (Right, "right_mount") })
        {
            var plate = new Plate(new(0, y - 12.5f, 0), new(Back, y + 12.5f, 44));
            part.BoolAdd(plate.Build(lib));
            part.BoolAdd(new Plate(new(Back - 1, y - half, 0), new(Out - 1, y + half, High)).Build(lib));
            var hole = new BoltHole(new(0, y, 31), Vector3.UnitX, Hole, Back) { Teardrop = true, TeardropAngle = 70 };
            part.BoolSubtract(hole.Build(lib));
            Regions.Mark(name, hole.Wall(lib));
            Regions.Mark(name, plate.Face(lib, -Vector3.UnitX));
        }

        // The whole grip between the legs, where a hand goes.
        Regions.Mark("grip", new Plate(new(Out - Deep - 1, Left + half + 2, -1), new(Out + 1, Right - half - 2, High + 1)).Build(lib));
        return part;
    }
}
