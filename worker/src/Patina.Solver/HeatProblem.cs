namespace Patina.Solver;

/// <summary>What the heat solver is given, for a part whose temperatures no longer change. Lengths are in mm.</summary>
/// <param name="Conductivity">Of the material, in W/(m K), the same in every direction.</param>
/// <param name="Temperatures">Nodes whose temperature is given.</param>
/// <param name="Flows">Heat that goes into nodes. Several on one node are added up.</param>
/// <param name="Exchanges">Heat that nodes exchange with a gas or a liquid. Several on one node are added up.</param>
public sealed record HeatProblem(
    VoxelGrid Part, double Conductivity, IReadOnlyList<NodeTemperature> Temperatures, IReadOnlyList<NodeHeat> Flows,
    IReadOnlyList<NodeExchange> Exchanges);

public readonly record struct NodeTemperature(Node Node, double Celsius);

/// <summary>Heat into the part. A negative one takes heat out.</summary>
public readonly record struct NodeHeat(Node Node, double Watts);

/// <summary>Convection: the heat into the node is this many watts for each kelvin that the fluid is hotter than it.</summary>
public readonly record struct NodeExchange(Node Node, double WattsPerKelvin, double FluidCelsius);
