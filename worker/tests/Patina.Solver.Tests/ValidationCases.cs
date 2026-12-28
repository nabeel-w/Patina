using System.Numerics;
using Patina.Checks;

namespace Patina.Solver.Tests;

/// <summary>
/// Problems with a known answer, solved and read the way Patina does it for a real part. Each gives how far off the answer is, as a
/// share of the known one. The limits were set before the first result (docs/decisions.md, row 32) and are never loosened.
/// A highest stress also comes with how much it differs from the answer of voxels twice the size, as Patina compares them.
/// </summary>
internal static class ValidationCases
{
    // So that no shape lies exactly on the voxels, which could flatter it. In voxels.
    private static readonly Vector2 Aside = new(0.3f, 0.15f);

    /// <summary>The largest error of any stress in a block that is stretched and sheared evenly.</summary>
    public static double Patch(int voxels)
    {
        // How far a place moves, as a share of where it is.
        double[,] stretch = { { 1e-3, 4e-4, -2e-4 }, { 1e-4, -5e-4, 3e-4 }, { 6e-4, -1e-4, 8e-4 } };
        var part = Parts.Box(voxels, voxels, voxels, 10.0 / voxels);
        Triple Moved(Node it)
        {
            double Along(int i) => part.SizeMm * ((stretch[i, 0] * it.X) + (stretch[i, 1] * it.Y) + (stretch[i, 2] * it.Z));
            return new(Along(0), Along(1), Along(2));
        }
        bool IsOutside(Node it) => it.X == 0 || it.Y == 0 || it.Z == 0 || it.X == voxels || it.Y == voxels || it.Z == voxels;
        var solution = new VoxelStressSolver().Solve(new StressProblem(part, Parts.Steel,
            [.. Parts.Nodes(part).Where(IsOutside).Select(it => new NodeSupport(it, Moved(it).X, Moved(it).Y, Moved(it).Z))], []));

        // Hooke's law.
        var (modulus, ratio) = (Parts.Steel.YoungsModulusMPa, Parts.Steel.PoissonsRatio);
        var shear = modulus / (2 * (1 + ratio));
        var spread = 2 * shear * ratio / (1 - (2 * ratio)) * (stretch[0, 0] + stretch[1, 1] + stretch[2, 2]);
        double Direct(int i) => (2 * shear * stretch[i, i]) + spread;
        double Shear(int i, int j) => shear * (stretch[i, j] + stretch[j, i]);
        double[] expected = [Direct(0), Direct(1), Direct(2), Shear(0, 1), Shear(1, 2), Shear(2, 0)];
        return Enumerable.Range(0, solution.Elements).Select(it => solution.StressMPa(it))
            .SelectMany(it => new[] { it.XX, it.YY, it.ZZ, it.XY, it.YZ, it.ZX }.Zip(expected, (found, right) => Math.Abs(found - right)))
            .Max() / expected.Max(Math.Abs);
    }

    /// <summary>The movement at the end of a beam 20 times as long as it is deep, and the bending stress halfway along it.</summary>
    public static (double Movement, double Stress) Cantilever(int voxelsDeep)
    {
        const double depth = 10, length = 200, force = 100;
        var part = Parts.Box(20 * voxelsDeep, voxelsDeep, voxelsDeep, depth / voxelsDeep);
        var reader = Read(part, new StressProblem(part, Parts.Steel,
            [.. Parts.Nodes(part).Where(it => it.X == 0).Select(Parts.Fixed)], [.. Parts.OnEnd(part, 0, 0, -force)]));
        const double inertia = depth * depth * depth * depth / 12;
        var moved = force * length * length * length / (3 * Parts.Steel.YoungsModulusMPa * inertia);
        const double stress = force * (length / 2) * (depth / 2) / inertia;
        var top = new SurfacePatch(new((float)length / 2, (float)depth / 2, (float)depth), Vector3.UnitZ);
        return (Off(reader.MovementAt(new((float)length, (float)depth / 2, (float)depth / 2))!.Value, moved), Off(reader.StressAt(top)!.Value.VonMises, stress));
    }

