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

    /// <summary>Builds the part with the current parameter values. All lengths are in mm.</summary>
    Voxels Build(Library lib);
}
