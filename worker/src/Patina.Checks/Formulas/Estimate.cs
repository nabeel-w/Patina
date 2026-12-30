namespace Patina.Checks.Formulas;

/// <summary>
/// The answer from a formula: either a value, or the reason there isn't one. It is never a pass. Comparing it
/// with a limit is a separate step, and an inconclusive estimate can't meet a limit.
/// </summary>
public sealed record Estimate
{
    private Estimate(Formula formula, double? value, string? inconclusiveReason, double? outsideRange = null)
    {
        Formula = formula;
        Value = value;
        InconclusiveReason = inconclusiveReason;
        OutsideRange = outsideRange;
    }

    public Formula Formula { get; }

    /// <summary>The result in <see cref="Formula.Unit"/>, or null when inconclusive.</summary>
    public double? Value { get; }

    /// <summary>What was wrong and what to do about it, or null when there is a value.</summary>
    public string? InconclusiveReason { get; }

    /// <summary>
    /// What the formula gives although it doesn't apply, in <see cref="Formula.Unit"/>. Only for showing beside
    /// <see cref="InconclusiveReason"/>: it must never be held against a limit. Null if there is nothing to show.
    /// </summary>
    public double? OutsideRange { get; }

    public bool IsInconclusive => Value is null;

    internal static Estimate Of(Formula formula, double value) => double.IsFinite(value)
        ? new(formula, value, null)
        : Inconclusive(formula, "The inputs are too large or too small to calculate with. Check their units.");

    internal static Estimate Inconclusive(Formula formula, string reason) => new(formula, null, reason);

    /// <summary>Inconclusive, but with the number to show.</summary>
    internal static Estimate Outside(Formula formula, double value, string reason) =>
        new(formula, null, reason, double.IsFinite(value) ? value : null);
}
