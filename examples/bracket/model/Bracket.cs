using System;
using System.Numerics;
using Patina.Sdk;
using PicoGK;

/// <summary>Two plates at a right angle, joined by a lattice-filled web.</summary>
[MaxSize(60, 40, 60)]
public sealed class Bracket : IDesign
{
    [Param("Plate thickness", Unit = "mm", Min = 3, Max = 10)] public float Plate = 5f;
    [Param("Gyroid cell", Unit = "mm", Min = 5, Max = 20)] public float Cell = 10f;
    [Param("Gyroid wall", Unit = "mm", Min = 1, Max = 4)] public float Wall = 1.6f;

    public Voxels Build(Library lib)
    {
        var part = Box(lib, new(0, 0, 0), new(60, 40, Plate));      // base plate
        part.BoolAdd(Box(lib, new(0, 0, 0), new(Plate, 40, 60)));   // upright plate

        // Lattice-filled web. It starts 1 mm inside the plates, because shapes that only touch stay separate pieces.
        var web = Box(lib, new(Plate - 1, 0, Plate - 1), new(35, 40, 35));
        web.IntersectImplicit(new Gyroid(Cell, Wall));
        part.BoolAdd(web);
        return part;
    }

    // Patina will supply Box and Gyroid as building blocks later. Until then, the example carries its own.
    private static Voxels Box(Library lib, Vector3 min, Vector3 max) =>
        new(lib, new BoxShape(min, max), new BBox3(min, max));

    private sealed class BoxShape(Vector3 min, Vector3 max) : IImplicit
    {
        private readonly Vector3 _centre = (min + max) / 2;
        private readonly Vector3 _half = (max - min) / 2;

        public float fSignedDistance(in Vector3 p)
        {
            var q = Vector3.Abs(p - _centre) - _half;
            return Vector3.Max(q, Vector3.Zero).Length() + MathF.Min(MathF.Max(q.X, MathF.Max(q.Y, q.Z)), 0);
        }
    }

    private sealed class Gyroid(float cell, float wall) : IImplicit
    {
        public float fSignedDistance(in Vector3 p)
        {
            var s = p * (2 * MathF.PI / cell);
            var value = MathF.Sin(s.X) * MathF.Cos(s.Y) + MathF.Sin(s.Y) * MathF.Cos(s.Z) + MathF.Sin(s.Z) * MathF.Cos(s.X);
            // Dividing by the usual slope turns the value into an approximate distance in mm.
            return MathF.Abs(value) * cell / (2 * MathF.PI * 1.5f) - wall / 2;
        }
    }
}
