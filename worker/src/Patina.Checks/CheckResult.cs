namespace Patina.Checks;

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
}
