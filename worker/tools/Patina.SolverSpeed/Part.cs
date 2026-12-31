using Patina.Solver;

namespace Patina.SolverSpeed;

/// <summary>A shape to solve, given by its distance in mm, which is negative inside.</summary>
/// <param name="IsHeld">Whether a place on the surface is held, or kept at a temperature.</param>
/// <param name="IsLoaded">Whether a place on the surface is pushed down, or heated.</param>
internal sealed record Part(
    string Name, (int X, int Y, int Z) SizeMm, Func<double, double, double, double> Distance,
    Func<double, double, double, double, bool> IsHeld, Func<double, double, double, double, bool> IsLoaded)
{
    public static readonly Part[] All =
    [
        // Two plates 6 mm thick. The upright one is held at its back, and the end of the other is pushed down.
        new("Bracket, 60 × 30 × 60 mm", (60, 30, 60), (x, _, z) => Math.Min(x - 6, z - 6), (x, _, _, _) => x == 0, (x, _, _, _) => x == 60),

        // bench/problems/03-camera-arm without its fillets: a slender arm on a plate that four small holes hold.
        new("Camera arm, 70 × 30 × 30 mm", (70, 30, 30),
            (x, y, z) => Math.Max(
                Math.Min(x - 4, Math.Max(Math.Abs(y - 15) - 10, Math.Abs(z - 15) - 5)),
                Math.Max(x <= 4 ? 2.15 - FromHole(y, z) : -99, 3.3 - Math.Sqrt(((x - 60) * (x - 60)) + ((y - 15) * (y - 15))))),
            (x, y, z, size) => x <= 4 && FromHole(y, z) < 2.15 + size, (x, _, z, _) => x >= 50 && z == 20),

        // A gyroid with cells of 10 mm and walls of about 1.6 mm, between two plates of 1 mm. The lower one is held.
        new("Lattice, 30 mm cube", (30, 30, 30),
            (x, y, z) => Math.Min(Gyroid(x, y, z), Math.Min(z - 1, 29 - z)), (_, _, z, _) => z == 0, (_, _, z, _) => z == 30),
    ];

    private static double FromHole(double y, double z) =>
        Math.Sqrt(((Math.Abs(y - 15) - 10.5) * (Math.Abs(y - 15) - 10.5)) + ((Math.Abs(z - 15) - 10.5) * (Math.Abs(z - 15) - 10.5)));

    private static double Gyroid(double x, double y, double z)
    {
        const double turn = 2 * Math.PI / 10;
        var ((sinX, cosX), (sinY, cosY), (sinZ, cosZ)) = (Math.SinCos(x * turn), Math.SinCos(y * turn), Math.SinCos(z * turn));
        // It changes about 1.5 times as fast as the distance.
        return (Math.Abs((sinX * cosY) + (sinY * cosZ) + (sinZ * cosX)) / (1.5 * turn)) - 0.8;
    }

    /// <summary>Water at 20 °C through one of the two channels of a gyroid with cells of 8 mm and walls of about 1 mm, two cells wide and three high.</summary>
    public static FlowProblem Flow(int cell, double m3PerS)
    {
        var (wide, high, size) = ((2 * cell) + 2, (3 * cell) + 2, 8.0 / cell);
        var depths = new float[cell * wide * high];
        for (var i = 0; i < depths.Length; i++)
        {
            var (x, y, z) = ((i % cell) + 0.5, (i / cell % wide) - 0.5, (i / cell / wide) - 0.5);
            var turn = 2 * Math.PI / cell;
            var inside = Math.Min(cell - Math.Abs(y - cell), (1.5 * cell) - Math.Abs(z - (1.5 * cell)));
            var value = (Math.Sin(x * turn) * Math.Cos(y * turn)) + (Math.Sin(y * turn) * Math.Cos(z * turn)) + (Math.Sin(z * turn) * Math.Cos(x * turn));
            depths[i] = (float)Math.Min(inside, (value / (1.5 * turn)) - (0.5 / size));
        }
        return new FlowProblem(new FlowPiece(cell, wide, high, size, depths), m3PerS, 998.2, 1.002e-3);
    }

    public VoxelGrid Grid(double size)
    {
        var (countX, countY, countZ) = ((int)(SizeMm.X / size), (int)(SizeMm.Y / size), (int)(SizeMm.Z / size));
        var fill = new byte[countX * countY * countZ];
        Parallel.For(0, countZ, z =>
        {
            for (var y = 0; y < countY; y++)
                for (var x = 0; x < countX; x++)
                    fill[x + (countX * (y + (countY * z)))] = (byte)Math.Round(VoxelGrid.Full *
                        Math.Clamp(0.5 - (Distance((x + 0.5) * size, (y + 0.5) * size, (z + 0.5) * size) / size), 0, 1));
        });
        var grid = new VoxelGrid(countX, countY, countZ, size, fill);
        grid.ClearSpecks(0.01);
        return grid;
    }

    /// <summary>Returns how many steps it took.</summary>
    public (SolverEstimate, Func<SolverOptions, IProgress<SolverProgress>, CancellationToken, int>) Stress(VoxelGrid grid)
    {
        var (held, loaded) = (Nodes(grid, IsHeld), Nodes(grid, IsLoaded));
        var problem = new StressProblem(
            grid, new ElasticMaterial(110_000, 0.3), [.. held.Select(it => new NodeSupport(it, 0, 0, 0))],
            [.. loaded.Select(it => new NodeForce(it, 0, 0, -100.0 / loaded.Count))]);
        var solver = new VoxelStressSolver();
        return (solver.Estimate(problem), (options, progress, cancel) => solver.Solve(problem, options, progress, cancel).Iterations);
    }

    /// <summary>The lowest frequency, without anything on the part. Returns how many steps it took.</summary>
    public (SolverEstimate, Func<SolverOptions, IProgress<SolverProgress>, CancellationToken, int>) Vibration(VoxelGrid grid)
    {
        var problem = new VibrationProblem(
            grid, new ElasticMaterial(110_000, 0.3), 4.43e-6, [.. Nodes(grid, IsHeld).Select(it => new NodeSupport(it, 0, 0, 0))], []);
        var solver = new VoxelVibrationSolver();
        return (solver.Estimate(problem), (options, progress, cancel) => solver.Solve(problem, options, progress, cancel).Iterations);
    }

    /// <summary>The load at which the part buckles. Its stress is solved first, and isn't counted. Returns how many steps it took.</summary>
    public (SolverEstimate, Func<SolverOptions, IProgress<SolverProgress>, CancellationToken, int>) Buckling(VoxelGrid grid)
    {
        var loaded = Nodes(grid, IsLoaded);
        var problem = new StressProblem(
            grid, new ElasticMaterial(110_000, 0.3), [.. Nodes(grid, IsHeld).Select(it => new NodeSupport(it, 0, 0, 0))],
            [.. loaded.Select(it => new NodeForce(it, 0, 0, -100.0 / loaded.Count))]);
        var stress = new VoxelStressSolver().Solve(problem);
        var solver = new VoxelBucklingSolver();
        return (solver.Estimate(problem), (options, progress, cancel) => solver.Solve(problem, stress, options, progress, cancel).Iterations);
    }

    /// <summary>Returns how many steps it took.</summary>
    public (SolverEstimate, Func<SolverOptions, IProgress<SolverProgress>, CancellationToken, int>) Heat(VoxelGrid grid)
    {
        var (held, loaded) = (Nodes(grid, IsHeld), Nodes(grid, IsLoaded));
        var problem = new HeatProblem(
            grid, 7, [.. held.Select(it => new NodeTemperature(it, 20))], [.. loaded.Select(it => new NodeHeat(it, 10.0 / loaded.Count))], []);
        var solver = new VoxelHeatSolver();
        return (solver.Estimate(grid), (options, progress, cancel) => solver.Solve(problem, options, progress, cancel).Iterations);
    }

    private static List<Node> Nodes(VoxelGrid grid, Func<double, double, double, double, bool> isWanted)
    {
        var found = new List<Node>();
        for (var z = 0; z <= grid.CountZ; z++)
            for (var y = 0; y <= grid.CountY; y++)
                for (var x = 0; x <= grid.CountX; x++)
                    if (isWanted(x * grid.SizeMm, y * grid.SizeMm, z * grid.SizeMm, grid.SizeMm) && Touches(grid, x, y, z))
                        found.Add(new Node(x, y, z));
        return found;
    }

    private static bool Touches(VoxelGrid grid, int x, int y, int z)
    {
        for (var corner = 0; corner < 8; corner++)
            if (grid.Fill(x - (corner & 1), y - (corner >> 1 & 1), z - (corner >> 2)) > 0)
                return true;
        return false;
    }
}
