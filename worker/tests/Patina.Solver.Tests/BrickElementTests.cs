using Xunit;

namespace Patina.Solver.Tests;

public class BrickElementTests
{
    private static readonly BrickElement Brick = new(0.3);

    public static TheoryData<string, Func<double, double, double, Triple>> StiffMovements => new()
    {
        { "along x", (_, _, _) => new(1, 0, 0) },
        { "along y", (_, _, _) => new(0, 1, 0) },
        { "along z", (_, _, _) => new(0, 0, 1) },
        { "about x", (_, y, z) => new(0, -z, y) },
        { "about y", (x, _, z) => new(z, 0, -x) },
        { "about z", (x, y, _) => new(-y, x, 0) },
    };

    [Theory]
    [MemberData(nameof(StiffMovements), DisableDiscoveryEnumeration = true)]
    public void Moving_or_turning_a_brick_whole_takes_no_force(string name, Func<double, double, double, Triple> movement)
    {
        Assert.All(Force(movement), force => Assert.True(Math.Abs(force) < 1e-14, name));
    }

    [Fact]
    public void Its_stiffness_is_symmetric_and_the_same_on_the_whole_diagonal()
    {
        // The solver relies on both.
        for (var i = 0; i < 24; i++)
        {
            Assert.Equal(Brick.Stiffness[0], Brick.Stiffness[i * 25], 1e-14);
            for (var j = 0; j < 24; j++)
                Assert.Equal(Brick.Stiffness[i * 24 + j], Brick.Stiffness[j * 24 + i]);
        }
    }

    [Fact]
    public void Bending_one_brick_takes_the_energy_that_beam_theory_gives()
    {
        // Pure bending about z in plane stress: ux = xy, uy = −x²/2 − ν y²/2, uz = −ν y z. The corners can't show the squares,
        // which the extra shapes add. Energy of a unit cube with E = 1 is ½ ∫ y² = 1/24. A plain brick needs 1.6 times that.
        // The cube also has to bend sideways, as a real bar does, or the strain along z is held back.
        var movement = Corners((x, y, z) => new(x * y, (-x * x - 0.3 * y * y + 0.3 * z * z) / 2, -0.3 * y * z));
        var energy = movement.Zip(Force(movement), (a, b) => a * b).Sum() / 2;
        Assert.Equal(1.0 / 24, energy, 1e-12);
    }

    private static double[] Corners(Func<double, double, double, Triple> movement) =>
    [
        .. Enumerable.Range(0, 8).SelectMany(i =>
        {
            var (x, y, z) = movement((i & 1) - 0.5, (i >> 1 & 1) - 0.5, (i >> 2) - 0.5);
            return new[] { x, y, z };
        }),
    ];

    private static double[] Force(Func<double, double, double, Triple> movement) => Force(Corners(movement));

    private static double[] Force(double[] movement) =>
        [.. Enumerable.Range(0, 24).Select(i => Enumerable.Range(0, 24).Sum(j => Brick.Stiffness[i * 24 + j] * movement[j]))];
}
