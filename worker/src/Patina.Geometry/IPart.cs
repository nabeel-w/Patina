using System.Numerics;

namespace Patina.Geometry;

/// <summary>A finished part, read from saved voxels. Nothing here mentions PicoGK, so the kernel can be replaced.</summary>
public interface IPart : IDisposable
{
    float VoxelSizeMm { get; }

    /// <summary>The volume, and the box around the surface. Throws <see cref="PartException"/> if the part is empty.</summary>
    PartSize Measure();

    /// <summary>
    /// The connected pieces, largest first. A sealed void is not a piece, but something loose inside one is. Throws
    /// <see cref="PartException"/> if the part is empty, or its surface has holes or is inside out. The last of these also
    /// makes <see cref="Measure"/> read too low, so don't trust either result if this throws.
    ///</summary>
    IReadOnlyList<PartPiece> FindPieces();

    /// <summary>
    /// Walls thinner than the limit, largest first. Walls too thin for the voxels are missing from the part, so they aren't
    /// found. Throws <see cref="PartException"/> if the part is empty, damaged or has holes.
    /// </summary>
    IReadOnlyList<ThinPlace> FindThinWalls(double limitMm);

    /// <summary>Gaps, slots and holes narrower than the limit, largest first.</summary>
    IReadOnlyList<ThinPlace> FindNarrowGaps(double limitMm);

    /// <summary>Writes the surface as a binary STL in mm.</summary>
    void SaveStl(string path);
}

/// <summary>A part that can also be checked for printing without supports.</summary>
public interface IPrintablePart : IPart
{
    /// <summary>
    /// Undersides flatter than an angle to the build plate, largest first. What stands on the plate is left out.
    /// </summary>
    /// <param name="limitDegrees">0 is a level ceiling and 90 an upright wall.</param>
    /// <param name="up">Points away from the build plate. Any length.</param>
    /// <param name="bridgeMm">The longest bridge to leave out of <see cref="Overhang.UnbridgedMm"/>. 0 leaves out none.</param>
    IReadOnlyList<Overhang> FindOverhangs(double limitDegrees, Vector3 up, double bridgeMm = 0);

    /// <summary>
    /// Spaces that nothing connects to the outside, largest first. Powder inside can't get out. PicoGK also leaves bubbles
    /// smaller than a voxel where curved surfaces meet, and these are included.
    /// </summary>
    IReadOnlyList<PartPiece> FindSealedVoids();
}

public sealed record PartSize(double VolumeMm3, Vector3 MinMm, Vector3 MaxMm);

/// <summary>One connected piece. Its volume is everything inside its outer surface, including sealed voids.</summary>
public sealed record PartPiece(double VolumeMm3, Vector3 MinMm, Vector3 MaxMm);

/// <summary>The saved voxels can't be used. The message is written for the user.</summary>
public sealed class PartException(string message, Exception? inner = null) : Exception(message, inner);

/// <summary>A wall or gap under a limit.</summary>
/// <param name="TypicalMm">The middle width, where the faces are nearly parallel.</param>
/// <param name="NarrowMm">A tenth of the area is narrower than this, including the edges around it.</param>
/// <param name="WideMm">Nine tenths of the area is narrower than this, including the edges around it.</param>
/// <param name="PositionMm">A point in the middle of the wall or gap, where it is narrow.</param>
/// <param name="MinMm">Lowest corner of the box around its middle.</param>
/// <param name="MaxMm">Highest corner of the box around its middle.</param>
/// <param name="AreaMm2">Of the nearly parallel faces, on both sides.</param>
/// <param name="IsParallel">False for a blade, whose faces are 15° to 30° apart.</param>
public sealed record ThinPlace(
    double TypicalMm, double NarrowMm, double WideMm, Vector3 PositionMm, Vector3 MinMm, Vector3 MaxMm,
    double AreaMm2, bool IsParallel);

/// <summary>An underside flatter than an angle to the build plate.</summary>
/// <param name="AngleDegrees">To the build plate. A tenth of the area is flatter.</param>
/// <param name="WidthMm">Across its narrowest direction, twice the distance from the middle to the nearest edge.</param>
/// <param name="ReachMm">
/// The furthest any of it is from an edge that rests on something lower. Infinite if there is none, as at the tip of
/// something that hangs down, which would start in mid-air.
/// </param>
/// <param name="UnbridgedMm">
/// The larger of the width and the reach, but only of what isn't on a bridge. A point is on a bridge if something holds the
/// underside up on two opposite sides of it, no further apart than the longest bridge asked for. A ledge under two voxels wide beside a bridge isn't seen, so it is
/// never less than that, unless the whole underside is narrower.
/// </param>
/// <param name="PositionMm">A point near the middle.</param>
/// <param name="AreaMm2">Along the surface.</param>
public sealed record Overhang(
    double AngleDegrees, double WidthMm, double ReachMm, double UnbridgedMm, Vector3 PositionMm, double AreaMm2);
