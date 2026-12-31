namespace Patina.Solver;

/// <summary>The answer of a stress solver. Lengths are in mm, forces in N and stresses in MPa.</summary>
public sealed class StressSolution
{
    private readonly ElementMesh _mesh;
    private readonly BrickElement _element;
    private readonly double[] _movement;
    private readonly double _stressScale;
    private readonly double _sizeMm;
    private readonly Warming? _warming;

    internal StressSolution(StressProblem problem, ElementMesh mesh, BrickElement element, double[] movement)
    {
        (_mesh, _element, _movement) = (mesh, element, movement);
        (_sizeMm, _warming) = (problem.Part.SizeMm, problem.Warming);
        _stressScale = problem.Material.YoungsModulusMPa / _sizeMm;
    }

    public required string Solver { get; init; }

    public required string Version { get; init; }

    public required SolverEstimate Size { get; init; }

    public required int Iterations { get; init; }

    /// <summary>The forces that aren't balanced, as a share of the load and what the supports push back with.</summary>
    public required double Unbalanced { get; init; }

    public required TimeSpan Time { get; init; }

    /// <summary>The total force of the supports on the part. It should be equal and opposite to the total load.</summary>
    public required Triple SupportForceN { get; init; }

    public int Elements => _mesh.Elements;

    /// <summary>The voxel that an element was made from.</summary>
    public (int X, int Y, int Z) Voxel(int element) => _mesh.Voxel(element);

    /// <summary>The elements of a row along x whose voxels are from one x up to and including another.</summary>
    internal ElementMesh.Run InRow(int fromX, int toX, int y, int z) => _mesh.InRow(fromX, toX, y, z);

    internal ElementMesh Mesh => _mesh;

    /// <summary>How far a node moved, or null if no solid voxel touches it.</summary>
    public Triple? MovementMm(Node node)
    {
        var found = _mesh.Find(node);
        return found < 0 ? null : MovementMm(found);
    }

    internal Triple MovementMm(int node) => new(_movement[node * 3], _movement[node * 3 + 1], _movement[node * 3 + 2]);

    /// <summary>The stress in an element, at a point that goes from −1 to 1 in each direction. The middle is (0, 0, 0).</summary>
    public Stress StressMPa(int element, double x = 0, double y = 0, double z = 0)
    {
        Span<double> movement = stackalloc double[BrickElement.Size];
        for (var edge = 0; edge < ElementMesh.Edges; edge++)
            _movement.AsSpan(_mesh.FirstNodes[element * ElementMesh.Edges + edge] * 3, 6).CopyTo(movement[(edge * 6)..]);
        Span<double> growth = stackalloc double[_warming is null ? 0 : BrickElement.Corners];
        for (var corner = 0; corner < growth.Length; corner++)
            growth[corner] = _warming!.Growth(_mesh.FirstNodes[element * ElementMesh.Edges + (corner >> 1)] + (corner & 1)) * _sizeMm;
        Span<double> stress = stackalloc double[6];
        _element.Stress(movement, growth, x, y, z, stress);
        return new Stress(
            stress[0] * _stressScale, stress[1] * _stressScale, stress[2] * _stressScale,
            stress[3] * _stressScale, stress[4] * _stressScale, stress[5] * _stressScale);
    }
}

public readonly record struct Triple(double X, double Y, double Z);

/// <summary>Stress at a point, in MPa. The last three are shear.</summary>
public readonly record struct Stress(double XX, double YY, double ZZ, double XY, double YZ, double ZX)
{
    /// <summary>One number to compare with the yield strength of a ductile material.</summary>
    public double VonMises => Math.Sqrt(
        ((XX - YY) * (XX - YY) + (YY - ZZ) * (YY - ZZ) + (ZZ - XX) * (ZZ - XX)) / 2 + 3 * (XY * XY + YZ * YZ + ZX * ZX));
}
