namespace Patina.Solver.Tests;

/// <summary>Shapes with a flow through them that is known, for <see cref="VoxelFlowTests"/> and docs/simulation.md.</summary>
internal static class FlowCases
{
    /// <summary>A piece that is one voxel long, for a channel that is the same all along.</summary>
    public static FlowPiece Channel(int side, Func<double, double, double> depth) => Piece(1, side, side, (_, y, z) => depth(y - (side / 2.0), z - (side / 2.0)));

    /// <summary>One cubic cell of a lattice that goes on in every direction. The numbers go from 0 to 1.</summary>
    public static FlowPiece Cell(int side, Func<double, double, double, double> depth) =>
        Piece(side, side, side, (x, y, z) => depth(x / side, y / side, z / side), repeatsAcross: true);

    /// <param name="depth">How far inside the fluid it is, for the middle of a voxel, in voxels.</param>
    public static FlowPiece Piece(int x, int y, int z, Func<double, double, double, double> depth, bool repeatsAcross = false)
    {
        var depths = new float[x * y * z];
        for (var at = 0; at < depths.Length; at++)
            depths[at] = (float)depth((at % x) + 0.5, (at / x % y) + 0.5, (at / x / y) + 0.5);
        return new FlowPiece(x, y, z, 1, depths) { RepeatsAcross = repeatsAcross };
    }

    public static double Gyroid(double x, double y, double z)
    {
        const double k = 2 * Math.PI;
        return (Math.Cos(k * x) * Math.Sin(k * y)) + (Math.Cos(k * y) * Math.Sin(k * z)) + (Math.Cos(k * z) * Math.Sin(k * x));
    }

    /// <summary>One channel of a gyroid without a wall, half of the space. Jung and Torquato, Phys. Rev. E 72, 056319 (2005), table III.</summary>
    public static FlowPiece GyroidChannel(int side) => Cell(side, (x, y, z) => -Gyroid(x, y, z));

    public const double GyroidPermeability = 2.2889e-3;

    /// <summary>
    /// Spheres in a cubic grid. Sangani and Acrivos, Int. J. Multiphase Flow 8 (1982) 343, as given in table I of Jung and Torquato, by the
    /// diameter of the spheres as a share of the distance between them.
    /// </summary>
    public static readonly (double Diameter, double Permeability)[] Spheres = [(0.4, 1.2327e-1), (0.6, 4.4501e-2), (0.8, 1.3197e-2), (0.95, 4.0031e-3)];

    public static FlowPiece Sphere(int side, double diameter) =>
        Cell(side, (x, y, z) => (new Vector(x, y, z) - new Vector(0.5, 0.5, 0.5)).Length - (diameter / 2));

    /// <summary>
    /// The wall of a gyroid with both channels open, as Kim, Tran and Philip printed it (J. Fluid Mech. 1028, A8, 2026), in a pipe.
    /// </summary>
    /// <param name="side">Voxels in one cell.</param>
    /// <param name="open">The share that is open.</param>
    /// <param name="pipe">Its diameter, in cells.</param>
    public static FlowPiece GyroidInPipe(int side, double open, double pipe)
    {
        var values = Enumerable.Range(0, side * side * side).Select(it => Math.Abs(Gyroid((it % side + 0.5) / side, (it / side % side + 0.5) / side, (it / side / side + 0.5) / side))).Order().ToArray();
        var level = values[(int)((1 - open) * values.Length)];
        var across = (int)Math.Ceiling(pipe * side) + 2;
        return Piece(side, across, across, (x, y, z) =>
        {
            var (b, c) = (y - (across / 2.0), z - (across / 2.0));
            // The gyroid's number grows about this much for each voxel, so that both are distances.
            const double slope = 2 * Math.PI * 1.4;
            return Math.Min((pipe * side / 2) - Math.Sqrt((b * b) + (c * c)), (Math.Abs(Gyroid(x / side, b / side, c / side)) - level) * side / slope);
        });
    }

    /// <summary>
    /// What they measured, as a fit through all flows: pressure loss for each metre = viscosity ÷ K1 × speed + density ÷ K2 × speed². The pipe
    /// is 20.6 mm wide. Table 1 of the paper.
    /// </summary>
    public static readonly (string Name, double Open, double CellMm, double K1, double K2)[] Printed =
    [
        ("G1", 0.84, 4, 0.41e-7, 1.14e-3), ("G2", 0.85, 6, 0.93e-7, 1.94e-3), ("G3", 0.85, 9, 1.98e-7, 2.98e-3),
        ("G4", 0.86, 9, 1.66e-7, 3.09e-3), ("G4 in metal", 0.86, 9, 1.42e-7, 2.67e-3), ("G5", 0.85, 12, 2.37e-7, 2.75e-3),
        ("70% open", 0.70, 12, 0.74e-7, 1.29e-3), ("55% open", 0.55, 12, 0.28e-7, 0.28e-3),
    ];

