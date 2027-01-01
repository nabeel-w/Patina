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
    /// <param name="sizes">Whether to measure the channels too, which takes longer.</param>
    FluidPaths FindFluidPaths(string vdbPath, IReadOnlyList<FluidPath> needed, CancellationToken cancel = default, bool sizes = false);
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

/// <summary>The outline of a channel.</summary>
public enum ChannelOutline
{
    Round,
    Rectangular,

    /// <summary>Many small ways that split and join, as in a lattice.</summary>
    Lattice,

    /// <summary>Anything else.</summary>
    Other,
}

/// <summary>What keeps the sizes of a fluid's channels from describing all of its way.</summary>
public enum ChannelDoubt
{
    None,

    /// <summary>No straight channel of one size was found that most of the fluid's surface belongs to. The sizes are averages over all of its space.</summary>
    NotStraight,

    /// <summary>Channels of different sizes lie side by side, so the flow doesn't share evenly.</summary>
    Unequal,

    /// <summary>It goes through equal channels one after another.</summary>
    OneAfterAnother,

    /// <summary>Less than 8 voxels across, where the outline can't be measured well.</summary>
    TooNarrow,
}

/// <summary>The equal straight channels that a fluid goes through side by side, measured on the finished part. Sizes are of one channel.</summary>
/// <param name="ShortSide">Short side ÷ long side of a rectangular one.</param>
/// <param name="Along">The way the fluid goes in them.</param>
/// <param name="Elsewhere">The share of the surface that the fluid touches that isn't in these channels, but in ports and headers, from 0 to 1.</param>
/// <param name="NarrowMm">How much of the way outside these channels has less than about 1.4 times their room, taken together.</param>
/// <param name="NarrowestMm2">The least room found anywhere outside them. There can be less. Null if there is nothing to measure there.</param>
/// <param name="Repeat">Only for a lattice: one repeat of it along the flow, or null if none was found.</param>
/// <param name="NoRepeat">Why not, if so.</param>
public sealed record ChannelSizes(
    string Fluid, ChannelOutline Outline, int Count, double FlowAreaMm2, double WettedAreaMm2, double HydraulicDiameterMm, double LengthMm, double? ShortSide,
    Vector3 Along, double Elsewhere, ChannelDoubt Doubt, double NarrowMm = 0, double? NarrowestMm2 = null, LatticeRepeat? Repeat = null, NoRepeat NoRepeat = NoRepeat.NotFound);

/// <summary>Why a lattice has no <see cref="LatticeRepeat"/>.</summary>
public enum NoRepeat
{
    /// <summary>No part of it looks the same twice in a row, along x, y or z.</summary>
    NotFound,

    /// <summary>It repeats, but the fluid doesn't go straight through it from the inlet to the outlet, as where it turns round and comes back.</summary>
    NotOneWay,

    /// <summary>The search took too long.</summary>
    OutOfTime,
}

/// <summary>The solid that heat goes through from one fluid to another.</summary>
/// <param name="AreaMm2">Of the surface of one that faces the other straight through solid, the average of both. 0 if none does, as with channels that lie beside each other.</param>
/// <param name="ThicknessMm">Straight through. Where it differs, the one thickness that lets as much heat through.</param>
/// <param name="Cuts">Across the straight channels of both, where they lie beside each other. Null if they don't, or it took too long.</param>
public sealed record FluidContact(string First, string Second, double AreaMm2, double ThicknessMm, ChannelCuts? Cuts = null);

/// <summary>What a sample of a cut lies in.</summary>
public enum CutPlace : byte
{
    Solid,
    First,
    Second,

    /// <summary>The air around the part, or sealed space.</summary>
    Neither,
}

/// <summary>Cuts through the finished part, square to the channels of both fluids.</summary>
/// <param name="LengthMm">For how long the channels of both lie beside each other.</param>
public sealed record ChannelCuts(double LengthMm, IReadOnlyList<ChannelCut> Cuts);

/// <param name="Width">Samples along the first side.</param>
/// <param name="Height">Samples along the other side.</param>
/// <param name="SpacingMm">Between two samples.</param>
/// <param name="DistanceMm">From each sample to the surface of the part, negative in solid. The first row comes first.</param>
public sealed record ChannelCut(int Width, int Height, double SpacingMm, float[] DistanceMm, CutPlace[] Places);

/// <param name="Mouths">Of the fluids that stay inside, the largest of each opening first.</param>
/// <param name="Thinnest">Null if there is only one fluid, one gets out, or no straight line through solid joins two.</param>
/// <param name="ThinnestAtMouth">The same for walls 1 to 3 voxels behind the outside at a mouth, and beside space there that no fluid is marked in. Null if there is none.</param>
/// <param name="ThinnestAtEdge">The same right at the outside, where voxels round the edge, so it is too thin by up to 3 voxels.</param>
/// <param name="ThinnestHollow">The two fluids with the least solid between them and sealed space, how much that is in all, and the thinner of the two. Null without such space beside two fluids.</param>
/// <param name="GetsThinner">Whether the walls behind the mouths get thinner towards the outside, as between countersunk ones.</param>
/// <param name="Channels">Of each fluid without findings other than dead ends, if they were asked for.</param>
/// <param name="Contact">Between the two fluids, if there are two, both have sizes, and it was asked for.</param>
public sealed record FluidPaths(
    IReadOnlyList<FluidFinding> Findings, IReadOnlyList<FluidMouth> Mouths, FluidWall? Thinnest, FluidWall? ThinnestAtMouth = null,
    FluidWall? ThinnestAtEdge = null, FluidWall? ThinnestHollow = null, bool GetsThinner = false,
    IReadOnlyList<ChannelSizes>? Channels = null, FluidContact? Contact = null);
