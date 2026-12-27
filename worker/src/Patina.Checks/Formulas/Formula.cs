namespace Patina.Checks.Formulas;

/// <summary>What a report needs to say about a formula.</summary>
/// <param name="Name">Short name, as in docs/verification.md.</param>
/// <param name="Expression">The formula itself.</param>
/// <param name="Unit">Unit of the result.</param>
/// <param name="ValidRange">When it applies. Outside this, the result is inconclusive.</param>
/// <param name="Assumptions">What the code cannot check, so the reader has to.</param>
/// <param name="Source">Where the formula and its range come from.</param>
public sealed record Formula(
    string Name, string Expression, string Unit, string ValidRange, string Assumptions, string Source);
