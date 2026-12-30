namespace Patina.Geometry;

/// <summary>
/// The exact distance from every point of a box to the nearest one of some points, in voxels, after Felzenszwalb and Huttenlocher,
/// "Distance Transforms of Sampled Functions", 2012 (https://doi.org/10.4086/toc.2012.v008a019).
/// </summary>
internal static class Clearances
{
    /// <summary>Stands for "no point anywhere", and is larger than any distance squared in a box we make.</summary>
    public const float None = 1e12f;

    /// <param name="squares">0 at the points and <see cref="None"/> elsewhere. Then the distances, squared.</param>
    public static void Fill(float[] squares, int countX, int countY, int countZ, CancellationToken cancel)
    {
        var threads = new ParallelOptions { CancellationToken = cancel };
        var layer = countX * countY;
        Parallel.For(0, countZ, threads, () => new Line(Math.Max(countX, countY)), (z, _, line) =>
        {
            for (var y = 0; y < countY; y++)
                line.Run(squares, (z * layer) + (y * countX), 1, countX);
            for (var x = 0; x < countX; x++)
                line.Run(squares, (z * layer) + x, countX, countY);
            return line;
        }, _ => { });
        Parallel.For(0, countY, threads, () => new Line(countZ), (y, _, line) =>
        {
            for (var x = 0; x < countX; x++)
                line.Run(squares, (y * countX) + x, layer, countZ);
            return line;
        }, _ => { });
    }

    /// <summary>One line of points: the lowest of the parabolas that stand on them.</summary>
    private sealed class Line(int most)
    {
        private readonly float[] _values = new float[most];
        private readonly int[] _roots = new int[most];
        private readonly double[] _starts = new double[most + 1];

        public void Run(float[] squares, int start, int step, int count)
        {
            var last = -1;
            for (var i = 0; i < count; i++)
            {
                var value = _values[i] = squares[start + (i * step)];
                if (value >= None)
                    continue;
                var from = double.NegativeInfinity;
                while (last >= 0)
                {
                    var root = _roots[last];
                    from = (((double)value + ((double)i * i)) - ((double)_values[root] + ((double)root * root))) / (2.0 * (i - root));
                    if (from > _starts[last])
                        break;
                    last--;
                    from = double.NegativeInfinity;
                }
                last++;
                _roots[last] = i;
                _starts[last] = from;
            }
            if (last < 0)
                return;
            _starts[last + 1] = double.PositiveInfinity;
            for (int i = 0, at = 0; i < count; i++)
            {
                while (_starts[at + 1] < i)
                    at++;
                var away = i - _roots[at];
                squares[start + (i * step)] = _values[_roots[at]] + ((float)away * away);
            }
        }
    }
}
