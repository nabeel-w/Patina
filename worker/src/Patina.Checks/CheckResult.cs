using System.Numerics;

namespace Patina.Checks;

/// <summary>A place on the part that a result is about, so that an interface can show it.</summary>
/// <param name="PositionMm">Its middle.</param>
/// <param name="RadiusMm">How far it reaches from there, roughly. At least a voxel.</param>
public sealed record CheckPlace(Vector3 PositionMm, double RadiusMm);

public enum Outcome
{
    Pass,
    Fail,

    /// <summary>The answer can't be trusted, or there isn't one. It never counts as a pass.</summary>
    Inconclusive,
}

/// <summary>What a check found. Only the code in this project makes one, so nothing else can decide that a part passed.</summary>
public sealed record CheckResult
{
    internal CheckResult(string check, Outcome outcome, IReadOnlyList<double> values, string unit, string explanation, string method) =>
        (Check, Outcome, Values, Unit, Explanation, Method) = (check, outcome, values, unit, explanation, method);

    /// <summary>The name used in requirements.yaml.</summary>
    public string Check { get; }

    public Outcome Outcome { get; }

    /// <summary>What was measured, in <see cref="Unit"/>: one number, or one for each of x, y and z. Empty if there is no answer.</summary>
    public IReadOnlyList<double> Values { get; }

    /// <summary>Empty for a count.</summary>
    public string Unit { get; }

    /// <summary>What was found, and what to do about it unless it passed.</summary>
    public string Explanation { get; }

    /// <summary>How the values were obtained, for the report.</summary>
    public string Method { get; }

    /// <summary>
    /// The voxel size to try next, in mm, if the answer is inconclusive only because the voxels are too large. Null if smaller
    /// voxels wouldn't help.
    /// </summary>
    public double? FinerVoxelSizeMm { get; internal init; }

    /// <summary>Why a result is inconclusive although its number can be trusted. Null for every other result. It never changes the outcome.</summary>
    public OpenBecause? Because { get; internal init; }

    /// <summary>
    /// Whether the only doubt about a simulated number is that it depends too much on the voxels, so that smaller ones could settle it.
    /// The optimiser reads it to choose which designs to build again. It never changes the outcome.
    /// </summary>
    public bool DependsOnVoxels { get; internal init; }

    /// <summary>
    /// Whether there is no number only because time or memory ran out. The benchmark then tries a size in between to confirm a pass (#298).
    /// It never changes the outcome.
    /// </summary>
    public bool RanOut { get; internal init; }

    /// <summary>
    /// What to make wider, because an estimate of the pressure that a fluid loses there takes it over its limit (#294). It is for advice
    /// only, and never changes the outcome.
    /// </summary>
    public IReadOnlyList<string> Widen { get; internal init; } = [];

    /// <summary>The most places a result names.</summary>
    public const int MostPlaces = 5;

    /// <summary>
    /// Where on the part the problem, or the doubt, is: the worst first, at most <see cref="MostPlaces"/>. Empty for a pass,
    /// and for a check without one place, such as mass. Only for showing: nothing decides a result by it.
    /// </summary>
    public IReadOnlyList<CheckPlace> Places { get; internal init; } = [];

    /// <summary>The first few places that are numbers, each at least a voxel across.</summary>
    internal static IReadOnlyList<CheckPlace> Listed(IEnumerable<CheckPlace> places, double voxelSizeMm) =>
    [
        .. places
            .Where(it => float.IsFinite(it.PositionMm.X + it.PositionMm.Y + it.PositionMm.Z) && double.IsFinite(it.RadiusMm))
            .Take(MostPlaces)
            .Select(it => it with { RadiusMm = Math.Max(it.RadiusMm, voxelSizeMm) }),
    ];
}
