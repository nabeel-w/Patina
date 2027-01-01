using static System.FormattableString;

namespace Patina.Solver;

/// <summary>
/// A piece of a channel in voxels, with the flow along x. What leaves at one end comes in at the other, as in an endless row of the
/// same piece. The other sides of the box are walls, unless they repeat too.
/// </summary>
public sealed class FlowPiece
{
    private readonly float[] _depths;

    /// <param name="depths">
    /// How far the middle of each voxel is inside the fluid, in any unit, along x, then y, then z. 0 or less is a wall. Between two voxels
    /// the surface is taken to lie where a straight line between their numbers crosses 0. It isn't copied.
    /// </param>
    public FlowPiece(int countX, int countY, int countZ, double sizeMm, float[] depths)
    {
        if (countX < 1 || countY < 1 || countZ < 1)
            throw new ArgumentOutOfRangeException(nameof(countX), "A piece needs at least one voxel in each direction.");
        if (!(sizeMm > 0) || !double.IsFinite(sizeMm))
            throw new ArgumentOutOfRangeException(nameof(sizeMm), "The voxel size must be above 0.");
        if ((long)countX * countY * countZ != depths.Length)
            throw new ArgumentException("There must be one value for each voxel.", nameof(depths));
        if (depths.Any(it => !float.IsFinite(it)))
            throw new ArgumentException("Every voxel needs a usable number.", nameof(depths));
        (CountX, CountY, CountZ, SizeMm, _depths) = (countX, countY, countZ, sizeMm, depths);
        OpenVoxels = depths.Count(it => it > 0);
    }

    public int CountX { get; }

    public int CountY { get; }

    public int CountZ { get; }

    public double SizeMm { get; }

    /// <summary>Whether the piece also repeats along y and z, as one cell of an endless lattice does.</summary>
    public bool RepeatsAcross { get; init; }

    /// <summary>For the tests: both ends are walls, and the wall at the highest z moves along x. Nothing else drives the flow.</summary>
    internal bool HasLid { get; init; }

    public double LengthMm => CountX * SizeMm;

    public int OpenVoxels { get; }

    internal ReadOnlySpan<float> Depths => _depths;

    /// <summary>Which voxel is next to this one on one axis, or -1 for a wall.</summary>
    internal static int Next(int at, int count, bool repeats) => at >= 0 && at < count ? at : repeats ? (at + count) % count : -1;
}

/// <summary>A flow that is asked to go through a piece. The fluid doesn't change with temperature or pressure.</summary>
/// <param name="FlowM3PerS">Through the whole cross-section of the piece.</param>
public sealed record FlowProblem(FlowPiece Piece, double FlowM3PerS, double DensityKgPerM3, double ViscosityPaS)
{
    /// <summary>For the tests: leaves out inertia, as if the flow were extremely slow. The pressure is then exactly in step with the flow.</summary>
    internal bool IsCreeping { get; init; }
}

/// <summary>What it takes to drive the flow.</summary>
/// <param name="PressurePaPerM">How much pressure it loses for each metre along x. An average if the flow isn't steady.</param>
/// <param name="IsSteady">Whether the flow settled. If not, it went on changing, and only the average did.</param>
/// <param name="Swing">For a flow that isn't steady, how much the two halves of the time that was averaged differ, as a share.</param>
/// <param name="IsExactAtWalls">Whether the most exact way to treat walls was stable at this speed. If not, coarse voxels cost more.</param>
/// <param name="Reynolds">With the average speed in the open space and its hydraulic diameter, 4 × volume ÷ surface, in voxels.</param>
/// <param name="AcrossVoxels">That hydraulic diameter, in voxels.</param>
public sealed record FlowSolution(
    double PressurePaPerM, bool IsSteady, double Swing, bool IsExactAtWalls, double Reynolds, double AcrossVoxels, double OpenShare, SolverEstimate Size, int Steps, TimeSpan Time)
{
    /// <summary>Set only for the tests: the speed along x in each open voxel, as a share of what drives the flow.</summary>
    internal Func<int, int, int, double>? Speed { get; init; }

    /// <summary>
    /// The speed in each open voxel along x, y and z, as a share of the average speed along x in the open space, for the heat that the flow
    /// carries (<see cref="FlowHeat"/>). Made only when asked for, because it needs three numbers for each open voxel.
    /// </summary>
    public Func<float[]>? Velocities { get; internal init; }

    /// <summary>The same answer without <see cref="Velocities"/>, so that the memory that the run still holds can be freed.</summary>
    public FlowSolution WithoutRun() => this with { Speed = null, Velocities = null };

    /// <summary>How easily the fluid gets through at this speed, in mm²: flow ÷ area × viscosity ÷ pressure loss for each metre.</summary>
    public double PermeabilityMm2(FlowProblem it) =>
        it.FlowM3PerS / (it.Piece.CountY * it.Piece.CountZ * it.Piece.SizeMm * it.Piece.SizeMm * 1e-6) * it.ViscosityPaS / PressurePaPerM * 1e6;

    public override string ToString() =>
        Invariant($"{PressurePaPerM} Pa/m at Re {Reynolds:0.#}, {(IsSteady ? "steady" : $"unsteady, ±{Swing:0.0%}")}, {Steps} steps, {Time.TotalSeconds:0.0} s");
}
