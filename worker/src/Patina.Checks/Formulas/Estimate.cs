namespace Patina.Checks.Formulas;

/// <summary>
/// The answer from a formula: either a value, or the reason there isn't one. It is never a pass. Comparing it
/// with a limit is a separate step, and an inconclusive estimate can't meet a limit.
/// </summary>
public sealed record Estimate
{
    private Estimate(Formula formula, double? value, string? inconclusiveReason)
    {
        Formula = formula;
        Value = value;
        InconclusiveReason = inconclusiveReason;
    }

    public Formula Formula { get; }

    /// <summary>The result in <see cref="Formula.Unit"/>, or null when inconclusive.</summary>
    public double? Value { get; }

    /// <summary>What was wrong and what to do about it, or null when there is a value.</summary>
    public string? InconclusiveReason { get; }

    public bool IsInconclusive => Value is null;

    internal static Estimate Of(Formula formula, double value) => double.IsFinite(value)
        ? new(formula, value, null)
        : Inconclusive(formula, "The inputs are too large or too small to calculate with. Check their units.");

    internal static Estimate Inconclusive(Formula formula, string reason) => new(formula, null, reason);
}
