using PicoGK;

namespace Patina.Sdk;

/// <summary>A part that Patina can build. A model file contains exactly one class that implements this.</summary>
public interface IDesign
{
    /// <summary>
    /// The named places on the part, such as bolt holes. To mark some, add "public Regions Regions { get; } = new();" to the
    /// class, and call <see cref="Patina.Sdk.Regions.Mark"/> in <see cref="Build"/>.
    /// </summary>
    Regions? Regions => null;

    /// <summary>
    /// Where fluids flow through the part, for one such as a heat exchanger. To use it, add "public Fluids Fluids { get; } = new();"
    /// to the class, and call <see cref="Patina.Sdk.Fluids.Fill"/> and <see cref="Patina.Sdk.Fluids.Open"/> in <see cref="Build"/>.
    /// </summary>
    Fluids? Fluids => null;

    /// <summary>
    /// Builds the part with the current parameter values. All lengths are in mm. What it returns is the solid, with every channel
    /// already cut out of it.
    /// </summary>
    Voxels Build(Library lib);
}
