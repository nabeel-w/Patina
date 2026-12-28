using System.Numerics;
using Patina.Sdk;
using PicoGK;

/// <summary>A shelf and a wall plate at a right angle, joined by a lattice-filled web. Two screws hold it.</summary>
[MaxSize(60, 40, 60)]
public sealed class Bracket : IDesign
{
    [Param("Plate thickness", Unit = "mm", Min = 3, Max = 10)] public float Plate = 5f;
    [Param("Screw hole", Unit = "mm", Min = 3, Max = 8)] public float Hole = 4.5f;
    [Param("Gyroid cell", Unit = "mm", Min = 8, Max = 20)] public float Cell = 10f;
    [Param("Gyroid wall", Unit = "mm", Min = 1.5, Max = 2.8)] public float Wall = 1.6f;

    // Every value above works with 0.5 mm voxels. A gyroid needs walls of 3 voxels, and of at most 0.35 of a cell.

    // The names that requirements.yaml uses for loads and supports.
    public Regions Regions { get; } = new();

    public Voxels Build(Library lib)
    {
        var shelf = new Plate(new(0, 0, 0), new(60, 40, Plate));
        var wallPlate = new Plate(new(0, 0, 0), new(Plate, 40, 60));
        var part = shelf.Build(lib);
        part.BoolAdd(wallPlate.Build(lib));

        // It starts 1 mm inside the plates, because shapes that only touch stay separate pieces.
        var web = new Plate(new(Plate - 1, 0, Plate - 1), new(35, 40, 35));
        part.BoolAdd(new GyroidInfill(Cell, Wall).Fill(web.Build(lib)));

        foreach (var y in new[] { 10f, 30f })
        {
            // On its side, a round hole has a level ceiling. A teardrop prints without supports.
            var hole = new BoltHole(new(0, y, 48), Vector3.UnitX, Hole, Plate) { Teardrop = true };
            part.BoolSubtract(hole.Build(lib));
            Regions.Mark("bolt_holes", hole.Wall(lib));
        }
        Regions.Mark("load_face", shelf.Face(lib, Vector3.UnitZ));
        return part;
    }
}
