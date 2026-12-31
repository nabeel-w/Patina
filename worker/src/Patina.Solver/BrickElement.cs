namespace Patina.Solver;

/// <summary>
/// An eight-node brick, for a cube of side 1 and a Young's modulus of 1. Corner i is at (i &amp; 1, i &gt;&gt; 1 &amp; 1, i &gt;&gt; 2).
/// <para>
/// A plain eight-node brick is too stiff when it bends. This one can also bulge, with three extra shapes such as 1 − ξ², as
/// in Wilson, Taylor, Doherty and Ghaboussi, "Incompatible displacement models", in Numerical and Computer Methods in
/// Structural Mechanics, 1973. They belong to one element, so they are worked out beforehand and cost nothing in a run. For
/// cubes they pass the patch test without the correction that distorted bricks need.
/// </para>
/// <para>
/// A brick that gets warmer wants to grow evenly in every direction, and only what it is kept from causes stress. The extra
/// shapes need that growth too: without them, a free bar that is warmer at one end would show a stress that isn't there.
/// </para>
/// </summary>
internal sealed class BrickElement
{
    public const int Size = 24;
    public const int Corners = 8;
    private const int Extra = 9;

    private readonly double[,] _elasticity;
    private readonly double[,] _bulge; // The extra shapes that go with a movement of the corners.
    private readonly double[,] _growthBulge; // Those that go with a growth at the corners.
    private readonly (double[,] Corners, double[,] Bulge) _middle = (CornerStrain(0, 0, 0), BulgeStrain(0, 0, 0));

    public BrickElement(double poissonsRatio)
    {
        _elasticity = Elasticity(poissonsRatio);
        var corners = new double[Size, Size];
        var mixed = new double[Extra, Size];
        var extra = new double[Extra, Extra];
        var (growth, growthExtra) = (new double[Size, Corners], new double[Extra, Corners]);
        var g = 1 / Math.Sqrt(3);
        for (var point = 0; point < 8; point++)
        {
            var (a, b, c) = (Sign(point, 0) * g, Sign(point, 1) * g, Sign(point, 2) * g);
            var strain = CornerStrain(a, b, c);
            var bulge = BulgeStrain(a, b, c);
            const double weight = 1.0 / 8; // A cube of side 1 has 8 points of equal weight.
            AddProduct(corners, strain, strain, weight);
            AddProduct(mixed, bulge, strain, weight);
            AddProduct(extra, bulge, bulge, weight);
            var grown = GrowthStrain(a, b, c);
            AddProduct(growth, strain, grown, weight);
            AddProduct(growthExtra, bulge, grown, weight);
        }
        _bulge = Solve(extra, mixed);
        _growthBulge = Solve(extra, growthExtra);
        GrowthForce = new double[Size * Corners];
        for (var row = 0; row < Size; row++)
            for (var corner = 0; corner < Corners; corner++)
            {
                var sum = growth[row, corner];
                for (var k = 0; k < Extra; k++)
                    sum -= mixed[k, row] * _growthBulge[k, corner];
                GrowthForce[row * Corners + corner] = sum;
            }
        Stiffness = new double[Size * Size];
        for (var row = 0; row < Size; row++)
            for (var column = 0; column < Size; column++)
            {
                var sum = corners[row, column];
                for (var k = 0; k < Extra; k++)
                    sum -= mixed[k, row] * _bulge[k, column];
                Stiffness[row * Size + column] = sum;
            }
        // Rounding must not make it lean to one side.
        for (var row = 0; row < Size; row++)
            for (var column = 0; column < row; column++)
                Stiffness[row * Size + column] = Stiffness[column * Size + row] =
                    (Stiffness[row * Size + column] + Stiffness[column * Size + row]) / 2;
    }

    /// <summary>24 × 24, for the movements x, y and z of corner 0, then of corner 1, and so on.</summary>
    public double[] Stiffness { get; }

    /// <summary>
    /// 24 × 8: how hard each corner pushes, in x, y and z, for a growth of 1 at each corner. A growth is how much longer a side would
    /// get if it were free, as a share of it.
    /// </summary>
    public double[] GrowthForce { get; }

