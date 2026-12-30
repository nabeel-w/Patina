using static System.FormattableString;

namespace Patina.Checks.Formulas;

/// <summary>Refuses numbers that no formula can use.</summary>
internal static class Inputs
{
    /// <summary>Something that may be zero, such as a force.</summary>
    public static (string Name, double Value, bool ZeroAllowed) Load(string name, double value) => (name, value, true);

    /// <summary>Something that has to be over zero, such as a length.</summary>
    public static (string Name, double Value, bool ZeroAllowed) Size(string name, double value) => (name, value, false);

    // A negative load is refused because a negative stress would slip under any upper limit.
    public static string? Problem(params ReadOnlySpan<(string Name, double Value, bool ZeroAllowed)> inputs)
    {
        foreach (var (name, value, zeroAllowed) in inputs)
        {
            if (!double.IsFinite(value) || value < 0 || (value == 0 && !zeroAllowed))
                return Invariant($"The {name} is {value}. Enter a number {(zeroAllowed ? "of 0 or more" : "above 0")}.");
        }
        return null;
    }
}
