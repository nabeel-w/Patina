namespace Patina.Solver.Tests;

/// <summary>
/// A second way to find the heat that the walls of one repeat take from a flow, to compare <see cref="FlowHeat"/> with where no answer is
/// published. It solves the steady temperature directly, by finite differences, with each wall where the shape itself crosses zero between two
/// voxels (Shortley and Weller, J. Appl. Phys. 9, 334, 1938). It shares only the flow with <see cref="FlowHeat"/>. Never shipped.
/// </summary>
internal static class HeatReference
{
    private static readonly (int X, int Y, int Z)[] Axes = [(1, 0, 0), (0, 1, 0), (0, 0, 1)];

    /// <summary>The heat that the walls of one piece take for each degree, divided by the fluid's conductivity, in voxels, as <see cref="FlowHeatSolution.ConductanceMm"/> for voxels of 1 mm.</summary>
    /// <param name="piece">Made from <paramref name="shape"/>, with voxels of 1 mm.</param>
    /// <param name="shape">Above 0 in the fluid, at a point given in voxels, as for <see cref="FlowCases.Piece"/>.</param>
    /// <param name="velocities">From <see cref="FlowSolution.Velocities"/>.</param>
    /// <param name="pecletPerVoxel">As for <see cref="FlowHeat.Solve"/>.</param>
    public static double Conductance(FlowPiece piece, Func<double, double, double, double> shape, float[] velocities, double pecletPerVoxel, WallHeat wall)
    {
        var system = new Differences(piece, shape, velocities, pecletPerVoxel);
        return wall == WallHeat.SameHeat ? system.SameHeat() : system.SameTemperature();
    }

    private sealed class Differences
    {
        private readonly int _open, _countX;
        private readonly double[] _diagonal, _along;
        private readonly int[] _plane;

        // For each voxel, six neighbours: which, how much it counts, and whether it is across the upstream (+1) or downstream (−1) end.
        private readonly int[] _next;
        private readonly double[] _weight;
        private readonly sbyte[] _crossing;

        // The same for the slope along x, to find the heat that the fluid carries along.
        private readonly double[] _slopeHere, _slope;

        // Added to every diagonal, while the lowest value is looked for.
        private double _shift;

        public Differences(FlowPiece piece, Func<double, double, double, double> shape, float[] velocities, double pecletPerVoxel)
        {
            _countX = piece.CountX;
            var depths = piece.Depths;
            var numbers = new int[depths.Length];
            for (var at = 0; at < depths.Length; at++)
                numbers[at] = depths[at] > 0 ? _open++ : -1;
            var mean = 0.0;
            for (var i = 0; i < _open; i++)
                mean += velocities[3 * i];
            var scale = pecletPerVoxel / (mean / _open); // With heat spreading at 1 voxel² for each unit of time.
            (_diagonal, _along, _plane) = (new double[_open], new double[_open], new int[_open]);
            (_next, _weight, _crossing) = (new int[6 * _open], new double[6 * _open], new sbyte[6 * _open]);
            (_slopeHere, _slope) = (new double[_open], new double[2 * _open]);

            for (var z = 0; z < piece.CountZ; z++)
                for (var y = 0; y < piece.CountY; y++)
                    for (var x = 0; x < piece.CountX; x++)
                    {
                        var number = numbers[x + (piece.CountX * (y + (piece.CountY * z)))];
                        if (number < 0)
                            continue;
                        _plane[number] = x;
                        _along[number] = velocities[3 * number] * scale;
                        for (var axis = 0; axis < 3; axis++)
                        {
                            var speed = velocities[(3 * number) + axis] * scale;
                            var (low, lowAt, lowCrossing) = Side(x, y, z, axis, -1);
                            var (high, highAt, highCrossing) = Side(x, y, z, axis, 1);
                            var both = low + high;
                            // Spreading, then the flow, each to second order on the uneven spacing.
                            var lowWeight = (-2 / (low * both)) - (speed * high / (low * both));
                            var highWeight = (-2 / (high * both)) + (speed * low / (high * both));
                            _diagonal[number] += (2 / (low * high)) + (speed * (high - low) / (low * high));
                            var slot = (6 * number) + (2 * axis);
                            (_next[slot], _weight[slot], _crossing[slot]) = (lowAt, lowAt < 0 ? 0 : lowWeight, lowCrossing);
                            (_next[slot + 1], _weight[slot + 1], _crossing[slot + 1]) = (highAt, highAt < 0 ? 0 : highWeight, highCrossing);
                            if (axis == 0)
                            {
                                _slopeHere[number] = (high - low) / (low * high);
                                (_slope[2 * number], _slope[(2 * number) + 1]) = (lowAt < 0 ? 0 : -high / (low * both), highAt < 0 ? 0 : low / (high * both));
                            }
                        }
                    }

            // How far the next voxel or the wall is, along one axis and one way.
            (double Distance, int Number, sbyte Crossing) Side(int x, int y, int z, int axis, int way)
            {
                var (a, b, c) = (x + (way * Axes[axis].X), y + (way * Axes[axis].Y), z + (way * Axes[axis].Z));
                var crossing = a < 0 ? (sbyte)1 : a >= piece.CountX ? (sbyte)-1 : (sbyte)0;
                var (i, j, k) = (FlowPiece.Next(a, piece.CountX, true), FlowPiece.Next(b, piece.CountY, piece.RepeatsAcross), FlowPiece.Next(c, piece.CountZ, piece.RepeatsAcross));
                var other = i < 0 || j < 0 || k < 0 ? -1 : numbers[i + (piece.CountX * (j + (piece.CountY * k)))];
                if (other >= 0)
                    return (1, other, crossing);
                if (i < 0 || j < 0 || k < 0)
                    return (0.5, -1, 0); // The side of the box, halfway, as the flow has it.
                // Where the shape crosses zero, found by halving.
                var (inside, outside) = (0.0, 1.0);
                if (shape(x + 0.5 + (way * Axes[axis].X), y + 0.5 + (way * Axes[axis].Y), z + 0.5 + (way * Axes[axis].Z)) > 0)
                    return (0.5, -1, 0); // A voxel that doesn't count as open, though its middle is: there is no flow there.
                for (var step = 0; step < 50; step++)
                {
                    var middle = (inside + outside) / 2;
                    if (shape(x + 0.5 + (way * middle * Axes[axis].X), y + 0.5 + (way * middle * Axes[axis].Y), z + 0.5 + (way * middle * Axes[axis].Z)) > 0)
                        inside = middle;
                    else
                        outside = middle;
                }
                return (Math.Max(1e-3, (inside + outside) / 2), -1, 0);
            }
        }

