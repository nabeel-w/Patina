using PicoGK;

namespace Patina.Sdk;

/// <summary>A part that Patina can build. A model file contains exactly one class that implements this.</summary>
public interface IDesign
{
    /// <summary>Builds the part with the current parameter values. All lengths are in mm.</summary>
    Voxels Build(Library lib);
}
