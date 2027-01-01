namespace Patina.Checks;

/// <summary>What the user's metal powder bed printer needs for a job. Every number is the user's own, from printer.yaml.</summary>
/// <param name="LayerMm">Height of one layer.</param>
/// <param name="SecondsPerLayer">Between layers, for spreading new powder, when nothing is melted.</param>
/// <param name="ScanRateMm3PerS">What all lasers together melt: laser speed × distance between its lines × layer height.</param>
/// <param name="FixedSeconds">For a job, whatever is in it, such as filling the chamber with gas.</param>
public sealed record PrinterSpeed(double LayerMm, double SecondsPerLayer, double ScanRateMm3PerS, double FixedSeconds);

/// <summary>What a job costs, in the user's own currency.</summary>
/// <param name="PowderLost">Powder thrown away for each kg that is melted, as a share of it.</param>
public sealed record PrintPrices(double PerHour, double PowderPerKg, double PowderLost, double Fixed);

/// <summary>What goes on the plate: equal copies side by side.</summary>
/// <param name="SolidMm3">Of one copy.</param>
/// <param name="SupportMm3">Solid material in one copy's supports, so the space they fill × how dense they are.</param>
/// <param name="HeightMm">Of one copy, along the build direction.</param>
public sealed record PrintJob(double SolidMm3, double SupportMm3, double HeightMm, int Copies);

/// <summary>How long a job takes, in seconds.</summary>
public sealed record PrintTime(int Layers, double Fixed, double BetweenLayers, double Parts, double Supports)
{
    public double Total => Fixed + BetweenLayers + Parts + Supports;
}

public sealed record PrintCost(double Machine, double Powder, double Fixed)
{
    public double Total => Machine + Powder + Fixed;
}

/// <summary>
/// Time and cost of printing in a metal powder bed (row 63 in docs/decisions.md). An estimate that never passes or fails anything. The time is
/// volume ÷ scan rate + layers × time between layers, from Schwerz and others, 2022, doi 10.1016/j.jmapro.2022.04.013, equations 1 to 5, with
/// a fixed time for the job, as in Baumers and others, 2012, equation 2. It leaves out the laser's jumps and the slower lines around the edges,
/// so real jobs take longer. docs/verification.md says by how much in the ones that were measured.
/// </summary>
public static class PrintEstimate
{
    public static PrintTime Time(PrintJob job, PrinterSpeed speed)
    {
        Need(job.SolidMm3 > 0 && double.IsFinite(job.SolidMm3), nameof(job), "The part needs a volume.");
        Need(job.SupportMm3 >= 0 && double.IsFinite(job.SupportMm3), nameof(job), "The volume of the supports must be 0 mm³ or more.");
        Need(job.HeightMm > 0 && double.IsFinite(job.HeightMm), nameof(job), "The part needs a height.");
        Need(job.Copies >= 1, nameof(job), "There must be at least one copy.");
        Need(speed.LayerMm > 0 && double.IsFinite(speed.LayerMm), nameof(speed), "The layer height must be more than 0 mm.");
        Need(speed.ScanRateMm3PerS > 0 && double.IsFinite(speed.ScanRateMm3PerS), nameof(speed), "The scan rate must be more than 0 mm³/s.");
        Need(speed.SecondsPerLayer >= 0 && double.IsFinite(speed.SecondsPerLayer), nameof(speed), "The time between layers must be 0 s or more.");
        Need(speed.FixedSeconds >= 0 && double.IsFinite(speed.FixedSeconds), nameof(speed), "The fixed time must be 0 s or more.");

        // Rounded first, because 52 ÷ 0.02 is a little over 2600 in binary numbers.
        var layers = Math.Ceiling(Math.Round(job.HeightMm / speed.LayerMm, 3));
        Need(layers <= 1e7, nameof(speed), "The layer height is too small for the part.");
        return new PrintTime(
            (int)layers, speed.FixedSeconds, layers * speed.SecondsPerLayer,
            job.Copies * job.SolidMm3 / speed.ScanRateMm3PerS, job.Copies * job.SupportMm3 / speed.ScanRateMm3PerS);
    }

    /// <param name="meltedKg">Of all copies with their supports.</param>
    public static PrintCost Cost(double seconds, double meltedKg, PrintPrices prices)
    {
        Need(seconds >= 0 && double.IsFinite(seconds), nameof(seconds), "The time must be 0 s or more.");
        Need(meltedKg >= 0 && double.IsFinite(meltedKg), nameof(meltedKg), "The mass must be 0 kg or more.");
        Need(new[] { prices.PerHour, prices.PowderPerKg, prices.PowderLost, prices.Fixed }.All(it => it >= 0 && double.IsFinite(it)),
            nameof(prices), "A price or a share must be 0 or more.");
        return new PrintCost(seconds / 3600 * prices.PerHour, meltedKg * (1 + prices.PowderLost) * prices.PowderPerKg, prices.Fixed);
    }

    private static void Need(bool met, string name, string message)
    {
        if (!met)
            throw new ArgumentOutOfRangeException(name, message);
    }
}
