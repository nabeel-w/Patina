using System.Numerics;
using Patina.Sdk;
using PicoGK;

/// <summary>A back plate with a wedge under the shelf, whose underside slopes at 51°. Four bolts, two on each side of it.</summary>
[MaxSize(45, 34, 60)]
public sealed class TitaniumBracket : IDesign
{
    [Param("Back plate thickness", Unit = "mm", Min = 3, Max = 8)] public float Back = 4f;
    [Param("Wedge thickness", Unit = "mm", Min = 4, Max = 9)] public float Thick = 8f;
    [Param("Bolt hole", Unit = "mm", Min = 4, Max = 6)] public float Hole = 5.5f;

    public Regions Regions { get; } = new();

    public Voxels Build(Library lib)
    {
        const float Top = 60, Long = 41;
        var part = new Plate(new(0, 0, 0), new(Back, 34, Top)).Build(lib);

        // It would end in a sharp tip 45 mm from the plate, so it is cut off where it is 5 mm high.
        var wedge = new Rib(new(Back, 17, Top), new(45, 0, 0), new(0, 0, -56), Thick).Build(lib);
        wedge.BoolIntersect(new Plate(new(0, 0, 0), new(Back + Long, 34, Top)).Build(lib));
        part.BoolAdd(wedge);
        Regions.Mark("load_face", new Plate(new(Back, 17 - (Thick / 2), 50), new(Back + Long, 17 + (Thick / 2), Top)).Face(lib, Vector3.UnitZ));

        foreach (var y in new[] { 6.5f, 27.5f })
        {
            foreach (var z in new[] { 12f, 46f })
            {
                var hole = new BoltHole(new(0, y, z), Vector3.UnitX, Hole, Back) { Teardrop = true, TeardropAngle = 60 };
                part.BoolSubtract(hole.Build(lib));
                Regions.Mark("bolt_holes", hole.Wall(lib));
            }
        }
        return part;
    }
}
