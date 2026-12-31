using System.Numerics;

namespace Patina.Solver.Tests;

/// <summary>
/// Parts whose lowest frequency is known. Each gives how far off Patina's is, as a share of the known one. The limit was set before the
/// first result (docs/decisions.md, row 57) and is never loosened.
/// </summary>
internal static class VibrationCases
{
    private const double Density = 7.85e-6; // Steel, in kg/mm³.
    private const double Depth = 10;

    /// <summary>How far a side lies beside the voxels, in voxels. Halfway is about the worst place, because the outer voxels then count too much.</summary>
    public const double Between = 0.5;

    /// <summary>A square beam that is held at one end, and may carry something at the other.</summary>
    /// <param name="lengths">How many times as long as it is deep.</param>
    /// <param name="carries">What it carries, as a share of its own mass.</param>
    /// <param name="offset">How far beyond the end that is, as a share of the length.</param>
    /// <param name="aside">How far its sides lie beside the voxels, in voxels.</param>
    public static double Beam(int voxelsDeep, int lengths, double carries = 0, double offset = 0, double aside = Between)
    {
        var length = Depth * lengths;
        var (part, origin) = Bar(voxelsDeep, length, aside, aside);
        CarriedMass[] carried = [];
        var mass = Density * Depth * Depth * length;
        if (carries > 0)
            carried = [.. Create(part, origin, [new RegionMass("end", mass * carries, new Triple(offset * length, 0, 0))], length).Carried];
        var found = Solve(Create(part, origin, [], length) with { Carried = carried });
        return Off(found, TimoshenkoHz(length, mass * carries, offset * length));
    }

    /// <summary>
    /// The lowest frequency of the beam by Timoshenko's theory, which counts shear and the turning of each slice: S. P. Timoshenko, 1921. For a
    /// slender one that is the usual beam theory. Along the beam it follows the movement, the turning, the bending and the shear, and looks
    /// for the first frequency at which nothing is left to hold the free end.
    /// </summary>
    public static double TimoshenkoHz(double length, double carriedKg, double offset)
    {
        var (modulus, ratio) = (Parts.Steel.YoungsModulusMPa, Parts.Steel.PoissonsRatio);
        const double area = Depth * Depth, inertia = area * area / 12, density = Density / 1000; // In tonnes, for N, mm and s.
        // Cowper, 1966, for a rectangle.
        var shear = 10 * (1 + ratio) / (12 + (11 * ratio)) * area * modulus / (2 * (1 + ratio));
        double Left(double hz)
        {
            var square = Math.Pow(2 * Math.PI * hz, 2);
            double[] Along(double bending, double push)
            {
                double[] at = [0, 0, bending, push];
                const int steps = 400;
                var step = length / steps;
                double[] Change(double[] it) =>
                    [it[1] + (it[3] / shear), it[2] / (modulus * inertia), -it[3] - (density * inertia * square * it[1]), -density * area * square * it[0]];
                double[] Next(double[] from, double[] by, double share) => [.. from.Zip(by, (a, b) => a + (b * share))];
                for (var i = 0; i < steps; i++)
                {
                    var a = Change(at);
                    var b = Change(Next(at, a, step / 2));
                    var c = Change(Next(at, b, step / 2));
                    var d = Change(Next(at, c, step));
                    at = [.. at.Select((it, k) => it + (step / 6 * (a[k] + (2 * b[k]) + (2 * c[k]) + d[k])))];
                }
                // What is carried pushes back on the end as it is moved to and fro.
                var inertial = carriedKg / 1000 * square * (at[0] + (offset * at[1]));
                return [at[2] - (offset * inertial), at[3] - inertial];
            }
            var (first, second) = (Along(1, 0), Along(0, 1 / length));
            return (first[0] * second[1]) - (first[1] * second[0]);
        }
        var (low, step) = (0.0, EulerHz(length) / 200);
        var start = Left(step / 10);
        while (Math.Sign(Left(low + step)) == Math.Sign(start))
            low += step;
        var high = low + step;
        for (var i = 0; i < 60; i++)
        {
            var middle = (low + high) / 2;
            (low, high) = Math.Sign(Left(Math.Max(middle, step / 10))) == Math.Sign(start) ? (middle, high) : (low, middle);
        }
        return low;
    }

    /// <summary>The usual beam theory, for a slender beam that carries nothing.</summary>
    public static double EulerHz(double length) =>
        1.8751041 * 1.8751041 / (2 * Math.PI * length * length) * Math.Sqrt(Parts.Steel.YoungsModulusMPa * Depth * Depth / 12 / (Density / 1000));

