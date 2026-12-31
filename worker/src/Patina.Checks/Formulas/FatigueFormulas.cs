namespace Patina.Checks.Formulas;

/// <summary>A load that comes and goes.</summary>
public static class FatigueFormulas
{
    /// <summary>
    /// How many times larger both stresses could be before they reach what the material takes again and again: n in
    /// alternating / fatigue + steady / most = 1 / n. With the tensile strength as the most, this is Goodman's line, and with the yield
    /// strength Soderberg's, which asks for more. See Norton, "Machine Design", section 6.11 and Shigley's "Mechanical Engineering Design",
    /// chapter 6. Tested with Norton's example 6-5.
    /// </summary>
    /// <param name="alternating">Half of how far the stress goes up and down.</param>
    /// <param name="steady">The middle that it goes up and down around.</param>
    /// <param name="fatigue">The alternating strength around a middle of 0.</param>
    /// <param name="most">What the material takes once.</param>
    public static double Factor(double alternating, double steady, double fatigue, double most) => 1 / ((alternating / fatigue) + (steady / most));
}