    /// <summary>
    /// The highest stress at a small round hole in a large plate, which is 3 times the pull. The plate is cut off at 3 times the
    /// radius. What Kirsch's solution of 1898 gives there pushes on the cut, so the answer is that of a plate without an end.
    /// </summary>
    public static (double Off, double Difference) PlateWithHole(int voxelsAcross)
    {
        const double radius = 5, pull = 100;
        var size = 2 * radius / voxelsAcross;
        var count = 3 * voxelsAcross;
        var (x0, y0) = ((count / 2.0 + Aside.X) * size, (count / 2.0 + Aside.Y) * size);
        var part = Parts.Shape(count, count, 4, size, (x, y) => radius - Math.Sqrt(((x - x0) * (x - x0)) + ((y - y0) * (y - y0))));

        (double XX, double YY, double XY) Kirsch(double x, double y)
        {
            var (r, angle) = (Math.Sqrt((x * x) + (y * y)), Math.Atan2(y, x));
            var (two, four) = (radius * radius / (r * r), radius * radius * radius * radius / (r * r * r * r));
            var out_ = pull / 2 * (1 - two + ((1 - (4 * two) + (3 * four)) * Math.Cos(2 * angle)));
            var around = pull / 2 * (1 + two - ((1 + (3 * four)) * Math.Cos(2 * angle)));
            var shear = -pull / 2 * (1 + (2 * two) - (3 * four)) * Math.Sin(2 * angle);
            var (c, s) = (Math.Cos(angle), Math.Sin(angle));
            return ((out_ * c * c) + (around * s * s) - (2 * shear * s * c), (out_ * s * s) + (around * c * c) + (2 * shear * s * c),
                ((out_ - around) * s * c) + (shear * ((c * c) - (s * s))));
        }

        StressProblem Pulled(VoxelGrid it)
        {
            var forces = new List<NodeForce>();
            for (var layer = 0; layer < it.CountZ; layer++)
                for (var i = 0; i < it.CountX; i++)
                    foreach (var side in new[] { 0, it.CountX })
                    {
                        var facing = side == 0 ? -1 : 1;
                        var alongX = Kirsch((side * it.SizeMm) - x0, ((i + 0.5) * it.SizeMm) - y0);
                        var alongY = Kirsch(((i + 0.5) * it.SizeMm) - x0, (side * it.SizeMm) - y0);
                        var share = it.SizeMm * it.SizeMm / 4 * facing;
                        foreach (var (a, b) in new[] { (0, 0), (0, 1), (1, 0), (1, 1) })
                        {
                            forces.Add(new(new Node(side, i + a, layer + b), share * alongX.XX, share * alongX.XY, 0));
                            forces.Add(new(new Node(i + a, side, layer + b), share * alongY.XY, share * alongY.YY, 0));
                        }
                    }
            return new StressProblem(it, Parts.Steel, [.. Flat(it)], forces);
        }
        // The plate can't get thinner, so there is also a stress through it: 0.3 of the one around the hole.
        return Peak(part, Pulled, Round((float)x0, (float)y0, radius, size, 2 * size), Uneven(3 * pull, 0));
    }

    /// <summary>The highest stress inside a thick pipe under pressure, with radii of 5 and 10 mm. From Lamé's formulas.</summary>
    public static (double Off, double Difference) ThickCylinder(int voxelsThrough)
    {
        const double inner = 5, outer = 10, pressure = 10;
        var size = (outer - inner) / voxelsThrough;
        var count = (4 * voxelsThrough) + 4;
        var (x0, y0) = ((count / 2.0 + Aside.X) * size, (count / 2.0 + Aside.Y) * size);
        var part = Parts.Shape(count, count, 4, size, (x, y) =>
            Math.Abs(Math.Sqrt(((x - x0) * (x - x0)) + ((y - y0) * (y - y0))) - ((inner + outer) / 2)) - ((outer - inner) / 2));
        var all = Round((float)x0, (float)y0, inner, size, 0.5 * size).Concat(Round((float)x0, (float)y0, inner, size, 1.5 * size))
            .Concat(Round((float)x0, (float)y0, inner, size, 2.5 * size)).Concat(Round((float)x0, (float)y0, inner, size, 3.5 * size));
        var inside = new SurfaceRegion("inside", [.. all]);
        StressProblem Pressed(VoxelGrid it) =>
            LoadCase.Create(it, Vector3.Zero, Parts.Steel, [inside], [], new RegionLoad("pressure", "inside", null, pressure)) with { Supports = [.. Flat(it)] };
        var around = pressure * ((outer * outer) + (inner * inner)) / ((outer * outer) - (inner * inner));
        return Peak(part, Pressed, Round((float)x0, (float)y0, inner, size, 2 * size), Uneven(around, -pressure));
    }

