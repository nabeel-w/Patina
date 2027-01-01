using System.Numerics;
using Xunit;

namespace Patina.Scan.Tests;

public class SurfaceTests
{
    [Fact]
    public void The_nearest_place_is_the_same_as_when_every_triangle_is_tried()
    {
        var corners = Shapes.Bracket(3);
        var surface = new Surface(corners);
        var random = new Random(1);
        for (var i = 0; i < 2000; i++)
        {
            var from = new Vector3(random.NextSingle() * 80 - 15, random.NextSingle() * 50 - 15, random.NextSingle() * 60 - 12);
            var facing = i % 2 == 0 ? default : Vector3.Normalize(new(random.NextSingle() - 0.5f, random.NextSingle() - 0.5f, random.NextSingle() - 0.5f));

            var (at, distance, triangle) = surface.Nearest(from, facing);

            // Every triangle alone, in a tree of its own.
            var expected = Enumerable.Range(0, surface.Count).Min(it => new Surface(corners[(3 * it)..(3 * it + 3)]).Nearest(from, facing).Distance);
            Assert.Equal(expected, distance, 1e-4f);
            Assert.Equal(distance, Vector3.Distance(from, at), 1e-4f);
            Assert.True(facing == default || Vector3.Dot(surface.Normal(triangle), facing) > 0.34);
        }
    }

    [Theory]
    [InlineData(0, 0, 5, 0, 0, 2, 3)]
    [InlineData(0, 0, 0.5, 0, 0, 2, 1.5)]
    [InlineData(9, 0, 0, 5, 0, 0, 4)]
    [InlineData(8, 7, 2, 5, 3, 2, 5)]
    public void The_nearest_place_on_a_box(float x, float y, float z, float toX, float toY, float toZ, float distance)
    {
        var found = new Surface(Shapes.Box(10, 6, 4)).Nearest(new(x, y, z));

        Assert.Equal((toX, toY, toZ, distance), (MathF.Round(found.At.X, 4), MathF.Round(found.At.Y, 4), MathF.Round(found.At.Z, 4), MathF.Round(found.Distance, 4)));
    }

    [Fact]
    public void Nothing_is_found_further_than_asked()
    {
        var surface = new Surface(Shapes.Box(10, 6, 4));

        Assert.Equal(-1, surface.Nearest(new(9, 0, 0), default, 3.9f).Triangle);
        Assert.NotEqual(-1, surface.Nearest(new(9, 0, 0), default, 4.1f).Triangle);
    }

    [Fact]
    public void Samples_lie_on_the_surface_and_are_spread_by_area()
    {
        var surface = new Surface(Shapes.Box(10, 6, 4));
        var points = surface.Sample(10_000);

        Assert.Equal(248, surface.AreaMm2, 1e-3);
        Assert.All(points, it => Assert.InRange(surface.Nearest(it.At).Distance, 0, 1e-4f));
        Assert.Equal(60.0 / 248, points.Count(it => it.Normal.Z > 0.9f) / 10_000.0, 0.001);
        Assert.InRange(points.Aggregate(Vector3.Zero, (sum, it) => sum + it.At).Length() / 10_000, 0, 0.05f);
    }

    [Fact]
    public void Triangles_in_one_place_and_without_an_area_do_no_harm()
    {
        Vector3[] corners = [.. Shapes.Box(10, 6, 4), .. Enumerable.Repeat(new Vector3(1, 1, 1), 3000), .. Enumerable.Repeat(Shapes.Box(10, 6, 4).Take(3), 1000).SelectMany(it => it)];

        Assert.Equal(4, new Surface(corners).Nearest(new(9, 0, 0)).Distance, 1e-4f);
    }

    [Fact]
    public void The_starting_directions_leave_no_wide_gap()
    {
        var all = Enumerable.Range(0, 600).Select(Alignment.Direction).ToArray();
        var random = new Random(3);
        for (var i = 0; i < 500; i++)
        {
            var any = Quaternion.Normalize(new(random.NextSingle() * 2 - 1, random.NextSingle() * 2 - 1, random.NextSingle() * 2 - 1, random.NextSingle() * 2 - 1));
            var nearest = 2 * MathF.Acos(MathF.Min(1, all.Max(it => MathF.Abs(Quaternion.Dot(it, any))))) * 180 / MathF.PI;
            Assert.InRange(nearest, 0, 40);
        }
    }
}
