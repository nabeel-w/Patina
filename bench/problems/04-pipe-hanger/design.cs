using System.Numerics;
using Patina.Sdk;
using PicoGK;

/// <summary>
/// A loop, a rod and a round plate that is screwed onto an M8 stud in the ceiling. The plate widens at 50°, because a flat one
/// would hang over. Bolts beside the rod would have needed flat seats for their heads, which can't be printed this way up.
/// </summary>
[MaxSize(38, 30, 121)]
public sealed class PipeHanger : IDesign
{
    [Param("Loop thickness", Unit = "mm", Min = 3, Max = 6)] public float Loop = 4.25f;
    [Param("Loop width", Unit = "mm", Min = 6, Max = 14)] public float Wide = 10f;
    [Param("Rod diameter", Unit = "mm", Min = 6, Max = 10)] public float Rod = 9f;
    [Param("Stud hole, 6.8 to be tapped M8", Unit = "mm", Min = 5, Max = 7)] public float Stud = 6.8f;

    public Regions Regions { get; } = new();

    public Voxels Build(Library lib)
    {
        // The pipe is 25 mm across, with 0.25 mm of room all round.
        const float Pipe = 25.5f, Plate = 13, PlateThick = 5;
        var outer = (Pipe / 2) + Loop;
        var axis = new Vector3(0, -Wide / 2, outer);
        var ceiling = outer + 100;

        // A teardrop with a smaller one cut out. It stands on a foot, because the bottom of a circle hangs over too.
        var part = new BoltHole(axis, Vector3.UnitY, 2 * outer, Wide) { Teardrop = true, TeardropAngle = 60 }.Build(lib);
        part.BoolIntersect(new Plate(new(-20, -Wide / 2, 0), new(20, Wide / 2, 70)).Build(lib));
        part.BoolAdd(new Plate(new(-0.78f * outer, -Wide / 2, 0), new(0.78f * outer, Wide / 2, 0.38f * outer)).Build(lib));

        var tip = outer + (outer / MathF.Cos(60 * MathF.PI / 180));
        // It starts where the point is wider than the rod, so that its end doesn't hang over.
        var rod = tip - Rod;
        part.BoolAdd(new Boss(new(0, 0, rod), Vector3.UnitZ, Rod, ceiling - rod - 1).Build(lib));
        var cone = new Cone(new(0, 0, ceiling), Plate, PlateThick, 50);
        part.BoolAdd(new Voxels(lib, cone, new BBox3(new(-Plate - 2, -Plate - 2, ceiling - 40), new(Plate + 2, Plate + 2, ceiling + 2))));
        Regions.Mark("ceiling_plate", new Plate(new(-Plate, -Plate, ceiling - 5), new(Plate, Plate, ceiling)).Face(lib, Vector3.UnitZ));

        var hole = new BoltHole(axis, Vector3.UnitY, Pipe, Wide) { Teardrop = true, TeardropAngle = 60 };
        part.BoolSubtract(hole.Build(lib));
        part.BoolSubtract(new BoltHole(new(0, 0, ceiling - 14), Vector3.UnitZ, Stud, 14).Build(lib));

        // The pipe rests on the lower half only.
        var rests = hole.Wall(lib);
        rests.BoolIntersect(new Plate(new(-20, -20, 0), new(20, 20, outer)).Build(lib));
        Regions.Mark("pipe_loop", rests);
        return part;
    }

    /// <summary>A round plate, level on top, that narrows below at an angle to the build plate.</summary>
    private sealed class Cone(Vector3 top, float radius, float thick, float angle) : IImplicit
    {
        private readonly float _sin = MathF.Sin(angle * MathF.PI / 180), _cos = MathF.Cos(angle * MathF.PI / 180);

        public float fSignedDistance(in Vector3 p)
        {
            var below = top.Z - p.Z;
            var away = new Vector2(p.X - top.X, p.Y - top.Y).Length();
            var slope = ((away - radius) * _sin) + ((below - thick) * _cos);
            return MathF.Max(MathF.Max(away - radius, -below), slope);
        }
    }
}