    /// <summary>Table I of Ghia, Ghia and Shin, J. Comput. Phys. 48 (1982) 387, for a Reynolds number of 100: height, and speed along x.</summary>
    public static readonly (double Height, double Speed)[] Lid =
    [
        (0.9766, 0.84123), (0.9688, 0.78871), (0.9609, 0.73722), (0.9531, 0.68717), (0.8516, 0.23151), (0.7344, 0.00332), (0.6172, -0.13641),
        (0.5, -0.20581), (0.4531, -0.21090), (0.2813, -0.15662), (0.1719, -0.10150), (0.1016, -0.06434), (0.0703, -0.04775), (0.0625, -0.04192), (0.0547, -0.03717),
    ];

    public static FlowPiece Square(int across) => Channel(across, (_, _) => 1);

    public static FlowPiece Turned(int across) =>
        Channel((int)(across * 1.5) + 2, (y, z) => (across / Math.Sqrt(2)) - Math.Max(Math.Abs(y + z), Math.Abs(y - z)));

    /// <summary>Its middle isn't on the voxels, because that would flatter it.</summary>
    public static FlowPiece Round(int across) =>
        Channel(across + 2, (y, z) => (across / 2.0) - Math.Sqrt(((y - 0.3) * (y - 0.3)) + ((z - 0.2) * (z - 0.2))));

    // Shah and London, Laminar Flow Forced Convection in Ducts (1978).
    public static double OffSquare(FlowPiece piece, int across) => OffFriction(piece, 56.91, across * across, across, 50);

    public static double OffRound(int across) => OffFriction(Round(across), 64, Math.PI / 4 * across * across, across, 50);

    /// <summary>How far the strongest backflow under a moving lid is from the published one, as a share.</summary>
    public static double OffLid(int across)
    {
        var box = new FlowPiece(across, 1, across, 1, [.. Enumerable.Repeat(1f, across * across)]) { HasLid = true, RepeatsAcross = true };
        // Water, with a lid that is fast enough for a Reynolds number of 100.
        var found = new VoxelFlowSolver().Solve(new FlowProblem(box, 100 * 1e-6 / (across * 1e-3) * across * 1e-6, 1000, 0.001));
        var most = Enumerable.Range(0, across).Min(z => (found.Speed!((across / 2) - 1, 0, z) + found.Speed(across / 2, 0, z)) / 2);
        return (most / Lid.Min(it => it.Speed)) - 1;
    }

    /// <summary>How far the flow through a channel is from f × Re, its friction factor times its Reynolds number.</summary>
    /// <param name="areaMm2">Of the exact shape.</param>
    public static double OffFriction(FlowPiece piece, double exact, double areaMm2, double hydraulicMm, double reynolds)
    {
        const double density = 1000, viscosity = 0.001;
        var speed = reynolds * viscosity / density / (hydraulicMm / 1000);
        var found = new VoxelFlowSolver().Solve(new FlowProblem(piece, speed * areaMm2 * 1e-6, density, viscosity));
        // Darcy: pressure for each metre = f ÷ diameter × density × speed² ÷ 2.
        var friction = found.PressurePaPerM * hydraulicMm / 1000 * 2 / (density * speed * speed);
        return (friction * reynolds / exact) - 1;
    }

    /// <summary>The permeability of a cell 1 long, for a flow without inertia.</summary>
    public static double Permeability(FlowPiece piece)
    {
        var problem = new FlowProblem(piece, 1e-9, 1000, 0.001) { IsCreeping = true };
        return new VoxelFlowSolver().Solve(problem).PermeabilityMm2(problem) / (piece.CountX * piece.CountX);
    }

    /// <summary>Water in a printed gyroid. Gives back the calculated and the measured pressure for each metre.</summary>
    /// <param name="reynolds">With the speed as if the pipe were empty, and the size of a cell.</param>
    public static (FlowSolution Found, double MeasuredPaPerM) InPrinted((string Name, double Open, double CellMm, double K1, double K2) it, double reynolds, int side)
    {
        const double pipe = 20.6, density = 998, viscosity = 1.0e-3;
        var speed = reynolds * viscosity / density / (it.CellMm / 1000);
        var cell = GyroidInPipe(side, it.Open, pipe / it.CellMm);
        var piece = new FlowPiece(cell.CountX, cell.CountY, cell.CountZ, it.CellMm / side, cell.Depths.ToArray());
        var found = new VoxelFlowSolver().Solve(new FlowProblem(piece, speed * Math.PI / 4 * pipe * pipe * 1e-6, density, viscosity));
        return (found, (viscosity / it.K1 * speed) + (density / it.K2 * speed * speed));
    }

    private readonly record struct Vector(double X, double Y, double Z)
    {
        public double Length => Math.Sqrt((X * X) + (Y * Y) + (Z * Z));

        public static Vector operator -(Vector a, Vector b) => new(a.X - b.X, a.Y - b.Y, a.Z - b.Z);
    }
}
