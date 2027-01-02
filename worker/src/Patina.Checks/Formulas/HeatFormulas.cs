using static System.FormattableString;
using static Patina.Checks.Formulas.Inputs;

namespace Patina.Checks.Formulas;

/// <summary>
/// Heat transfer and pressure drop in channels, from docs/verification.md (#73). Lengths are in mm and areas in mm², as
/// everywhere in Patina. The rest is in kg, s, Pa, W and K, and each name says so. Anything outside a formula's range is
/// inconclusive, and may still give its number to show. They are for pipes and rectangular channels: in a lattice they are
/// only a rough guide.
/// </summary>
public static class HeatFormulas
{
    /// <summary>Below this Reynolds number the flow in a channel is laminar.</summary>
    public const double MostLaminar = 2300;

    /// <summary>Above this one it is turbulent. In between it can be either.</summary>
    public const double LeastTurbulent = 10_000;

    /// <summary>Heat that runs along the wall is usually left out below this. See <see cref="AxialConductionFormula"/>.</summary>
    public const double SmallAxialConduction = 0.01;

    private const double MostTurbulent = 5e6;
    private const double LeastPrandtl = 0.6;
    private const double MostPrandtl = 2000;
    private const double LeastDiameters = 10;

    // The shortest channel, in Re Pr D, in which the authors of the formula for a settling flow compared its heat. For the pressure drop
    // they went down to 0.001 Re D, which a laminar flow never gets to within LeastDiameters.
    private const double ShortestForHeat = 0.005;
    private const double LeastPrandtlLaminar = 0.1;

    // With an even heat flux the temperatures need 0.043 Re Pr D to settle. A channel ten times as long hides what happens before that.
    private const double ThermalLengthHeatFlux = 0.043;
    private const double LeastSettlingLengths = 10;

    private const double MostFinBiot = 0.1;

    // Lets through dimensions that were rounded before they were entered.
    private const double Rounding = 0.001;

    private const string Textbook = "Lienhard and Lienhard, A Heat Transfer Textbook, 6th ed., 2024 (ahtt.mit.edu)";

    private const string Regimes = "Reynolds number below 2,300, or above 10,000 and up to 5,000,000. In between, the number is the turbulent one and the result is inconclusive";

    private const string SettlingSource =
        "Laminar flow that is still settling: Muzychka and Yovanovich, Laminar Flow Friction and Heat Transfer in Non-Circular Ducts and " +
        "Channels, Part I, 2002, equation 43, with the exact f Re of a long channel. Within about 10% of numerical solutions";

    private const string SettlingAssumption =
        "The flow enters with the same speed everywhere, and what it takes to speed up the middle is counted";

    private const string SmoothWalls =
        "The walls are smooth. Printed walls are rough, which raises both the pressure drop and the heat transfer once the flow is turbulent.";

    private const string TableSource =
        "f Re by aspect ratio: exact values of Shah and London in Muzychka and Yovanovich, Laminar Flow Friction and Heat Transfer in " +
        "Non-Circular Ducts and Channels, Part I, 2002, table 1, times 4 for the Darcy factor";

    private const string PipelineBook =
        "Ismail, Ariffin and others, Fluid Mechanics Vol. 2, Politeknik Tuanku Syed Sirajuddin, 2022 (ISBN 978-629-7514-02-4)";

    private const string LossAssumption =
        "The edges are sharp, and the flow is turbulent. Rounded edges lose less, and a slow, laminar flow can lose more. The speed is the one in the narrow part";

    // Narrow section ÷ wide section, and the share of ½ρv² in the narrow part that is lost on the way into it.
    private static readonly (double Ratio, double Value)[] LossIntoNarrow =
        [(0, 0.50), (0.1, 0.46), (0.2, 0.41), (0.3, 0.36), (0.4, 0.30), (0.6, 0.18), (0.8, 0.06), (1, 0)];

    // By the short side over the long side, from parallel plates to a square. Fanning friction factor × Reynolds number.
    private static readonly (double Aspect, double Value)[] FanningTimesReynolds =
    [
        (0, 24), (0.01, 23.68), (0.05, 22.48), (0.1, 21.17), (0.2, 19.07), (0.3, 17.51), (0.4, 16.37), (0.5, 15.55),
        (0.6, 14.98), (0.7, 14.61), (0.8, 14.38), (0.9, 14.26), (1, 14.23),
    ];

    // Table 7.4 of the textbook, for walls at one temperature and for an even heat flux along the channel.
    private static readonly (double Aspect, double Value)[] NusseltAtWallTemperature =
        [(0, 7.541), (0.125, 5.597), (0.25, 4.439), (0.5, 3.391), (1, 2.976)];

    private static readonly (double Aspect, double Value)[] NusseltAtHeatFlux =
        [(0, 8.235), (0.125, 6.490), (0.25, 5.331), (0.5, 4.123), (1, 3.608)];

    public static readonly Formula HydraulicDiameterFormula = new(
        "Hydraulic diameter",
        "D = 4 A / P",
        "mm",
        "Any section that its edge can enclose",
        "The channel is full, and all of its edge is wetted. For a round pipe this is its diameter.",
        $"{Textbook}, equation 7.60");

    public static readonly Formula ReynoldsNumberFormula = new(
        "Reynolds number",
        "Re = ρ v D / μ",
        "",
        "Any positive size",
        "The speed is the average over the section of one channel. D is its hydraulic diameter.",
        $"{Textbook}, section 7.2");

    public static readonly Formula PrandtlNumberFormula = new(
        "Prandtl number",
        "Pr = c μ / k",
        "",
        "Any positive size",
        "The properties are those of the fluid at its average temperature.",
        $"{Textbook}, section 6.4");

