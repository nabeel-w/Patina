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
    /// <param name="region">Only what lies behind this part of the surface. Marking one side of a wall is enough.</param>
    IReadOnlyList<ThinPlace> FindThinWalls(double limitMm, CancellationToken cancel = default, MarkedSurface? region = null);

    /// <summary>Gaps, slots and holes narrower than the limit, largest first.</summary>
    /// <param name="region">Only what lies in front of this part of the surface.</param>
    IReadOnlyList<ThinPlace> FindNarrowGaps(double limitMm, CancellationToken cancel = default, MarkedSurface? region = null);

    /// <summary>The part's surface in one region of a file that the model saved, to look for walls or gaps only there.</summary>
    MarkedSurface FindMarked(string vdbPath, string name);

    /// <summary>
    /// Round holes about this wide, whichever way they point. Blind ones are included, and <see cref="RoundHole.ClearMm"/>
    /// tells them apart. Slots and open notches aren't holes. Throws <see cref="PartException"/> if the part is empty,
    /// damaged or has gaps in its surface.
    /// </summary>
    IReadOnlyList<RoundHole> FindRoundHoles(double fromMm, double toMm);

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

/// <summary>A part that can be cut into cubes for a simulation.</summary>
public interface ISolidPart : IPart
{
    /// <summary>
    /// The part as cubes the size of a voxel, in the smallest box around it, with how much of each is solid. A flat face that
    /// lies on the voxel grid stays exactly where it is. Throws <see cref="PartException"/> if it takes more memory than allowed.
    /// </summary>
    /// <param name="voxelsAlong">
    /// How many voxels each side of a cube is long. Larger cubes start where the voxels of a part built at that size would.
    /// </param>
    SolidCubes FindSolid(long mostBytes = long.MaxValue, CancellationToken cancel = default, int voxelsAlong = 1);

    /// <summary>The whole surface of the part, as many small patches: the middle of each, and its area times the direction it faces.</summary>
    IReadOnlyList<(Vector3 MiddleMm, Vector3 AreaMm2)> FindSurface();

    /// <summary>The part's surface in each region of a file that the model saved, as many small patches.</summary>
    IReadOnlyList<RegionSurface> FindRegionSurfaces(string vdbPath);

    /// <summary>
    /// Marks stay a voxel away from the edges of a face, so their area is less than that of the face. This gives each patch of a
    /// region the area it stands for, with what lies beside it up to the edge. A mark that ends in the middle of a face gets nothing.
    /// </summary>
    /// <param name="surface">From <see cref="FindSurface"/>. It is large, so this doesn't make another one.</param>
    IReadOnlyList<Vector3> FindWholeAreas(RegionSurface region, IReadOnlyList<(Vector3 MiddleMm, Vector3 AreaMm2)> surface, CancellationToken cancel = default);

    /// <summary>Saves the part in a VDB file, together with the stress and the movement at corners of its voxels.</summary>
    void SaveWithFields(string path, IEnumerable<FieldValue> values);
}

public readonly record struct FieldValue(Vector3 AtMm, float StressMPa, Vector3 MovedMm);

/// <param name="OriginMm">The lowest corner of the first cube.</param>
/// <param name="Fill">For each cube along x, then y, then z: from 0 for empty to 255 for solid all through.</param>
public sealed record SolidCubes(int CountX, int CountY, int CountZ, Vector3 OriginMm, byte[] Fill);

/// <summary>Which of the part's surface a region covers. Only for the part that it came from.</summary>
public sealed class MarkedSurface
{
    internal enum Place : byte { Outside, NearEdge, Inside }

    internal MarkedSurface(string name, double areaMm2, double clearAreaMm2, Place[] places) =>
        (Name, AreaMm2, ClearAreaMm2, Places) = (name, areaMm2, clearAreaMm2, places);

    public string Name { get; }

    public double AreaMm2 { get; }

    /// <summary>As much of it as is more than about a voxel from its edge.</summary>
    public double ClearAreaMm2 { get; }

    /// <summary>For each triangle of the surface.</summary>
    internal Place[] Places { get; }
}

public sealed record RegionSurface(string Name, IReadOnlyList<(Vector3 MiddleMm, Vector3 AreaMm2)> Patches);

/// <summary>
/// A named place that the model marked: the part's surface inside a shape. It is measured here, and only the name and the shape
/// come from the model. The area is off by up to a voxel or so along each edge: low at the ends of a face, and high where something stands on it.
/// </summary>
public sealed record PartRegion(string Name, double AreaMm2, Vector3 MinMm, Vector3 MaxMm)
{
    /// <summary>
    /// The middle of its surface, weighted by area: where a force on the region acts. Null if it has no area. It need not be on the
    /// surface: for the wall of a hole it is on the hole's axis.
    /// </summary>
    public Vector3? MiddleMm { get; init; }