        /// <summary>With heat made all along in the fluid, as the flow carries it, and the walls at 0.</summary>
        public double SameHeat()
        {
            _shift = 0;
            var made = new double[_open];
            for (var i = 0; i < _open; i++)
                made[i] = -_along[i];
            var temperature = Solve(1, made, new double[_open]);
            return made.Sum() / Mixed(temperature);
        }

        /// <summary>With no heat made, the walls at 0, and the temperature falling by the same factor along each piece.</summary>
        public double SameTemperature()
        {
            // The lowest value of the differences falls as the factor grows, and the right factor is where it is zero. With no fall every value is
            // above zero, so the lowest is the one nearest zero. After that the values are shifted up by four times that, so that the lowest stays
            // the one nearest zero as it goes through it, and the factor grows in small steps.
            _shift = 0;
            var (first, vector, _) = Lowest(0, Ones());
            _shift = 4 * first;
            var (low, lowValue) = (0.0, first);
            var (high, highValue) = (1e-3, 0.0);
            while (true)
            {
                var (value, found, positive) = Lowest(high, vector);
                // Only the lowest shape is above zero everywhere. Past about the shift, another one can be nearer zero.
                if (!positive || value < -_shift / 2)
                {
                    high = (low + high) / 2;
                    continue;
                }
                vector = found;
                if (value <= 0)
                {
                    highValue = value;
                    break;
                }
                (low, lowValue, high) = (high, value, high * 1.5);
            }
            var moved = 0;
            for (var round = 0; round < 100 && high - low > 1e-8 * high; round++)
            {
                var guess = ((low * highValue) - (high * lowValue)) / (highValue - lowValue);
                var (value, found, _) = Lowest(guess, vector);
                vector = found;
                if (value > 0)
                {
                    (low, lowValue) = (guess, value);
                    if (moved == 1)
                        highValue /= 2; // Illinois, so that one end doesn't stay where it is.
                    moved = 1;
                }
                else
                {
                    (high, highValue) = (guess, value);
                    if (moved == -1)
                        lowValue /= 2;
                    moved = -1;
                }
                if (Math.Abs(value) <= 1e-8 * first)
                    (low, high) = (guess, guess);
            }
            var fall = Math.Exp((low + high) / 2);
            var (_, shapeFound, _) = Lowest(Math.Log(fall), vector);

            // What the walls take is what the fluid carries into the piece less what it carries out, and that falls by the same factor.
            var (carried, mixed) = (new double[_countX], new double[_countX]);
            var flowing = new double[_countX];
            for (var i = 0; i < _open; i++)
            {
                var slope = _slopeHere[i] * shapeFound[i];
                for (var side = 0; side < 2; side++)
                    if (_next[(6 * i) + side] >= 0)
                        slope += _slope[(2 * i) + side] * shapeFound[_next[(6 * i) + side]] * Factor(fall, _crossing[(6 * i) + side]);
                carried[_plane[i]] += (_along[i] * shapeFound[i]) - slope;
                mixed[_plane[i]] += _along[i] * shapeFound[i];
                flowing[_plane[i]] += _along[i];
            }
            var (ratio, falling) = (0.0, 0.0);
            var perVoxel = Math.Log(fall) / _countX;
            for (var x = 0; x < _countX; x++)
            {
                ratio += carried[x] / (mixed[x] / flowing[x]) / _countX;
                falling += Math.Exp(-perVoxel * (x + 0.5)) / _countX;
            }
            return ratio * (1 - (1 / fall)) / falling;
        }

