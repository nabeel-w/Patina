namespace Patina.Checks;

/// <summary>
/// How much less heat two fluids exchange because some of it runs back along the wall between them (#76). There is a formula only
/// for two flows that are nearly equal, so this solves the energy balances of both fluids and the wall instead.
/// </summary>
/// <remarks>
/// The balances are equations 1 to 3 of Jiang and others, Thermal Science 23 (2019), pages 1969 to 1979, without heat from outside,
/// and with no heat through the ends of the wall (equations 11 and 12). Kroeger set them up in Advances in Cryogenic Engineering 12
/// (1967), page 363. The wall has one temperature through its thickness, with half of its resistance on each side.
/// </remarks>
public static class WallConduction
{
    // The grid's own error is in both answers that are compared, so it mostly cancels.
    private const int Slices = 400;

    // A wall that carries this many times more along it than the fluids bring has one temperature, to within about 0.01%. A better
    // conductor would change nothing, but leave only rounding.
    private const double OneTemperature = 1e3;

    // The wall and both fluids in each slice, which touch only the slices beside it.
    private const int Each = 3, Reach = 4;

    /// <summary>The heat with conduction along the wall ÷ the heat without it.</summary>
    /// <param name="firstUnits">Conductance between the first fluid and the middle of the wall ÷ that fluid's capacity rate.</param>
    /// <param name="secondUnits">The same for the second fluid.</param>
    /// <param name="secondRate">The second fluid's capacity rate ÷ the first one's.</param>
    /// <param name="alongWall">k A / L of the wall ÷ the first fluid's capacity rate.</param>
    public static double Share(double firstUnits, double secondUnits, double secondRate, double alongWall, FlowDirection direction)
    {
        // A fluid brings at most what its flow carries, however well it touches the wall.
        alongWall = Math.Min(alongWall, OneTemperature * (1 - Math.Exp(-firstUnits) + (secondRate * (1 - Math.Exp(-secondUnits)))));
        var without = Exchanged(firstUnits, secondUnits, secondRate, 0, direction);
        var share = without > 0 ? Exchanged(firstUnits, secondUnits, secondRate, alongWall, direction) / without : 1;
        return double.IsFinite(share) ? share : double.NaN;
    }

    /// <summary>The part of the way to the second fluid's inlet temperature that the first one gets.</summary>
    private static double Exchanged(double firstUnits, double secondUnits, double secondRate, double alongWall, FlowDirection direction)
    {
        // The first fluid enters at 1 and the second at 0. What each keeps of its difference to the wall over one slice:
        var (firstKeeps, secondKeeps) = (Math.Exp(-firstUnits / Slices), Math.Exp(-secondUnits / Slices));
        var beside = alongWall * Slices;
        var rows = new double[Slices * Each, (2 * Reach) + 1];
        var right = new double[Slices * Each];
        for (var i = 0; i < Slices; i++)
        {
            // Where the second fluid comes from: the next slice in counterflow.
            var from = direction == FlowDirection.Counterflow ? i + 1 : i - 1;
            var (first, wall, second) = (i * Each, (i * Each) + 1, (i * Each) + 2);
            // Each fluid leaves the slice at: wall + keeps × (its inlet − wall).
            Add(first, first, 1);
            Add(first, wall, firstKeeps - 1);
            if (i > 0)
                Add(first, first - Each, -firstKeeps);
            else
                right[first] = firstKeeps;
            Add(second, second, 1);
            Add(second, wall, secondKeeps - 1);
            if (from is >= 0 and < Slices)
                Add(second, (from * Each) + 2, -secondKeeps);
            // The wall gains nothing: what it takes from the first fluid, gives to the second, and passes on.
            Add(wall, wall, 1 - firstKeeps + (secondRate * (1 - secondKeeps)));
            if (i > 0)
                Add(wall, first - Each, firstKeeps - 1);
            else
                right[wall] = 1 - firstKeeps;
            if (from is >= 0 and < Slices)
                Add(wall, (from * Each) + 2, secondRate * (secondKeeps - 1));
            foreach (var next in new[] { i - 1, i + 1 })
            {
                if (next is < 0 or >= Slices)
                    continue;
                Add(wall, wall, beside);
                Add(wall, (next * Each) + 1, -beside);
            }
        }
        // Every row's middle weighs as much as the rest of it or more, so plain elimination is stable.
        for (var row = 0; row < right.Length; row++)
        {
            for (var below = row + 1; below <= Math.Min(row + Reach, right.Length - 1); below++)
            {
                var share = rows[below, row - below + Reach] / rows[row, Reach];
                if (share == 0)
                    continue;
                for (var column = row; column <= Math.Min(row + Reach, right.Length - 1); column++)
                    rows[below, column - below + Reach] -= share * rows[row, column - row + Reach];
                right[below] -= share * right[row];
            }
        }
        for (var row = right.Length - 1; row >= 0; row--)
        {
            for (var column = row + 1; column <= Math.Min(row + Reach, right.Length - 1); column++)
                right[row] -= rows[row, column - row + Reach] * right[column];
            right[row] /= rows[row, Reach];
        }
        return 1 - right[(Slices - 1) * Each];

        void Add(int row, int column, double value) => rows[row, column - row + Reach] += value;
    }
}
