using System.Globalization;
using System.Numerics;
using Patina.Geometry;
using Patina.Protocol;

namespace Patina.Worker;

/// <summary>
/// Fluids that share space, or that the model doesn't mark as requirements.yaml names them, would make every later answer about
/// them meaningless, so this stops the build instead.
/// </summary>
internal static class FluidProblems
{
    // Far more than anyone would correct at once.
    private const int Most = 5;

    /// <summary>What is wrong and what to do about it, or null.</summary>
    public static string? Find(PartFluids marked, IReadOnlyList<Fluid> needed)
    {
        var problems = Shared(marked).Concat(Spaces(marked)).Concat(Openings(marked)).Concat(Missing(marked, needed)).ToList();
        if (problems.Count == 0)
            return null;
        var more = problems.Count > Most ? $"\nMore problems like these: {problems.Count - Most}." : "";
        return $"{string.Join("\n", problems.Take(Most))}{more}\nCorrect this in Build, and build again.";
    }

    private static IEnumerable<string> Shared(PartFluids marked) => marked.Shared.Select(it =>
        $"The fluids \"{it.First}\" and \"{it.Second}\" share space around {At(it.AtMm)}, so they would mix. " +
        "Move or shrink one of the channels, and leave a wall between them.");

    private static IEnumerable<string> Spaces(PartFluids marked)
    {
        foreach (var it in marked.Fluids)
        {
            if (it.InSolidMm is { } at)
            {
                yield return $"The space of the fluid \"{it.Name}\" and the solid part overlap around {At(at)}. Either something solid is in the channel " +
                    "there, or the space is more than a voxel larger than the channel. Give Fluids.Fill the same shape that you cut out of the part, " +
                    "and add nothing solid inside it afterwards.";
            }
            else if (it.VolumeMm3 <= 0)
            {
                yield return $"The space of the fluid \"{it.Name}\" is empty. Correct the position and size of the shape given to Fluids.Fill, " +
                    "or use a smaller voxel size if the channel is narrower than 3 voxels.";
            }
        }
    }

    private static IEnumerable<string> Openings(PartFluids marked)
    {
        foreach (var fluid in marked.Fluids)
        {
            foreach (var it in fluid.Openings)
            {
                if (it.Others.Count > 0)
                {
                    yield return $"The opening \"{it.Name}\" of the fluid \"{fluid.Name}\" also reaches into the fluid{(it.Others.Count == 1 ? "" : "s")} {List(it.Others)}. " +
                        "Make its shape smaller, or intersect it with the space of its own fluid.";
                }
                // A fluid without space is the problem then, not its openings.
                if (it.ReachesMm is null && fluid.VolumeMm3 > 0)
                {
                    yield return $"The opening \"{it.Name}\" doesn't reach into the space of the fluid \"{fluid.Name}\". The shape given to Fluids.Open has to lie " +
                        "across the mouth of the channel, reach into the space given to Fluids.Fill, and be at least 2 voxels thick.";
                }
            }
        }
    }

    private static IEnumerable<string> Missing(PartFluids marked, IReadOnlyList<Fluid> needed)
    {
        foreach (var it in needed)
        {
            if (marked.Fluids.FirstOrDefault(fluid => fluid.Name == it.Name) is not { } fluid)
            {
                var has = marked.Fluids.Count == 0 ? "The model marks no fluids." : $"The model marks only {List([.. marked.Fluids.Select(other => other.Name)])}.";
                yield return $"requirements.yaml names the fluid \"{it.Name}\", which the model doesn't mark. {has} Mark where it flows with " +
                    $"Fluids.Fill(\"{it.Name}\", ...), and where it enters and leaves with Fluids.Open(\"{it.Inlet}\", \"{it.Name}\", ...) and " +
                    $"Fluids.Open(\"{it.Outlet}\", \"{it.Name}\", ...).";
                continue;
            }
            foreach (var opening in new[] { it.Inlet, it.Outlet }.Where(name => fluid.Openings.All(marked => marked.Name != name)))
            {
                var owner = marked.Fluids.FirstOrDefault(other => other.Openings.Any(marked => marked.Name == opening));
                var has = owner is not null ? $"The model marks it for the fluid \"{owner.Name}\"."
                    : fluid.Openings.Count == 0 ? "The model marks no openings for this fluid."
                    : $"For this fluid the model marks only {List([.. fluid.Openings.Select(marked => marked.Name)])}.";
                yield return $"requirements.yaml names the opening \"{opening}\" of the fluid \"{it.Name}\", which the model doesn't mark. {has} " +
                    $"Mark it with Fluids.Open(\"{opening}\", \"{it.Name}\", ...).";
            }
        }
    }

    private static string List(IReadOnlyList<string> names) => string.Join(", ", names.Select(it => $"\"{it}\""));

    private static string At(Vector3 it)
    {
        // Adding zero turns -0 into 0.
        static float Tenth(float value) => MathF.Round(value, 1) + 0f;
        return string.Create(CultureInfo.InvariantCulture, $"({Tenth(it.X):0.0}, {Tenth(it.Y):0.0}, {Tenth(it.Z):0.0}) mm");
    }
}