    public static readonly Formula FrictionFactorRoundFormula = new(
        "Friction factor, round pipe",
        "f = 64 / Re, or 1 / (1.82 log₁₀ Re − 1.64)² when turbulent",
        "",
        Regimes,
        $"The Darcy factor, which is four times the Fanning one. The flow no longer changes along the pipe. {SmoothWalls}",
        $"{Textbook}, figure 7.6 and equation 7.42 (Filonenko)");

    public static readonly Formula FrictionFactorRectangularFormula = new(
        "Friction factor, rectangular channel",
        "f = C / Re, with C from 56.9 for a square to 96 for parallel plates, or 1 / (1.82 log₁₀ Re − 1.64)² when turbulent",
        "",
        $"{Regimes}. The aspect ratio is the short side over the long side, from 0 to 1",
        "The Darcy factor, which is four times the Fanning one. The flow no longer changes along the channel. " +
        $"Turbulent flow uses the round pipe's formula with the hydraulic diameter, which is usually within 20%. {SmoothWalls}",
        $"{TableSource}. Turbulent: {Textbook}, equation 7.42 and section 7.5");

    public static readonly Formula PressureDropRoundFormula = new(
        "Pressure drop, round pipe",
        "Δp = f (L / D) ρ v² / 2, with f Re = √(C² + 13.76² Re D / L) for laminar flow, and C from the friction factor of a long pipe",
        "Pa",
        $"{Regimes}. Also a length of more than 10 diameters",
        $"One straight pipe. Bends, exits, headers and the edge of the inlet come on top. {SettlingAssumption}. The viscosity is the same across the pipe. {SmoothWalls}",
        $"{Textbook}, equation 7.33. {SettlingSource}");

    public static readonly Formula PressureDropRectangularFormula = new(
        "Pressure drop, rectangular channel",
        "Δp = f (L / D) ρ v² / 2, with f Re = √(C² + 13.76² Re D / L) for laminar flow, and C from the friction factor of a long channel",
        "Pa",
        $"{Regimes}. Also a length of more than 10 diameters",
        $"One straight channel. Bends, exits, headers and the edge of the inlet come on top. {SettlingAssumption}. The viscosity is the same across the channel. {SmoothWalls}",
        $"{Textbook}, equation 7.33. {TableSource}. {SettlingSource}");

    public static readonly Formula PressureLossAtContractionFormula = new(
        "Pressure loss where a channel gets narrower at once",
        "Δp = K ρ v² / 2, with K from 0.5 for a pipe that starts in a wide space to 0 for no change",
        "Pa",
        "Narrow section ÷ wide section from 0 to 1. 0 is a sharp inlet from a wide space",
        $"{LossAssumption}. The pressure also falls because the fluid gets faster, which isn't lost and isn't in it.",
        $"K: San José State University, ME 115, experiment F5, Losses in Piping Systems, table 1. The sharp inlet: also {PipelineBook}, equation 2-4");

    public static readonly Formula PressureLossAtExpansionFormula = new(
        "Pressure loss where a channel gets wider at once",
        "Δp = ρ (v₁ − v₂)² / 2 = (1 − A₁ / A₂)² ρ v₁² / 2",
        "Pa",
        "Narrow section ÷ wide section from 0 to 1. 0 is an outlet into a wide space, which loses all of ρ v² / 2",
        $"{LossAssumption}. The pressure also rises because the fluid gets slower, which isn't in it.",
        $"Borda and Carnot, in {PipelineBook}, equations 2-2 and 2-5");

    public static readonly Formula NusseltRoundFormula = new(
        "Nusselt number, round pipe, average along it",
        "Nu = 3.657 / tanh(2.264 Gz^(−1/3) + 1.7 Gz^(−2/3)) + 0.0499 Gz tanh(1 / Gz), with Gz = Re Pr D / L, or Gnielinski's formula when turbulent",
        "",
        $"{Regimes}, and a length of more than 10 diameters. When turbulent, also a Prandtl number from 0.6 to 2,000",
        "The wall has one temperature. The speed no longer changes along the pipe where the heat transfer starts, so a pipe that starts there " +
        $"transfers a little more. A long pipe gives 3.657. {SmoothWalls}",
        $"{Textbook}, equations 7.29 and 7.41");

    public static readonly Formula NusseltRoundLocalFormula = new(
        "Nusselt number, round pipe, at one distance",
        "Nu = 3.657 + 0.2362 Gz^0.488 e^(−57.2 / Gz), or 1.077 Gz^(1/3) − 0.7 above Gz = 1,000, with Gz = Re Pr D / x, or Gnielinski's formula when turbulent",
        "",
        $"{Regimes}. When turbulent, also a Prandtl number from 0.6 to 2,000 and a distance of more than 10 diameters",
        $"The wall has one temperature. The speed no longer changes along the pipe where the heat transfer starts. {SmoothWalls}",
        $"{Textbook}, equations 7.28 and 7.41");

    public static readonly Formula NusseltRoundHeatFluxFormula = new(
        "Nusselt number, round pipe with an even heat flux, at one distance",
        "Nu = 4.364 + 0.263 Gz^0.506 e^(−41 / Gz), or 1.302 Gz^(1/3) − 0.5 above Gz = 667 and − 1 above 20,000, with Gz = Re Pr D / x, or Gnielinski's formula when turbulent",
        "",
        $"{Regimes}. When turbulent, also a Prandtl number from 0.6 to 2,000 and a distance of more than 10 diameters",
        $"The same heat goes through every part of the wall. The speed no longer changes along the pipe where the heat transfer starts. {SmoothWalls}",
        $"{Textbook}, equations 7.30 and 7.41");

