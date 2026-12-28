using System.Numerics;
using Patina.Sdk;
using PicoGK;

/// <summary>A back plate with a wedge under the shelf. The wedge slopes at 51°, so it prints standing up without supports. Four screws, two on each side of it.</summary>
[MaxSize(46, 30, 60)]
public sealed class ShelfBracket : IDesign
{
    [Param("Back plate thickness", Unit = "mm", Min = 3, Max = 8)] public float Back = 5f;
    [Param("Wedge thickness", Unit = "mm", Min = 4, Max = 10)] public float Thick = 10f;
    [Param("Screw hole", Unit = "mm", Min = 3, Max = 6)] public float Hole = 4.5f;

    public Regions Regions { get; } = new();

    public Voxels Build(Library lib)
    {
        var part = new Plate(new(0, 0, 0), new(Back, 30, 60)).Build(lib);

        // It would end in a sharp tip 45 mm from the plate, so it is cut off where it is 5 mm high.
        const float Top = 60, Tip = 51;
        var wedge = new Rib(new(Back, 15, Top), new(45, 0, 0), new(0, 0, -56), Thick).Build(lib);
        wedge.BoolIntersect(new Plate(new(0, 0, 0), new(Tip - 5, 30, Top)).Build(lib));
        part.BoolAdd(wedge);
        Regions.Mark("shelf_face", new Plate(new(Back, 15 - (Thick / 2), 50), new(Tip - 5, 15 + (Thick / 2), Top)).Face(lib, Vector3.UnitZ));

        // Two heights, so that the screws hold the bracket against tipping.
        foreach (var y in new[] { 5f, 25f })
        {
            foreach (var z in new[] { 12f, 46f })
            {
                var hole = new BoltHole(new(0, y, z), Vector3.UnitX, Hole, Back) { Teardrop = true, TeardropAngle = 60 };
                part.BoolSubtract(hole.Build(lib));
                Regions.Mark("wall_holes", hole.Wall(lib));
            }
        }
        return part;
    }
}
