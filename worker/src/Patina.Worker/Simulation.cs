using System.Numerics;
using Patina.Geometry;
using Patina.Protocol;
using Patina.Solver;

namespace Patina.Worker;

/// <summary>
/// Turns a part and its requirements into what the solver needs. Patina.Geometry and Patina.Solver don't know each other, so
/// that either can be replaced.
/// </summary>
internal sealed class Simulation(ISolidPart part, string? regionsPath)
{
    // Pieces without a face in common with the rest, left by rounding.
    private const double MostSpecks = 0.001;

    private (VoxelGrid Grid, Vector3 OriginMm)? _solid;
    private IReadOnlyList<SurfaceRegion>? _regions;

    /// <summary>
    /// One load with every support. Throws <see cref="SolverException"/> or <see cref="PartException"/> if they can't be
    /// placed on the part.
    /// </summary>
    public StressProblem Create(Requirements requirements, string loadName, ElasticMaterial material, CancellationToken cancel = default)
    {
        var load = requirements.Loads?.FirstOrDefault(it => it.Name == loadName)
            ?? throw new SolverException($"requirements.yaml has no load called \"{loadName}\".");
        var force = load.ForceN is { Count: 3 } it ? new Triple(it[0], it[1], it[2]) : (Triple?)null;
        if (force is null == load.PressureMpa is null)
            throw new SolverException($"The load \"{loadName}\" needs either a force in x, y and z, or a pressure.");
        var (grid, origin) = _solid ??= FindSolid(cancel);
        _regions ??= regionsPath is null
            ? []
            : [.. part.FindRegionSurfaces(regionsPath).Select(region => new SurfaceRegion(
                region.Name, [.. region.Patches.Select(patch => new SurfacePatch(patch.MiddleMm, patch.AreaMm2))], region.RimMm))];
        return LoadCase.Create(
            grid, origin, material, _regions,
            [.. (requirements.Supports ?? []).Select(support => new RegionSupport(
                support.Region, support.Fixed.Contains(Axis.X), support.Fixed.Contains(Axis.Y), support.Fixed.Contains(Axis.Z)))],
            new RegionLoad(load.Name, load.Region, force, load.PressureMpa));
    }

    private (VoxelGrid, Vector3) FindSolid(CancellationToken cancel)
    {
        var cubes = part.FindSolid();
        var grid = new VoxelGrid(cubes.CountX, cubes.CountY, cubes.CountZ, part.VoxelSizeMm, cubes.Solid);
        grid.ClearSpecks(MostSpecks, cancel);
        return (grid, cubes.OriginMm);
    }
}