    public static readonly Formula NusseltRectangularFormula = new(
        "Nusselt number, rectangular channel, average along it",
        "Nu = ((N⁵ + (0.6135 (F Gz)^(1/3))⁵)^(m/5) + (2 p √Gz)^m)^(1/m), with Gz = Re Pr D / L, N from 2.976 for a square to 7.541 for parallel plates, " +
        "F from 14.23 to 24, p = 0.564 / (1 + (1.664 Pr^(1/6))^4.5)^(2/9) and m = 2.27 + 1.65 Pr^(1/3), or Gnielinski's formula when turbulent",
        "",
        $"{Regimes}. For laminar flow, also a Prandtl number of at least 0.1 and a length of at least 0.005 Re Pr × hydraulic diameter. When turbulent, " +
        "also a Prandtl number from 0.6 to 2,000. Always a length of more than 10 hydraulic diameters",
        "The walls have one temperature, all round. The speed and the temperature both start even across the channel, and settle along it. A long channel " +
        $"gives N. Turbulent flow uses the round pipe's formula with the hydraulic diameter, which is usually within 20%. {SmoothWalls}",
        "Muzychka and Yovanovich, Laminar Flow Friction and Heat Transfer in Non-Circular Ducts and Channels, Part II, 2002, equations 51 and 52 and table 2, " +
        $"within about 15% of numerical solutions. N: {Textbook}, table 7.4, instead of their fit to it. F: Part I, table 1. Turbulent: {Textbook}, equation 7.41 and section 7.5");

    public static readonly Formula NusseltRectangularHeatFluxFormula = new(
        "Nusselt number, rectangular channel with an even heat flux",
        "Nu from 3.608 for a square to 8.235 for parallel plates, or Gnielinski's formula when turbulent",
        "",
        $"{Regimes}. For laminar flow, also a length of at least 0.43 Re Pr × hydraulic diameter. When turbulent, also a Prandtl number from 0.6 to 2,000 " +
        "and a length of more than 10 hydraulic diameters",
        "The heat flux is the same along the channel, and the temperature the same all round it. A shorter laminar channel transfers more heat " +
        $"than this. Turbulent flow uses the round pipe's formula with the hydraulic diameter, which is usually within 20%. {SmoothWalls}",
        $"{Textbook}, table 7.4, equations 7.24 (for a round pipe, times ten) and 7.41, and section 7.5");

    public static readonly Formula NusseltTurbulentFormula = new(
        "Nusselt number, turbulent flow",
        "Nu = (f / 8)(Re − 1000) Pr / (1 + 12.7 √(f / 8) (Pr^(2/3) − 1)), with f = 1 / (1.82 log₁₀ Re − 1.64)²",
        "",
        "Reynolds number above 10,000 and up to 5,000,000, Prandtl number from 0.6 to 2,000, and a length of more than 10 diameters. " +
        "From 2,300 to 10,000 it gives a number, but the result is inconclusive",
        $"The fluid's properties are the same across the channel. More than 90% of the measurements for liquids lie within 20%. {SmoothWalls}",
        $"{Textbook}, equations 7.41 (Gnielinski) and 7.42");

    public static readonly Formula HeatTransferCoefficientFormula = new(
        "Heat transfer coefficient",
        "h = Nu k / D",
        "W/(m² K)",
        "Any positive size",
        "The Nusselt number is for the same diameter. k is the fluid's thermal conductivity, not the wall's.",
        $"{Textbook}, equation 7.27");

    public static readonly Formula FinEfficiencyFormula = new(
        "Fin efficiency",
        "η = tanh(m L) / (m L), with m = √(2 h / (k t))",
        "",
        "h t / (2 k) no more than 0.1",
        "A thin straight fin of even thickness, much wider than it is thick, with the same h all over it. No heat leaves through the tip.",
        $"{Textbook}, equations 4.27 and 4.53. The textbook only asks for h t / (2 k) much smaller than 1. At 0.1, m is 1.7% too high");

    public static readonly Formula FinEfficiencyAnySectionFormula = new(
        "Fin efficiency, any section",
        "η = tanh(m L) / (m L), with m = √(h P / (k A))",
        "",
        "h A / (k P) no more than 0.1",
        "A straight fin or pin whose section stays the same, with the same h all over it. No heat leaves through the tip.",
        $"{Textbook}, equations 4.27 and 4.53. The textbook only asks for h A / (k P) much smaller than 1");

    public static readonly Formula EffectivenessCounterflowFormula = new(
        "Effectiveness, counterflow",
        "ε = (1 − e^(−NTU (1 − Cr))) / (1 − Cr e^(−NTU (1 − Cr))), or NTU / (1 + NTU) for Cr = 1",
        "",
        "Cr, the smaller capacity rate over the larger, from 0 to 1",
        "The two fluids flow in opposite directions, U is the same everywhere, and no heat runs along the wall or is lost to the outside.",
        $"{Textbook}, equations 3.21 and 3.22");

    public static readonly Formula EffectivenessParallelFlowFormula = new(
        "Effectiveness, parallel flow",
        "ε = (1 − e^(−NTU (1 + Cr))) / (1 + Cr)",
        "",
        "Cr, the smaller capacity rate over the larger, from 0 to 1",
        "The two fluids flow in the same direction, U is the same everywhere, and no heat runs along the wall or is lost to the outside.",
        $"{Textbook}, equations 3.20 and 3.22");

    public static readonly Formula LogMeanTemperatureDifferenceFormula = new(
        "Log mean temperature difference",
        "ΔT = (ΔT₁ − ΔT₂) / ln(ΔT₁ / ΔT₂)",
        "K",
        "Two differences above 0",
        "ΔT₁ and ΔT₂ are between the two fluids, at each end of the exchanger. It is for counterflow and parallel flow only.",
        $"{Textbook}, section 3.2 and example 3.6");

