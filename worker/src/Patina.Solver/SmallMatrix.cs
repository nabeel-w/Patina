namespace Patina.Solver;

/// <summary>Finds the values and directions in which a small symmetric matrix only stretches, by Jacobi's rotations.</summary>
internal static class SmallMatrix
{
    /// <summary>The values from low to high, and for each its direction, as a column. It uses up the matrix.</summary>
    public static (double[] Values, double[,] Directions) Stretches(double[,] matrix)
    {
        var n = matrix.GetLength(0);
        var turned = new double[n, n];
        for (var i = 0; i < n; i++)
            turned[i, i] = 1;
        for (var sweep = 0; sweep < 60; sweep++)
        {
            var (off, on) = (0.0, 0.0);
            for (var i = 0; i < n; i++)
                for (var j = 0; j < n; j++)
                    (off, on) = i == j ? (off, on + (matrix[i, i] * matrix[i, i])) : (off + (matrix[i, j] * matrix[i, j]), on);
            if (off <= on * 1e-30)
                break;
            for (var p = 0; p < n - 1; p++)
                for (var q = p + 1; q < n; q++)
                    Turn(p, q);
        }
        var order = Enumerable.Range(0, n).OrderBy(it => matrix[it, it]).ToArray();
        var directions = new double[n, n];
        for (var i = 0; i < n; i++)
            for (var j = 0; j < n; j++)
                directions[i, j] = turned[i, order[j]];
        return ([.. order.Select(it => matrix[it, it])], directions);

        void Turn(int p, int q)
        {
            if (matrix[p, q] == 0)
                return;
            var theta = (matrix[q, q] - matrix[p, p]) / (2 * matrix[p, q]);
            var t = (theta >= 0 ? 1 : -1) / (Math.Abs(theta) + Math.Sqrt((theta * theta) + 1));
            var c = 1 / Math.Sqrt((t * t) + 1);
            var s = t * c;
            for (var k = 0; k < n; k++)
                (matrix[k, p], matrix[k, q]) = ((c * matrix[k, p]) - (s * matrix[k, q]), (s * matrix[k, p]) + (c * matrix[k, q]));
            for (var k = 0; k < n; k++)
                (matrix[p, k], matrix[q, k]) = ((c * matrix[p, k]) - (s * matrix[q, k]), (s * matrix[p, k]) + (c * matrix[q, k]));
            for (var k = 0; k < n; k++)
                (turned[k, p], turned[k, q]) = ((c * turned[k, p]) - (s * turned[k, q]), (s * turned[k, p]) + (c * turned[k, q]));
        }
    }
}