        private double[] Ones() => [.. Enumerable.Repeat(1.0, _open)];

        /// <summary>The lowest value of the differences for a fall of e^<paramref name="logFall"/> along a piece, and its shape, by inverse iteration.</summary>
        private (double Value, double[] Shape, bool Positive) Lowest(double logFall, double[] start)
        {
            var fall = Math.Exp(logFall);
            var vector = Normalised(start);
            var value = double.NaN;
            var guess = new double[_open];
            for (var round = 0; round < 200; round++)
            {
                var next = Solve(fall, vector, guess);
                var last = value;
                value = Dot(next, vector) / Dot(next, next);
                guess = [.. next.Select(it => it * value)];
                vector = Normalised(next);
                if (Math.Abs(value - last) <= 1e-9 * Math.Max(_shift / 2, Math.Abs(value)))
                    break;
            }
            if (vector.Sum() < 0)
                vector = [.. vector.Select(it => -it)];
            return (value - _shift, vector, vector.Min() >= -1e-6 * vector.Max());
        }

        private static double[] Normalised(double[] vector)
        {
            var length = Math.Sqrt(Dot(vector, vector));
            return [.. vector.Select(it => it / length)];
        }

        private static double Dot(double[] a, double[] b)
        {
            var sum = 0.0;
            for (var i = 0; i < a.Length; i++)
                sum += a[i] * b[i];
            return sum;
        }

        private static double Factor(double fall, sbyte crossing) => crossing > 0 ? fall : crossing < 0 ? 1 / fall : 1;

        private double Mixed(double[] temperature)
        {
            var (carried, flowing) = (new double[_countX], new double[_countX]);
            for (var i = 0; i < _open; i++)
            {
                carried[_plane[i]] += _along[i] * temperature[i];
                flowing[_plane[i]] += _along[i];
            }
            var mixed = 0.0;
            for (var x = 0; x < _countX; x++)
                mixed += carried[x] / flowing[x] / _countX;
            return mixed;
        }

        private void Multiply(double fall, double[] from, double[] into) =>
            Parallel.For(0, _open, i =>
            {
                var sum = (_diagonal[i] + _shift) * from[i];
                for (var slot = 6 * i; slot < (6 * i) + 6; slot++)
                    if (_next[slot] >= 0)
                        sum += _weight[slot] * from[_next[slot]] * Factor(fall, _crossing[slot]);
                into[i] = sum;
            });

        /// <summary>BiCGSTAB (van der Vorst, 1992) with the diagonal as preconditioner.</summary>
        private double[] Solve(double fall, double[] right, double[] guess)
        {
            var n = _open;
            var x = (double[])guess.Clone();
            var (r, v, p, s, t, y, z) = (new double[n], new double[n], new double[n], new double[n], new double[n], new double[n], new double[n]);
            Multiply(fall, x, r);
            for (var i = 0; i < n; i++)
                r[i] = right[i] - r[i];
            var shadow = (double[])r.Clone();
            var size = Math.Sqrt(Dot(right, right));
            var (rho, alpha, omega) = (1.0, 1.0, 1.0);
            for (var round = 0; round < 20_000; round++)
            {
                if (Math.Sqrt(Dot(r, r)) <= 1e-10 * size)
                    return x;
                var rhoNext = Dot(shadow, r);
                if (Math.Abs(rhoNext) < 1e-12 * Dot(r, r) || !double.IsFinite(omega) || omega == 0)
                {
                    // It broke down: start again from here.
                    shadow = (double[])r.Clone();
                    Array.Clear(p);
                    Array.Clear(v);
                    (rho, alpha, omega) = (1.0, 1.0, 1.0);
                    rhoNext = Dot(shadow, r);
                }
                var beta = rhoNext / rho * (alpha / omega);
                rho = rhoNext;
                for (var i = 0; i < n; i++)
                    p[i] = r[i] + (beta * (p[i] - (omega * v[i])));
                for (var i = 0; i < n; i++)
                    y[i] = p[i] / (_diagonal[i] + _shift);
                Multiply(fall, y, v);
                alpha = rho / Dot(shadow, v);
                if (!double.IsFinite(alpha))
                {
                    omega = 0; // Starts again at the next round.
                    continue;
                }
                for (var i = 0; i < n; i++)
                    s[i] = r[i] - (alpha * v[i]);
                if (Math.Sqrt(Dot(s, s)) <= 1e-10 * size)
                {
                    for (var i = 0; i < n; i++)
                        x[i] += alpha * y[i];
                    return x;
                }
                for (var i = 0; i < n; i++)
                    z[i] = s[i] / (_diagonal[i] + _shift);
                Multiply(fall, z, t);
                omega = Dot(t, s) / Dot(t, t);
                for (var i = 0; i < n; i++)
                {
                    x[i] += (alpha * y[i]) + (omega * z[i]);
                    r[i] = s[i] - (omega * t[i]);
                }
            }
            throw new InvalidOperationException($"The differences didn't settle: {Math.Sqrt(Dot(r, r)) / size:E2} is left.");
        }
    }
}