    public static readonly Formula AxialConductionFormula = new(
        "Heat along the wall",
        "λ = k A / (L C)",
        "",
        "Any positive size. Below 0.01, heat along the wall is usually left out",
        "A is the section of the wall, across the flow. C is the smaller capacity rate, mass flow × heat capacity. Heat that runs along the " +
        "wall makes a counterflow exchanger worse, down to one whose wall has the same temperature everywhere. The checks count it.",
        "Baek, Bradley and Radebaugh, International Journal of Heat and Mass Transfer 127 (2018), page 229. " +
        "Effect: Quintero, Vera and Hermanns, CHT-17, 2017");

    public static IReadOnlyList<Formula> All { get; } =
    [
        HydraulicDiameterFormula, ReynoldsNumberFormula, PrandtlNumberFormula, FrictionFactorRoundFormula, FrictionFactorRectangularFormula,
        PressureDropRoundFormula, PressureDropRectangularFormula, PressureLossAtContractionFormula, PressureLossAtExpansionFormula, NusseltRoundFormula, NusseltRoundLocalFormula, NusseltRoundHeatFluxFormula,
        NusseltRectangularFormula, NusseltRectangularHeatFluxFormula, NusseltTurbulentFormula, HeatTransferCoefficientFormula,
        FinEfficiencyFormula, FinEfficiencyAnySectionFormula, EffectivenessCounterflowFormula, EffectivenessParallelFlowFormula,
        LogMeanTemperatureDifferenceFormula, AxialConductionFormula,
    ];

    /// <param name="areaMm2">Area of the section that the fluid fills.</param>
    /// <param name="wettedPerimeterMm">Length of the edge around it.</param>
    public static Estimate HydraulicDiameter(double areaMm2, double wettedPerimeterMm)
    {
        var formula = HydraulicDiameterFormula;
        if (Problem(Size("area", areaMm2), Size("wetted perimeter", wettedPerimeterMm)) is { } problem)
            return Estimate.Inconclusive(formula, problem);
        // Nothing encloses more than a circle.
        return 4 * Math.PI * areaMm2 > wettedPerimeterMm * wettedPerimeterMm * (1 + Rounding)
            ? Estimate.Inconclusive(formula, "The area is too large to fit inside an edge of that length. Check both.")
            : Estimate.Of(formula, 4 * areaMm2 / wettedPerimeterMm);
    }

    /// <param name="densityKgPerM3">Density of the fluid.</param>
    /// <param name="velocityMPerS">Average speed in one channel.</param>
    /// <param name="hydraulicDiameterMm">Its hydraulic diameter.</param>
    /// <param name="viscosityPaS">Dynamic viscosity of the fluid.</param>
    public static Estimate ReynoldsNumber(double densityKgPerM3, double velocityMPerS, double hydraulicDiameterMm, double viscosityPaS)
    {
        var formula = ReynoldsNumberFormula;
        return Problem(
            Size("density", densityKgPerM3), Size("velocity", velocityMPerS), Size("hydraulic diameter", hydraulicDiameterMm),
            Size("viscosity", viscosityPaS)) is { } problem
            ? Estimate.Inconclusive(formula, problem)
            : Estimate.Of(formula, densityKgPerM3 * velocityMPerS * hydraulicDiameterMm / 1000 / viscosityPaS);
    }

    /// <param name="heatCapacityJPerKgK">Heat capacity of the fluid.</param>
    /// <param name="viscosityPaS">Dynamic viscosity of the fluid.</param>
    /// <param name="conductivityWPerMK">Thermal conductivity of the fluid.</param>
    public static Estimate PrandtlNumber(double heatCapacityJPerKgK, double viscosityPaS, double conductivityWPerMK)
    {
        var formula = PrandtlNumberFormula;
        return Problem(
            Size("heat capacity", heatCapacityJPerKgK), Size("viscosity", viscosityPaS), Size("thermal conductivity", conductivityWPerMK)
            ) is { } problem
            ? Estimate.Inconclusive(formula, problem)
            : Estimate.Of(formula, heatCapacityJPerKgK * viscosityPaS / conductivityWPerMK);
    }

    /// <param name="reynoldsNumber">Re, with the pipe's diameter.</param>
    public static Estimate FrictionFactorRound(double reynoldsNumber) =>
        Friction(FrictionFactorRoundFormula, reynoldsNumber, 64);

    /// <param name="reynoldsNumber">Re, with the hydraulic diameter.</param>
    /// <param name="aspectRatio">Short side ÷ long side: 1 for a square, 0 for parallel plates.</param>
    public static Estimate FrictionFactorRectangular(double reynoldsNumber, double aspectRatio) =>
        AspectProblem(aspectRatio) is { } problem
            ? Estimate.Inconclusive(FrictionFactorRectangularFormula, problem)
            : Friction(FrictionFactorRectangularFormula, reynoldsNumber, 4 * At(FanningTimesReynolds, aspectRatio));

    /// <param name="densityKgPerM3">Density of the fluid.</param>
    /// <param name="viscosityPaS">Dynamic viscosity of the fluid.</param>
    /// <param name="velocityMPerS">Average speed in the pipe.</param>
    /// <param name="lengthMm">Length of the pipe.</param>
    /// <param name="diameterMm">Its inside diameter.</param>
    public static Estimate PressureDropRound(
        double densityKgPerM3, double viscosityPaS, double velocityMPerS, double lengthMm, double diameterMm) =>
        PressureDrop(PressureDropRoundFormula, densityKgPerM3, viscosityPaS, velocityMPerS, lengthMm, diameterMm, FrictionFactorRound);