    /// <summary>
    /// A square plate that is held along all four edges, 50 times as wide as it is thick. A. W. Leissa, "Vibration of Plates", NASA SP-160,
    /// 1969, gives 35.99 for a thin one.
    /// </summary>
    public static double Plate(int voxelsThick)
    {
        // A quarter is enough, because the plate bulges evenly to both sides of its middle.
        const int width = 50;
        var count = width / 2 * voxelsThick;
        var part = Sheet(count, voxelsThick, Between);
        var held = Parts.Nodes(part).Where(it => it.X == 0 || it.Y == 0 || it.X == count || it.Y == count).Select(it =>
            it.X == count || it.Y == count ? Parts.Fixed(it) : new NodeSupport(it, it.X == 0 ? 0 : null, it.Y == 0 ? 0 : null, null));
        var found = Solve(new VibrationProblem(part, Parts.Steel, Density, [.. held], []));
        var (modulus, ratio) = (Parts.Steel.YoungsModulusMPa, Parts.Steel.PoissonsRatio);
        return Off(found, 35.99 / (2 * Math.PI * width * width) * Math.Sqrt(modulus / (12 * (1 - (ratio * ratio))) / (Density / 1000)));
    }

    /// <summary>A plate 1 mm thick, with its faces so many voxels beside the voxels.</summary>
    public static VoxelGrid Sheet(int count, int voxelsThick, double aside) => new(count, count, voxelsThick + 1, 1.0 / voxelsThick,
        [.. Parts.Places(count, count, voxelsThick + 1).Select(it => (byte)Math.Round((it.Z == 0 ? 1 - aside : it.Z == voxelsThick ? aside : 1) * VoxelGrid.Full))]);

    /// <summary>
    /// A steel block of 20 mm at the end of a beam: how far off it is to say only how heavy it is and where its middle is, compared with the
    /// block itself in voxels. No limit was set for what that leaves out.
    /// </summary>
    /// <param name="onTop">Whether it stands on the beam's last 20 mm, or goes on from its end.</param>
    public static double Block(int voxelsDeep, bool onTop)
    {
        const double length = 100, side = 2 * Depth;
        var size = Depth / voxelsDeep;
        var (along, deep, block) = ((int)(length / size), voxelsDeep, 2 * voxelsDeep);
        var from = onTop ? along - block : along;
        var whole = Parts.Part(from + block, block, onTop ? deep + block : block, size, (x, y, z) => onTop
            ? (y >= deep / 2 && y < deep / 2 + deep && z < deep) || (x >= from && z >= deep)
            : x >= from || (y >= deep / 2 && y < deep / 2 + deep && z >= deep / 2 && z < deep / 2 + deep));
        var held = Parts.Nodes(whole).Where(it => it.X == 0 && it.Y >= deep / 2 && it.Y <= deep / 2 + deep && (onTop ? it.Z <= deep : it.Z >= deep / 2 && it.Z <= deep / 2 + deep));
        var real = Solve(new VibrationProblem(whole, Parts.Steel, Density, [.. held.Select(Parts.Fixed)], []));

        var beam = Parts.Box(along, deep, deep, size);
        var region = onTop
            ? Parts.Flat("block", new((float)(length - side), 0, (float)Depth), new((float)side, 0, 0), new(0, (float)Depth, 0))
            : Parts.Flat("block", new((float)length, 0, 0), new(0, (float)Depth, 0), new(0, 0, (float)Depth));
        var problem = CarriedMass.Create(beam, Vector3.Zero, Parts.Steel, Density, [Held(length), region],
            [new RegionSupport("held", true, true, true)],
            [new RegionMass("block", Density * side * side * side, onTop ? new Triple(0, 0, side / 2) : new Triple(side / 2, 0, 0))]);
        return Off(Solve(problem), real);
    }

    private static SurfaceRegion Held(double _) => Parts.Flat("held", Vector3.Zero, new(0, 0, (float)Depth), new(0, (float)Depth, 0));

    /// <summary>A square bar along x that is 10 mm deep. Its sides lie so many voxels beside the voxels in y and z.</summary>
    public static (VoxelGrid Part, Vector3 OriginMm) Bar(int voxelsDeep, double length, double asideY, double asideZ)
    {
        var size = Depth / voxelsDeep;
        var along = (int)Math.Round(length / size);
        double Share(int at, double from) => Math.Clamp(Math.Min(at + 1, from + voxelsDeep) - Math.Max(at, from), 0, 1);
        var part = new VoxelGrid(along, voxelsDeep + 1, voxelsDeep + 1, size, [.. Parts.Places(along, voxelsDeep + 1, voxelsDeep + 1)
            .Select(it => (byte)Math.Round(Share(it.Y, asideY) * Share(it.Z, asideZ) * VoxelGrid.Full))]);
        return (part, new Vector3(0, (float)(-asideY * size), (float)(-asideZ * size)));
    }

    private static VibrationProblem Create(VoxelGrid part, Vector3 origin, IReadOnlyList<RegionMass> masses, double length)
    {
        var made = CarriedMass.Create(part, origin, Parts.Steel, Density,
            [Held(length), Parts.Flat("end", new((float)length, 0, 0), new(0, (float)Depth, 0), new(0, 0, (float)Depth))],
            [new RegionSupport("held", true, true, true)], masses);
        return made;
    }

    private static double Solve(VibrationProblem problem) => new VoxelVibrationSolver().Solve(problem).FrequencyHz;

    private static double Off(double found, double known) => found / known - 1;
}
