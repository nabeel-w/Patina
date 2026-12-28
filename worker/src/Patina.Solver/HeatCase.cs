using System.Numerics;
using static System.FormattableString;

namespace Patina.Solver;

/// <summary>What happens to the heat at a region. Give exactly one of the three.</summary>
/// <param name="Celsius">The region is kept at this temperature.</param>
/// <param name="Watts">This much heat goes into the part, spread evenly over the region. A negative one takes heat out.</param>
/// <param name="Convection">A gas or a liquid flows past the region.</param>
public sealed record RegionHeat(string Region, double? Celsius = null, double? Watts = null, Convection? Convection = null);

/// <param name="WattsPerM2K">The heat transfer coefficient.</param>
/// <param name="FluidCelsius">The temperature of the fluid away from the surface.</param>
public readonly record struct Convection(double WattsPerM2K, double FluidCelsius);

/// <summary>Puts temperatures, heat and convection on the voxels of a part, in the same way as <see cref="LoadCase"/>.</summary>
public static class HeatCase
{
    /// <summary>The share of a heat flow that may land where the temperature is given, which keeps it out of the part.</summary>
    private const double MostHeld = 0.05;

    /// <summary>Throws <see cref="SolverException"/> if something can't be placed. Surfaces that aren't named let no heat through.</summary>
    /// <param name="originMm">Where node (0, 0, 0) is.</param>
    /// <param name="conductivity">In W/(m K).</param>
    public static HeatProblem Create(
        VoxelGrid part, Vector3 originMm, double conductivity, IReadOnlyList<SurfaceRegion> regions, IReadOnlyList<RegionHeat> heat)
    {
        if (heat.FirstOrDefault(it => new[] { it.Celsius is null, it.Watts is null, it.Convection is null }.Count(isNull => !isNull) != 1) is { } unclear)
            throw new SolverException($"The region {unclear.Region} needs exactly one of a temperature, a heat flow and convection.");

        var temperatures = new Dictionary<Node, (double Celsius, string Region)>();
        foreach (var it in heat.Where(it => it.Celsius is not null))
            foreach (var (patch, voxel, _, _) in RegionPlaces.Place(part, originMm, RegionPlaces.Find(regions, it.Region), "temperature"))
                foreach (var node in RegionPlaces.FaceNodes(part, voxel, patch.AreaMm2))
                    if (!temperatures.TryAdd(node, (it.Celsius!.Value, it.Region)) && temperatures[node].Celsius != it.Celsius)
                        throw new SolverException(
                            $"The regions {temperatures[node].Region} and {it.Region} meet, but have different temperatures. Mark them further apart.");

        var flows = new Dictionary<Node, double>();
        foreach (var it in heat.Where(it => it.Watts is not null))
        {
            var placed = RegionPlaces.Place(part, originMm, RegionPlaces.Find(regions, it.Region), "heat flow");
            var area = placed.Sum(patch => patch.Area);
            var held = 0.0;
            foreach (var (_, voxel, inside, size) in placed)
                foreach (var (node, share) in RegionPlaces.Corners(voxel, inside))
                {
                    flows[node] = flows.GetValueOrDefault(node) + (it.Watts!.Value * share * size / area);
                    held += temperatures.ContainsKey(node) ? share * size / area : 0;
                }
            if (held > MostHeld)
                throw new SolverException(
                    Invariant($"{held * 100:0}% of the heat into the region {it.Region} lands where the temperature is given, so it would not heat the part. ") +
                    "Mark the two on different places. If they only meet along an edge, use smaller voxels.");
        }

        // One entry for each node and fluid temperature.
        var exchanges = new Dictionary<(Node Node, double Celsius), double>();
        foreach (var it in heat.Where(it => it.Convection is not null))
        {
            var (perM2, celsius) = it.Convection!.Value;
            var region = RegionPlaces.Find(regions, it.Region);
            var placed = RegionPlaces.Place(part, originMm, region, "convection");
            // What small features lost is spread over the rest.
            var all = region.Patches.Sum(patch => (double)patch.AreaMm2.Length()) * region.WithStrip("convection");
            var perMm2 = perM2 * 1e-6 * all / placed.Sum(patch => patch.Area);
            foreach (var (_, voxel, inside, size) in placed)
                foreach (var (node, share) in RegionPlaces.Corners(voxel, inside))
                    exchanges[(node, celsius)] = exchanges.GetValueOrDefault((node, celsius)) + (perMm2 * size * share);
        }

        static (int, int, int) Order(Node node) => (node.Z, node.Y, node.X);
        return new HeatProblem(
            part, conductivity,
            [.. temperatures.OrderBy(it => Order(it.Key)).Select(it => new NodeTemperature(it.Key, it.Value.Celsius))],
            [.. flows.OrderBy(it => Order(it.Key)).Select(it => new NodeHeat(it.Key, it.Value))],
            [.. exchanges.OrderBy(it => (Order(it.Key.Node), it.Key.Celsius)).Select(it => new NodeExchange(it.Key.Node, it.Value, it.Key.Celsius))]);
    }
}