    /// <param name="densityKgPerM3">Density of the fluid.</param>
    /// <param name="viscosityPaS">Dynamic viscosity of the fluid.</param>
    /// <param name="velocityMPerS">Average speed in the channel.</param>
    /// <param name="lengthMm">Length of the channel.</param>
    /// <param name="hydraulicDiameterMm">Its hydraulic diameter.</param>
    /// <param name="aspectRatio">Short side ÷ long side: 1 for a square, 0 for parallel plates.</param>
    public static Estimate PressureDropRectangular(
        double densityKgPerM3, double viscosityPaS, double velocityMPerS, double lengthMm, double hydraulicDiameterMm, double aspectRatio) =>
        PressureDrop(
            PressureDropRectangularFormula, densityKgPerM3, viscosityPaS, velocityMPerS, lengthMm, hydraulicDiameterMm,
            reynolds => FrictionFactorRectangular(reynolds, aspectRatio));

    /// <param name="densityKgPerM3">Density of the fluid.</param>
    /// <param name="velocityMPerS">Average speed in the narrow part.</param>
    /// <param name="areaRatio">Narrow section ÷ wide section: 0 for a pipe that starts in a wide space, 1 for no change.</param>
    public static Estimate PressureLossAtContraction(double densityKgPerM3, double velocityMPerS, double areaRatio) =>
        Loss(PressureLossAtContractionFormula, densityKgPerM3, velocityMPerS, areaRatio, ratio => At(LossIntoNarrow, ratio));

    /// <param name="densityKgPerM3">Density of the fluid.</param>
    /// <param name="velocityMPerS">Average speed in the narrow part.</param>
    /// <param name="areaRatio">Narrow section ÷ wide section: 0 for a pipe that ends in a wide space, 1 for no change.</param>
    public static Estimate PressureLossAtExpansion(double densityKgPerM3, double velocityMPerS, double areaRatio) =>
        Loss(PressureLossAtExpansionFormula, densityKgPerM3, velocityMPerS, areaRatio, ratio => (1 - ratio) * (1 - ratio));

    /// <param name="reynoldsNumber">Re, with the pipe's diameter.</param>
    /// <param name="prandtlNumber">Pr of the fluid.</param>
    /// <param name="lengthMm">Length over which heat goes through the wall.</param>
    /// <param name="diameterMm">The pipe's inside diameter.</param>
    public static Estimate NusseltRound(double reynoldsNumber, double prandtlNumber, double lengthMm, double diameterMm) =>
        Nusselt(NusseltRoundFormula, reynoldsNumber, prandtlNumber, lengthMm, diameterMm, gz =>
            3.657 / Math.Tanh(2.264 * Math.Pow(gz, -1.0 / 3) + 1.7 * Math.Pow(gz, -2.0 / 3)) + 0.0499 * gz * Math.Tanh(1 / gz),
            _ => ShortProblem(lengthMm, diameterMm));

    /// <param name="reynoldsNumber">Re, with the pipe's diameter.</param>
    /// <param name="prandtlNumber">Pr of the fluid.</param>
    /// <param name="distanceMm">Distance from where heat starts to go through the wall.</param>
    /// <param name="diameterMm">The pipe's inside diameter.</param>
    public static Estimate NusseltRoundLocal(double reynoldsNumber, double prandtlNumber, double distanceMm, double diameterMm) =>
        Nusselt(NusseltRoundLocalFormula, reynoldsNumber, prandtlNumber, distanceMm, diameterMm, gz =>
            gz <= 1000 ? 3.657 + 0.2362 * Math.Pow(gz, 0.488) * Math.Exp(-57.2 / gz) : 1.077 * Math.Cbrt(gz) - 0.7);

    /// <param name="reynoldsNumber">Re, with the pipe's diameter.</param>
    /// <param name="prandtlNumber">Pr of the fluid.</param>
    /// <param name="distanceMm">Distance from where heat starts to go through the wall.</param>
    /// <param name="diameterMm">The pipe's inside diameter.</param>
    public static Estimate NusseltRoundHeatFlux(double reynoldsNumber, double prandtlNumber, double distanceMm, double diameterMm) =>
        Nusselt(NusseltRoundHeatFluxFormula, reynoldsNumber, prandtlNumber, distanceMm, diameterMm, gz =>
            gz <= 667 ? 4.364 + 0.263 * Math.Pow(gz, 0.506) * Math.Exp(-41 / gz) : 1.302 * Math.Cbrt(gz) - (gz <= 2e4 ? 0.5 : 1));

    /// <param name="reynoldsNumber">Re, with the hydraulic diameter.</param>
    /// <param name="prandtlNumber">Pr of the fluid.</param>
    /// <param name="lengthMm">Length over which heat goes through the walls.</param>
    /// <param name="hydraulicDiameterMm">The channel's hydraulic diameter.</param>
    /// <param name="aspectRatio">Short side ÷ long side: 1 for a square, 0 for parallel plates.</param>
    public static Estimate NusseltRectangular(
        double reynoldsNumber, double prandtlNumber, double lengthMm, double hydraulicDiameterMm, double aspectRatio) =>
        AspectProblem(aspectRatio) is { } problem
            ? Estimate.Inconclusive(NusseltRectangularFormula, problem)
            : Nusselt(
                NusseltRectangularFormula, reynoldsNumber, prandtlNumber, lengthMm, hydraulicDiameterMm,
                gz => SettlingNusselt(At(NusseltAtWallTemperature, aspectRatio), At(FanningTimesReynolds, aspectRatio), gz, prandtlNumber),
                gz => prandtlNumber < LeastPrandtlLaminar
                    ? Invariant($"The Prandtl number is {prandtlNumber:G4}. For laminar flow this formula covers {LeastPrandtlLaminar} and above, which leaves out liquid metals.")
                    : gz * ShortestForHeat > 1
                        ? Invariant($"The channel is too short for this formula. It must be at least {Plain(gz * ShortestForHeat * lengthMm)} mm long at this speed, and is {Plain(lengthMm)} mm.")
                        : ShortProblem(lengthMm, hydraulicDiameterMm));