    /// <summary>
    /// Where the shape is, and the place on the part's surface nearest to it. Only for the first few regions without any surface, so
    /// that an error can say where to look.
    /// </summary>
    public (Vector3 ShapeMm, Vector3 SurfaceMm)? Missed { get; init; }

    /// <summary>The area up to the edges of its faces, as <see cref="ISolidPart.FindWholeAreas"/> finds it. Null if nobody asked.</summary>
    public double? WholeAreaMm2 { get; init; }
}

/// <param name="Shared">Each two fluids that share space, and a point where they do.</param>
public sealed record PartFluids(IReadOnlyList<PartFluid> Fluids, IReadOnlyList<(string First, string Second, Vector3 AtMm)> Shared);

/// <summary>The space where a fluid flows. It is measured here, and only the name and the shape come from the model.</summary>
/// <param name="VolumeMm3">Of what the part leaves empty of it. 0 if that is less than a voxel.</param>
/// <param name="InSolidMm">A point where the space and the solid overlap by more than rounding to voxels explains, or null.</param>
public sealed record PartFluid(
    string Name, double VolumeMm3, Vector3 MinMm, Vector3 MaxMm, Vector3? InSolidMm, IReadOnlyList<PartOpening> Openings);

/// <param name="ReachesMm">The box around where it reaches into its own fluid, to about a voxel. Null if it doesn't.</param>
/// <param name="Others">Other fluids that it reaches into.</param>
public sealed record PartOpening(string Name, (Vector3 MinMm, Vector3 MaxMm)? ReachesMm, IReadOnlyList<string> Others);

public sealed record PartSize(double VolumeMm3, Vector3 MinMm, Vector3 MaxMm);

/// <summary>One connected piece. Its volume is everything inside its outer surface, including sealed voids.</summary>
public sealed record PartPiece(double VolumeMm3, Vector3 MinMm, Vector3 MaxMm);

/// <summary>The saved voxels can't be used. The message is written for the user.</summary>
public class PartException(string message, Exception? inner = null) : Exception(message, inner);

/// <summary>The part has more voxels than fit in the memory that is allowed.</summary>
public sealed class TooManyVoxelsException(string message) : PartException(message);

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
    double AreaMm2, bool IsParallel)
{
    /// <summary>
    /// When only one region was searched, the whole place, which may go on outside it. Everything else here is then about the part
    /// in the region.
    /// </summary>
    public ThinPlace? Whole { get; init; }

    /// <summary>
    /// How much of <see cref="AreaMm2"/> is more than a voxel from the region's edge. The edge itself isn't known any better than that.
    /// </summary>
    public double ClearAreaMm2 { get; init; }
}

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
    double AngleDegrees, double WidthMm, double ReachMm, double UnbridgedMm, Vector3 PositionMm, double AreaMm2)
{
    /// <summary>How far it reaches along x, y and z. Only for the words of a result, and never decides one.</summary>
    public Vector3 SizeMm { get; init; }
}

/// <summary>What supports would fill, if everything straight below the undersides that need them were solid.</summary>
/// <param name="AreaMm2">Of those undersides, seen from straight below. Supports touch the part there.</param>
/// <param name="Places">How many separate undersides need supports.</param>
public sealed record SupportSpace(double VolumeMm3, double AreaMm2, int Places);

/// <summary>A straight hole with a round wall, or with a round wall and a peak, like a teardrop.</summary>
/// <param name="NarrowestMm">The smallest diameter along it, leaving out the rims.</param>
/// <param name="WidestMm">The largest diameter along it, leaving out a tenth.</param>
/// <param name="CentreMm">Halfway along its axis.</param>
/// <param name="Axis">Its direction, of length 1. The opposite direction would be just as right.</param>
/// <param name="LengthMm">Of the round part, without a countersink.</param>
/// <param name="StraightShare">
/// The share of its length where it is hardly wider than at its narrowest, and not bent. 1 for a drilled hole. The openings
/// in a lattice widen towards both ends. 0 if a straight pin of nearly the same width doesn't fit through.
/// </param>
/// <param name="RoundDegrees">How far round the wall is part of the circle, where that is least. 360 is all the way.</param>
/// <param name="OffRound">How far the wall is from a circle, as a share of the diameter. Where it is further out, a tenth is left out.</param>
/// <param name="ClearMm">
/// How far a pin of nearly the same width could go on past each end, whichever is less. It is measured only up to the
/// hole's own width. About 0 for a blind hole.
/// </param>
/// <param name="IsOpenAtSide">Whether its wall is nowhere whole. It has no length then.</param>
/// <param name="IsSealed">Whether it may lie inside a sealed space, where it leads nowhere.</param>
public sealed record RoundHole(
    double NarrowestMm, double WidestMm, Vector3 CentreMm, Vector3 Axis, double LengthMm,
    double StraightShare, double RoundDegrees, double OffRound, double ClearMm, bool IsOpenAtSide = false,
    bool IsSealed = false);
