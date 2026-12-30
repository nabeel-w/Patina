using System.Numerics;

namespace Patina.Geometry;

/// <summary>A part whose fluids can be followed from one opening to the other.</summary>
public interface IFluidPart
{
    /// <summary>
    /// Follows each fluid through the empty points of the finished part. Only the part's own voxels say what is open. The marks in
    /// the file that the model saved say which fluid a channel is for, and where to look for its mouths. Throws <see cref="PartException"/>
    /// if the part or the marks can't be used, or are too large.
    /// </summary>
    /// <param name="needed">The fluids to follow. The others that the model marked still count as fluids that these could reach.</param>
    FluidPaths FindFluidPaths(string vdbPath, IReadOnlyList<FluidPath> needed, CancellationToken cancel = default);
}

/// <summary>A fluid to follow, by the names that the model gives it and its openings.</summary>
public sealed record FluidPath(string Fluid, string Inlet, string Outlet);

/// <summary>What can be wrong with where a fluid goes.</summary>
public enum FluidTrouble
{
    /// <summary>It reaches another fluid.</summary>
    ReachesFluid,

    /// <summary>It gets out of the part somewhere else than through its openings, or an opening doesn't cover its whole mouth.</summary>
    ReachesOutside,

    /// <summary>It gets into a space in the part that no fluid is marked in.</summary>
    ReachesUnmarked,

    /// <summary>Part of it is cut off from the inlet, the outlet or both.</summary>
    Blocked,

    /// <summary>The inlet leads into it, but nothing leads on.</summary>
    DeadEnd,

    /// <summary>An opening that nothing can flow through, because it doesn't lead out of the part.</summary>
    Closed,

    /// <summary>An opening covers two separate holes into the same channel, so one of them can be a leak.</summary>
    SecondHole,

    /// <summary>The space in front of a mouth leads round a bridge of solid, or into another hole, so a hole may join the mouth there.</summary>
    HoleBeside,

    /// <summary>The inlet and the outlet are marked at one and the same mouth.</summary>
    SameMouth,

    /// <summary>It meets another fluid only in front of the part, in a recess that both open into.</summary>
    MeetInFront,

    /// <summary>Nothing that was marked for it is empty and inside the part, so there is nothing to follow.</summary>
    NoChannel,
}

/// <param name="Other">The other fluid, or the opening.</param>
/// <param name="IsCertain">
/// Whether the points that lead there share faces. If they only share an edge or a corner, or the surface goes right through one, the
/// exported part may be open there, or not.
/// </param>
/// <param name="AtMm">For a leak, the narrowest place on the way.</param>
/// <param name="WidthMm">Of a leak at its narrowest, roughly, of the entrance of a dead end, or of a piece that is cut off. Null if it isn't known, or a leak is over 6 voxels wide.</param>
/// <param name="LengthMm">Of a dead end or a piece that is cut off.</param>
/// <param name="AreaMm2">Of a second hole.</param>
/// <param name="VolumeMm3">Of what is blocked or leads nowhere.</param>
/// <param name="ThroughMm">For those two, the narrowest place on the fluid's widest way through, as if it were round. 0 if there is no way.</param>
public sealed record FluidFinding(
    FluidTrouble Trouble, string Fluid, string? Other, bool IsCertain, Vector3 AtMm, double? WidthMm = null, double? LengthMm = null, double? AreaMm2 = null, double? VolumeMm3 = null, double? ThroughMm = null);

/// <summary>A hole in the outside of the part that an opening covers.</summary>
/// <param name="AreaMm2">Across it.</param>
public sealed record FluidMouth(string Opening, double AreaMm2, Vector3 AtMm);

/// <summary>The thinnest wall between two fluids, straight through the solid.</summary>
/// <param name="AtMm">Its middle.</param>
public sealed record FluidWall(string First, string Second, double ThicknessMm, Vector3 AtMm);

/// <param name="Mouths">Of the fluids that stay inside, the largest of each opening first.</param>
/// <param name="Thinnest">Null if there is only one fluid, one gets out, or no straight line through solid joins two.</param>
/// <param name="ThinnestAtMouth">The same for walls 1 to 3 voxels behind the outside at a mouth, and beside space there that no fluid is marked in. Null if there is none.</param>
/// <param name="ThinnestAtEdge">The same right at the outside, where voxels round the edge, so it is too thin by up to 3 voxels.</param>
/// <param name="ThinnestHollow">The two fluids with the least solid between them and sealed space, how much that is in all, and the thinner of the two. Null without such space beside two fluids.</param>
/// <param name="GetsThinner">Whether the walls behind the mouths get thinner towards the outside, as between countersunk ones.</param>
public sealed record FluidPaths(
    IReadOnlyList<FluidFinding> Findings, IReadOnlyList<FluidMouth> Mouths, FluidWall? Thinnest, FluidWall? ThinnestAtMouth = null,
    FluidWall? ThinnestAtEdge = null, FluidWall? ThinnestHollow = null, bool GetsThinner = false);