    /// <inheritdoc cref="NusseltRectangular"/>
    public static Estimate NusseltRectangularHeatFlux(
        double reynoldsNumber, double prandtlNumber, double lengthMm, double hydraulicDiameterMm, double aspectRatio) =>
        AspectProblem(aspectRatio) is { } problem
            ? Estimate.Inconclusive(NusseltRectangularHeatFluxFormula, problem)
            : Nusselt(
                NusseltRectangularHeatFluxFormula, reynoldsNumber, prandtlNumber, lengthMm, hydraulicDiameterMm,
                _ => At(NusseltAtHeatFlux, aspectRatio),
                gz => gz * LeastSettlingLengths * ThermalLengthHeatFlux > 1
                    ? Invariant($"The channel is too short for this formula. It must be at least {Plain(gz * LeastSettlingLengths * ThermalLengthHeatFlux * lengthMm)} mm long for the temperatures to settle, and is {Plain(lengthMm)} mm. That alone makes the number too low, by more the faster it flows.")
                    : null);

    /// <param name="reynoldsNumber">Re, with the hydraulic diameter.</param>
    /// <param name="prandtlNumber">Pr of the fluid.</param>
    /// <param name="lengthMm">Length over which heat goes through the wall.</param>
    /// <param name="hydraulicDiameterMm">The channel's hydraulic diameter.</param>
    public static Estimate NusseltTurbulent(double reynoldsNumber, double prandtlNumber, double lengthMm, double hydraulicDiameterMm) =>
        Nusselt(NusseltTurbulentFormula, reynoldsNumber, prandtlNumber, lengthMm, hydraulicDiameterMm, null);

    /// <param name="nusseltNumber">Nu, for this diameter.</param>
    /// <param name="conductivityWPerMK">Thermal conductivity of the fluid.</param>
    /// <param name="hydraulicDiameterMm">The channel's hydraulic diameter.</param>
    public static Estimate HeatTransferCoefficient(double nusseltNumber, double conductivityWPerMK, double hydraulicDiameterMm)
    {
        var formula = HeatTransferCoefficientFormula;
        return Problem(
            Size("Nusselt number", nusseltNumber), Size("thermal conductivity", conductivityWPerMK),
            Size("hydraulic diameter", hydraulicDiameterMm)) is { } problem
            ? Estimate.Inconclusive(formula, problem)
            : Estimate.Of(formula, nusseltNumber * conductivityWPerMK / (hydraulicDiameterMm / 1000));
    }

    /// <param name="coefficientWPerM2K">Heat transfer coefficient on both faces of the fin.</param>
    /// <param name="conductivityWPerMK">Thermal conductivity of the fin.</param>
    /// <param name="thicknessMm">Its thickness.</param>
    /// <param name="lengthMm">How far it stands out from its root.</param>
    public static Estimate FinEfficiency(double coefficientWPerM2K, double conductivityWPerMK, double thicknessMm, double lengthMm)
    {
        var formula = FinEfficiencyFormula;
        return Problem(
            Size("heat transfer coefficient", coefficientWPerM2K), Size("thermal conductivity", conductivityWPerMK),
            Size("thickness", thicknessMm), Size("length", lengthMm)) is { } problem
            ? Estimate.Inconclusive(formula, problem)
            : Fin(formula, coefficientWPerM2K, conductivityWPerMK, thicknessMm / 2, lengthMm);
    }

    /// <param name="coefficientWPerM2K">Heat transfer coefficient all around the fin.</param>
    /// <param name="conductivityWPerMK">Thermal conductivity of the fin.</param>
    /// <param name="perimeterMm">Length of the edge of its section.</param>
    /// <param name="areaMm2">Area of its section.</param>
    /// <param name="lengthMm">How far it stands out from its root.</param>
    public static Estimate FinEfficiencyAnySection(
        double coefficientWPerM2K, double conductivityWPerMK, double perimeterMm, double areaMm2, double lengthMm)
    {
        var formula = FinEfficiencyAnySectionFormula;
        if (Problem(
            Size("heat transfer coefficient", coefficientWPerM2K), Size("thermal conductivity", conductivityWPerMK),
            Size("perimeter", perimeterMm), Size("area", areaMm2), Size("length", lengthMm)) is { } problem)
            return Estimate.Inconclusive(formula, problem);
        return 4 * Math.PI * areaMm2 > perimeterMm * perimeterMm * (1 + Rounding)
            ? Estimate.Inconclusive(formula, "The area is too large to fit inside an edge of that length. Check both.")
            : Fin(formula, coefficientWPerM2K, conductivityWPerMK, areaMm2 / perimeterMm, lengthMm);
    }

    /// <param name="transferUnits">NTU = U A ÷ the smaller capacity rate.</param>
    /// <param name="capacityRatio">Cr, the smaller capacity rate ÷ the larger.</param>
    public static Estimate EffectivenessCounterflow(double transferUnits, double capacityRatio)
    {
        var formula = EffectivenessCounterflowFormula;
        if (ExchangerProblem(transferUnits, capacityRatio) is { } problem)
            return Estimate.Inconclusive(formula, problem);
        // The same as the formula, but written so that it stays right as Cr nears 1, until there is nothing left to divide. Only
        // where hardly any heat moves at all, with NTU under about a millionth, does rounding show.
        var apart = 1 - capacityRatio;
        var gone = 1 - Math.Exp(-transferUnits * apart);
        return Estimate.Of(formula, apart < 1e-7 ? transferUnits / (1 + transferUnits) : gone / (apart + capacityRatio * gone));
    }

