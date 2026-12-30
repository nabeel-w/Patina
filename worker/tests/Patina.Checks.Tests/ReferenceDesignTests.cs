namespace Patina.Checks.Tests;

/// <summary>
/// Two published heat exchangers against the formulas (#76). The maintainer approved these limits on 2026-12-30, before the second
/// one was calculated. The first one was tried while its data was checked, so its limits prove less. Never raise them: a miss is published.
/// </summary>
public sealed class ReferenceDesignTests
{
    /// <summary>Dang and others, 2012.</summary>
    private const double MostOffEffectiveness = 0.10, MostOffTotalPressureDrop = 0.20;

    /// <summary>García-Hernando and others, 2009. The heat has the largest mismatch that its authors report.</summary>
    private const double MostOffPressureDrop = 0.20, MostOffHeat = 0.15;
}