    /// <summary>The largest error of any temperature in a wall that is 100 °C on one side and 20 °C on the other.</summary>
    public static double FlatWall(int voxelsThrough)
    {
        var part = Parts.Box(voxelsThrough, 4, 4, 20.0 / voxelsThrough);
        var solution = new VoxelHeatSolver().Solve(new HeatProblem(part, 15,
            [.. Parts.Nodes(part).Where(it => it.X == 0 || it.X == voxelsThrough).Select(it => new NodeTemperature(it, it.X == 0 ? 100 : 20))], [], []));
        return Parts.Nodes(part).Max(it => Math.Abs(solution.Celsius(it)!.Value - (100 - (80.0 * it.X / voxelsThrough)))) / 80;
    }

    private static double Off(double found, double expected) => (found - expected) / expected;

    /// <summary>Von Mises stress at a surface where two stresses are known, in a slice that can't get thinner or thicker.</summary>
    private static double Uneven(double first, double second)
    {
        var through = Parts.Steel.PoissonsRatio * (first + second);
        return Math.Sqrt((((first - second) * (first - second)) + ((second - through) * (second - through)) + ((through - first) * (through - first))) / 2);
    }

    /// <summary>A slice of something long: it can't get thinner. Two corners keep it from sliding and turning, without a force.</summary>
    private static IEnumerable<NodeSupport> Flat(VoxelGrid part)
    {
        foreach (var node in Parts.Nodes(part).Where(it => (it.Z == 0 || it.Z == part.CountZ) && IsPart(it)))
            yield return new NodeSupport(node, null, null, 0);
        var solid = Parts.Places(part.CountX, part.CountY, 1).Where(it => part.Fill(it.X, it.Y, 0) == VoxelGrid.Full).ToArray();
        yield return new NodeSupport(new Node(solid[0].X, solid[0].Y, 0), 0, 0, null);
        yield return new NodeSupport(new Node(solid[^1].X, solid[^1].Y, 0), 0, null, null);

        bool IsPart(Node it) => Parts.Places(2, 2, 2).Any(by => part[it.X - by.X, it.Y - by.Y, it.Z - by.Z]);
    }

    private static SurfacePatch[] Round(float x, float y, double radius, double size, double z)
    {
        var count = (int)Math.Ceiling(2 * Math.PI * radius / size * 2);
        var area = (float)(2 * Math.PI * radius / count * size);
        return [.. from i in Enumerable.Range(0, count)
                   let angle = 2 * Math.PI * i / count
                   let outwards = new Vector3((float)Math.Cos(angle), (float)Math.Sin(angle), 0)
                   select new SurfacePatch(new Vector3(x, y, (float)z) + (outwards * (float)radius), -outwards * area)];
    }

    private static (double Off, double Difference) Peak(VoxelGrid part, Func<VoxelGrid, StressProblem> problem, SurfacePatch[] surface, double expected)
    {
        var larger = part.Coarser();
        var (fine, coarse) = (Read(part, problem(part)).Read(surface), Read(larger, problem(larger)).Read(surface));
        var (peak, rough) = (StressReader.Peak(surface, fine)!.Value, StressReader.Peak(surface, coarse)!.Value);
        var both = TwoSizes.Compare(peak.VonMisesMPa, rough.VonMisesMPa, peak.AtMm, fine, coarse);
        return (Off(peak.VonMisesMPa, expected), both.Coarse is null ? double.NaN : both.Difference);
    }

    private static StressReader Read(VoxelGrid part, StressProblem problem) => new(part, Vector3.Zero, new VoxelStressSolver().Solve(problem));
}