    /// <inheritdoc cref="EffectivenessCounterflow"/>
    public static Estimate EffectivenessParallelFlow(double transferUnits, double capacityRatio)
    {
        var formula = EffectivenessParallelFlowFormula;
        return ExchangerProblem(transferUnits, capacityRatio) is { } problem
            ? Estimate.Inconclusive(formula, problem)
            : Estimate.Of(formula, (1 - Math.Exp(-transferUnits * (1 + capacityRatio))) / (1 + capacityRatio));
    }

    /// <param name="firstDifferenceK">Temperature between the two fluids at one end.</param>
    /// <param name="secondDifferenceK">The same at the other end.</param>
    public static Estimate LogMeanTemperatureDifference(double firstDifferenceK, double secondDifferenceK)
    {
        var formula = LogMeanTemperatureDifferenceFormula;
        if (Problem(Size("first difference", firstDifferenceK), Size("second difference", secondDifferenceK)) is { } problem)
            return Estimate.Inconclusive(formula, problem);
        // Two that are nearly the same leave nothing to divide. The average is then exact to more than 10 digits.
        return Estimate.Of(formula, Math.Abs(firstDifferenceK / secondDifferenceK - 1) < 1e-5
            ? (firstDifferenceK + secondDifferenceK) / 2
            : (firstDifferenceK - secondDifferenceK) / Math.Log(firstDifferenceK / secondDifferenceK));
    }

    /// <param name="conductivityWPerMK">Thermal conductivity of the wall.</param>
    /// <param name="wallSectionMm2">Section of the wall, across the flow.</param>
    /// <param name="lengthMm">Length along the flow.</param>
    /// <param name="capacityRateWPerK">The smaller mass flow × heat capacity of the two fluids.</param>
    public static Estimate AxialConduction(double conductivityWPerMK, double wallSectionMm2, double lengthMm, double capacityRateWPerK)
    {
        var formula = AxialConductionFormula;
        return Problem(
            Size("thermal conductivity", conductivityWPerMK), Size("section of the wall", wallSectionMm2), Size("length", lengthMm),
            Size("capacity rate", capacityRateWPerK)) is { } problem
            ? Estimate.Inconclusive(formula, problem)
            : Estimate.Of(formula, conductivityWPerMK * wallSectionMm2 / 1000 / (lengthMm * capacityRateWPerK));
    }

    /// <summary>Friction factor of a laminar flow as <paramref name="laminar"/> / Re, and of a turbulent one in a smooth pipe.</summary>
    private static Estimate Friction(Formula formula, double reynolds, double laminar)
    {
        if (Problem(Size("Reynolds number", reynolds)) is { } problem)
            return Estimate.Inconclusive(formula, problem);
        var value = reynolds < MostLaminar ? laminar / reynolds : Filonenko(reynolds);
        return RegimeProblem(reynolds) is { } reason
            ? Estimate.Outside(formula, value, reason)
            : Estimate.Of(formula, value);
    }

    private static Estimate PressureDrop(
        Formula formula, double density, double viscosity, double velocity, double lengthMm, double diameterMm, Func<double, Estimate> friction)
    {
        if (Problem(
            Size("density", density), Size("viscosity", viscosity), Size("velocity", velocity), Size("length", lengthMm),
            Size("diameter", diameterMm)) is { } problem) return Estimate.Inconclusive(formula, problem);

        var reynolds = density * velocity * diameterMm / 1000 / viscosity;
        var factor = friction(reynolds);
        if ((factor.Value ?? factor.OutsideRange) is not { } f)
            return Estimate.Inconclusive(formula, factor.InconclusiveReason!);
        // A laminar flow loses more where it is still settling. Muzychka and Yovanovich use the square root of the section as the
        // size, which drops out of both this and SettlingNusselt.
        if (reynolds < MostLaminar)
            f = Math.Sqrt((f * f) + (Math.Pow(4 * 3.44 / reynolds, 2) * reynolds * diameterMm / lengthMm));
        var drop = f * (lengthMm / diameterMm) * density * velocity * velocity / 2;
        var reason = factor.InconclusiveReason ?? ShortProblem(lengthMm, diameterMm);
        return reason is null ? Estimate.Of(formula, drop) : Estimate.Outside(formula, drop, reason);
    }

    private static Estimate Loss(Formula formula, double density, double velocity, double areaRatio, Func<double, double> share) =>
        Problem(Size("density", density), Size("velocity", velocity), Load("narrow section divided by the wide section", areaRatio)) is { } problem
            ? Estimate.Inconclusive(formula, problem)
            : areaRatio > 1
            ? Estimate.Inconclusive(formula, "The narrow section divided by the wide section can't be over 1. Enter a number from 0 to 1.")
            : Estimate.Of(formula, share(areaRatio) * density * velocity * velocity / 2);

    /// <summary>The average along a channel in which the speed and the temperature both settle, with walls at one temperature.</summary>
    /// <param name="settled">Nu of a long channel.</param>
    /// <param name="friction">Its Fanning friction factor × Reynolds number.</param>
    private static double SettlingNusselt(double settled, double friction, double graetz, double prandtl)
    {
        // Three answers joined smoothly: far along, where only the temperature still settles, and where both do, as on a flat plate.
        var blend = 2.27 + (1.65 * Math.Cbrt(prandtl));
        var temperature = 1.5 * 0.409 * Math.Cbrt(friction * graetz);
        var plate = 2 * 0.564 / Math.Pow(1 + Math.Pow(1.664 * Math.Pow(prandtl, 1.0 / 6), 4.5), 2.0 / 9) * Math.Sqrt(graetz);
        var both = Math.Pow(Math.Pow(settled, 5) + Math.Pow(temperature, 5), 0.2);
        // The larger one comes out of the power first, because a thick oil has a blend too large for either.
        var (most, least) = (Math.Max(both, plate), Math.Min(both, plate));
        return most * Math.Pow(1 + Math.Pow(least / most, blend), 1 / blend);
    }