    /// <summary>
    /// The stress at a point, from the movements of the corners: xx, yy, zz, xy, yz and zx. The point goes from −1 to 1 in each
    /// direction. For a side h and a modulus E, multiply it by E / h.
    /// </summary>
    /// <param name="growth">At each corner, × h. Empty if nothing gets warmer or colder.</param>
    public void Stress(ReadOnlySpan<double> movement, ReadOnlySpan<double> growth, double a, double b, double c, Span<double> stress)
    {
        Span<double> extra = stackalloc double[Extra];
        for (var k = 0; k < Extra; k++)
        {
            var sum = 0.0;
            for (var i = 0; i < Size; i++)
                sum -= _bulge[k, i] * movement[i];
            for (var corner = 0; corner < growth.Length; corner++)
                sum += _growthBulge[k, corner] * growth[corner];
            extra[k] = sum;
        }
        // Most stresses are read in the middle, and making these for every voxel took more time and memory than the rest.
        var (corners, bulge) = (a, b, c) == (0, 0, 0) ? _middle : (CornerStrain(a, b, c), BulgeStrain(a, b, c));
        var free = 0.0;
        for (var corner = 0; corner < growth.Length; corner++)
            free += Weight(corner, a, b, c) * growth[corner];
        Span<double> strain = stackalloc double[6];
        for (var row = 0; row < 6; row++)
        {
            var sum = 0.0;
            for (var i = 0; i < Size; i++)
                sum += corners[row, i] * movement[i];
            for (var k = 0; k < Extra; k++)
                sum += bulge[row, k] * extra[k];
            strain[row] = row < 3 ? sum - free : sum;
        }
        for (var row = 0; row < 6; row++)
        {
            var sum = 0.0;
            for (var i = 0; i < 6; i++)
                sum += _elasticity[row, i] * strain[i];
            stress[row] = sum;
        }
    }

    /// <summary>How much a corner counts at a point.</summary>
    private static double Weight(int corner, double a, double b, double c) =>
        (1 + Sign(corner, 0) * a) * (1 + Sign(corner, 1) * b) * (1 + Sign(corner, 2) * c) / 8;

    private static double Sign(int corner, int axis) => (corner >> axis & 1) == 0 ? -1 : 1;

    private static double[,] Elasticity(double v)
    {
        var scale = 1 / ((1 + v) * (1 - 2 * v));
        var d = new double[6, 6];
        for (var i = 0; i < 3; i++)
        {
            for (var j = 0; j < 3; j++)
                d[i, j] = scale * (i == j ? 1 - v : v);
            d[i + 3, i + 3] = 1 / (2 * (1 + v));
        }
        return d;
    }

    /// <summary>Strain from the slopes of a shape that moves only along one axis.</summary>
    private static void Fill(double[,] strain, int column, double dx, double dy, double dz)
    {
        strain[0, column] = strain[3, column + 1] = strain[5, column + 2] = dx;
        strain[1, column + 1] = strain[3, column] = strain[4, column + 2] = dy;
        strain[2, column + 2] = strain[4, column + 1] = strain[5, column] = dz;
    }

    private static double[,] CornerStrain(double a, double b, double c)
    {
        var strain = new double[6, Size];
        for (var corner = 0; corner < 8; corner++)
        {
            var (i, j, k) = (Sign(corner, 0), Sign(corner, 1), Sign(corner, 2));
            // Side 1 is 2 long in a, b and c, so each slope is doubled: 2 / 8.
            Fill(strain, corner * 3, i * (1 + j * b) * (1 + k * c) / 4, j * (1 + i * a) * (1 + k * c) / 4, k * (1 + i * a) * (1 + j * b) / 4);
        }
        return strain;
    }

    /// <summary>The strain of a growth of 1 at each corner: the same in x, y and z, and no shear.</summary>
    private static double[,] GrowthStrain(double a, double b, double c)
    {
        var strain = new double[6, Corners];
        for (var corner = 0; corner < Corners; corner++)
            strain[0, corner] = strain[1, corner] = strain[2, corner] = Weight(corner, a, b, c);
        return strain;
    }

    private static double[,] BulgeStrain(double a, double b, double c)
    {
        var strain = new double[6, Extra];
        Fill(strain, 0, -4 * a, 0, 0);
        Fill(strain, 3, 0, -4 * b, 0);
        Fill(strain, 6, 0, 0, -4 * c);
        return strain;
    }

    /// <summary>Adds weight × leftᵀ × elasticity × right.</summary>
    private void AddProduct(double[,] sum, double[,] left, double[,] right, double weight)
    {
        for (var row = 0; row < sum.GetLength(0); row++)
            for (var column = 0; column < sum.GetLength(1); column++)
                for (var i = 0; i < 6; i++)
                    for (var j = 0; j < 6; j++)
                        sum[row, column] += weight * left[i, row] * _elasticity[i, j] * right[j, column];
    }

    /// <summary>Solves matrix × x = right, for a small symmetric positive matrix, which needs no pivoting.</summary>
    private static double[,] Solve(double[,] matrix, double[,] right)
    {
        var (n, columns) = (right.GetLength(0), right.GetLength(1));
        var (a, x) = ((double[,])matrix.Clone(), (double[,])right.Clone());
        for (var pivot = 0; pivot < n; pivot++)
            for (var row = 0; row < n; row++)
            {
                if (row == pivot)
                    continue;
                var factor = a[row, pivot] / a[pivot, pivot];
                for (var i = pivot; i < n; i++)
                    a[row, i] -= factor * a[pivot, i];
                for (var i = 0; i < columns; i++)
                    x[row, i] -= factor * x[pivot, i];
            }
        for (var row = 0; row < n; row++)
            for (var i = 0; i < columns; i++)
                x[row, i] /= a[row, row];
        return x;
    }
}