    /// <param name="laminar">Nu of a laminar flow from its Graetz number, or null if the formula has none.</param>
    /// <param name="laminarProblem">Why that can't be trusted at this Graetz number, or null if it always can.</param>
    private static Estimate Nusselt(
        Formula formula, double reynolds, double prandtl, double lengthMm, double diameterMm, Func<double, double>? laminar,
        Func<double, string?>? laminarProblem = null)
    {
        if (Problem(
            Size("Reynolds number", reynolds), Size("Prandtl number", prandtl), Size("length", lengthMm), Size("diameter", diameterMm)
            ) is { } problem) return Estimate.Inconclusive(formula, problem);

        if (reynolds < MostLaminar)
        {
            if (laminar is null)
            {
                return Estimate.Inconclusive(formula, Invariant(
                    $"The Reynolds number is {reynolds:G4}, so the flow is laminar. Use a formula for the shape of the channel, such as NusseltRound."));
            }
            var graetz = reynolds * prandtl * diameterMm / lengthMm;
            var value = laminar(graetz);
            return laminarProblem?.Invoke(graetz) is { } unsure ? Estimate.Outside(formula, value, unsure) : Estimate.Of(formula, value);
        }

        var f = Filonenko(reynolds);
        var turbulent = f / 8 * (reynolds - 1000) * prandtl / (1 + 12.7 * Math.Sqrt(f / 8) * (Math.Cbrt(prandtl * prandtl) - 1));
        var reason = RegimeProblem(reynolds) ?? (prandtl is < LeastPrandtl or > MostPrandtl
            ? Invariant($"The Prandtl number is {prandtl:G4}. This formula covers {LeastPrandtl} to {MostPrandtl}, which leaves out liquid metals and very thick oils.")
            : ShortProblem(lengthMm, diameterMm));
        return reason is null ? Estimate.Of(formula, turbulent) : Estimate.Outside(formula, turbulent, reason);
    }

    private static Estimate Fin(Formula formula, double coefficient, double conductivity, double halfThicknessMm, double lengthMm)
    {
        var biot = coefficient * halfThicknessMm / 1000 / conductivity;
        var across = Math.Sqrt(coefficient / (conductivity * halfThicknessMm / 1000)) * lengthMm / 1000;
        // So short that the whole fin is as warm as its root.
        var efficiency = across < 1e-6 ? 1 : Math.Tanh(across) / across;
        return biot > MostFinBiot
            ? Estimate.Outside(formula, efficiency, Invariant(
                $"The fin is too thick for this formula, or conducts heat too badly: its temperature isn't even across it. h × half the thickness ÷ k is {biot:G3}, and must be at most {MostFinBiot}."))
            : Estimate.Of(formula, efficiency);
    }

    /// <summary>The friction factor of a turbulent flow in a smooth pipe.</summary>
    private static double Filonenko(double reynolds)
    {
        var root = 1.82 * Math.Log10(reynolds) - 1.64;
        return 1 / (root * root);
    }

    private static string? RegimeProblem(double reynolds) => reynolds switch
    {
        < MostLaminar => null,
        <= LeastTurbulent => Invariant(
            $"The Reynolds number is {reynolds:G4}. Between {MostLaminar} and {LeastTurbulent} the flow can be laminar, turbulent or change between them, so no formula can be trusted. Change the speed or the size of the channel."),
        > MostTurbulent => Invariant($"The Reynolds number is {reynolds:G4}. The formula covers up to {MostTurbulent:F0}."),
        _ => null,
    };

    private static string? ShortProblem(double lengthMm, double diameterMm) => lengthMm > LeastDiameters * diameterMm
        ? null
        : Invariant($"The channel is too short for this formula. Its length is {lengthMm / diameterMm:G4} × its diameter, and must be more than {LeastDiameters}.");

    private static string? AspectProblem(double aspect) => aspect is >= 0 and <= 1
        ? null
        : Invariant($"The aspect ratio is {aspect}. Enter the short side divided by the long side, from 0 to 1.");

    private static string? ExchangerProblem(double transferUnits, double capacityRatio) =>
        Problem(Load("number of transfer units", transferUnits), Load("capacity ratio", capacityRatio))
        ?? (capacityRatio > 1 ? Invariant($"The capacity ratio is {capacityRatio}. Enter the smaller capacity rate divided by the larger, at most 1.") : null);

    /// <summary>
    /// Between two entries of a table, on a straight line over 4a / (1 + a)² instead of the aspect ratio a. A channel is the same
    /// lying down or standing up, so nothing changes at first when a square becomes a little flatter. That number behaves the same,
    /// and keeps the error under 1%. A test compares the results with a numerical solution.
    /// </summary>
    private static double At((double Aspect, double Value)[] table, double aspect)
    {
        var i = 1;
        while (i < table.Length - 1 && table[i].Aspect < aspect)
            i++;
        var (from, to) = (table[i - 1], table[i]);
        var share = (Flatness(aspect) - Flatness(from.Aspect)) / (Flatness(to.Aspect) - Flatness(from.Aspect));
        return from.Value + share * (to.Value - from.Value);

        static double Flatness(double a) => 4 * a / ((1 + a) * (1 + a));
    }

    /// <summary>Three digits, and all of a larger whole number, never as a power of ten.</summary>
    private static string Plain(double value) => value.ToString(Math.Abs(value) >= 100 ? "0" : "G3", System.Globalization.CultureInfo.InvariantCulture);
}
