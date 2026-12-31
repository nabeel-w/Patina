using System.Numerics;
using Patina.Geometry;
using PicoGK;
using Xunit;

namespace Patina.Preview.Tests;

/// <summary>
/// Areas in the image are compared with exact ones: pixels × (mm per pixel)². The 1% allows for pixels on an outline,
/// which are a blend of two colours.
/// </summary>
public sealed class PreviewRendererTests : IDisposable
{
    private readonly string _folder = Directory.CreateTempSubdirectory("patina-test-").FullName;

    public void Dispose() => Directory.Delete(_folder, recursive: true);

    // A 40 × 20 × 10 mm block, away from the origin.
    private static readonly Vector3 Min = new(100, 50, -5);
    private static readonly Vector3 Max = new(140, 70, 5);

    public static TheoryData<string, double> Sides => new()
    {
        { nameof(View.Front), 40 * 10 }, { nameof(View.Back), 40 * 10 },
        { nameof(View.Left), 20 * 10 }, { nameof(View.Right), 20 * 10 },
        { nameof(View.Top), 40 * 20 }, { nameof(View.Bottom), 40 * 20 },
    };

    [Theory]
    [MemberData(nameof(Sides))]
    public void Draws_a_block_at_the_right_size_from_each_side(string side, double areaMm2)
    {
        var view = (View)typeof(View).GetField(side)!.GetValue(null)!;

        var (image, picture) = Render(Block(Min, Max), new() { View = view });

        Near(areaMm2, picture.Count(it => it != Picture.Background) * Square(image.MmPerPixel));
        Assert.Equal((800, 600), (picture.Width, picture.Height));
    }

    // A small block sits at one corner of a flat one, so each view shows it in a different place.
    [Theory]
    [InlineData(0, false)] // front: X runs right
    [InlineData(180, true)] // back: X runs left
    [InlineData(90, false)] // right: Y runs right
    [InlineData(270, true)] // left: Y runs left
    public void Side_views_are_the_right_way_round(double azimuth, bool left)
    {
        Vector3[] part = [.. Block(new(0, 0, 0), new(40, 40, 10)), .. Block(new(30, 30, 10), new(40, 40, 40))];

        var (_, picture) = Render(part, new() { View = new(azimuth, 0) });

        Assert.NotEqual(Picture.Background, picture[left ? 230 : 570, 200]);
        Assert.Equal(Picture.Background, picture[left ? 570 : 230, 200]);
    }

    [Fact]
    public void Looking_down_shows_X_to_the_right_and_Y_upwards()
    {
        Vector3[] part = [.. Block(new(0, 0, 0), new(40, 10, 10)), .. Block(new(30, 10, 0), new(40, 40, 10))];

        var (_, picture) = Render(part, new() { View = View.Top });

        Assert.NotEqual(Picture.Background, picture[570, 100]);
        Assert.Equal(Picture.Background, picture[230, 100]);
        Assert.NotEqual(Picture.Background, picture[230, 520]);
    }

    // A 40 mm cube with a 20 mm cube-shaped hole inside. Cut through the middle, the solid is 40² - 20² = 1200 mm².
    [Theory]
    [InlineData(Axis.X, 90, 0)]
    [InlineData(Axis.X, 270, 0)]
    [InlineData(Axis.Y, 0, 0)]
    [InlineData(Axis.Y, 180, 0)]
    [InlineData(Axis.Z, 0, 90)]
    [InlineData(Axis.Z, 0, -90)]
    public void A_cut_shows_solid_material_and_the_hole_inside(Axis axis, double azimuth, double elevation)
    {
        // A larger image, because the hole doubles the length of outline that is left out of the count.
        var (image, picture) = Render(HollowCube, new()
        {
            View = new(azimuth, elevation),
            Section = new(axis, 0),
            WidthPx = 1200,
            HeightPx = 1200,
        });

        Near(1200, picture.Count(it => it == Picture.Cut) * Square(image.MmPerPixel));
        Assert.NotEqual(Picture.Cut, picture.Centre);
        Assert.NotEqual(Picture.Background, picture.Centre);
    }

    // Seen at 60° from straight on, the same cut looks half as wide.
    [Fact]
    public void A_cut_can_be_seen_at_an_angle()
    {
        var (image, picture) = Render(Block(new(-20), new(20)), new() { View = new(60, 0), Section = new(Axis.Y, 0) });

        Near(1600 * 0.5, picture.Count(it => it == Picture.Cut) * Square(image.MmPerPixel));
    }

    [Fact]
    public void A_whole_part_shows_no_cut_material()
    {
        var (_, picture) = Render(HollowCube, new());

        Assert.Equal(0, picture.Count(it => it == Picture.Cut));
    }

    // Where the cut meets a flat face, rounding must not leave a mix of the two.
    [Fact]
    public void A_cut_level_with_a_face_is_even()
    {
        Vector3[] part = [.. Block(new(0, 0, 0), new(40, 40, 10)), .. Block(new(0, 0, 10.0001f), new(10, 10, 40))];

        var (image, picture) = Render(part, new() { View = View.Top, Section = new(Axis.Z, 10) });

        Near(1600, picture.Count(it => it == Picture.Cut) * Square(image.MmPerPixel));
    }

    // Real voxels. A sphere's outline is πr², and a cut at height h is a circle of π(r² - h²).
    [Fact]
    public void Draws_a_real_PicoGK_part()
    {
        var stl = Path.Combine(_folder, "sphere.stl");
        using (var library = KernelLibrary.Open(0.5f))
            Voxels.voxSphere(library, new Vector3(5, 0, 0), 10f).mshAsMesh().SaveToStlFile(stl);

        var whole = PreviewRenderer.Render(stl, new() { View = View.Top });
        var cut = PreviewRenderer.Render(stl, new() { View = View.Top, Section = new(Axis.Z, 6) });

        Near(Math.PI * 100, new Picture(whole.Png).Count(it => it != Picture.Background) * Square(whole.MmPerPixel));
        Near(Math.PI * 64, new Picture(cut.Png).Count(it => it == Picture.Cut) * Square(cut.MmPerPixel), 0.02);
    }

    [Fact]
    public void A_failed_area_is_marked_and_reported_as_visible()
    {
        var (image, picture) = Render(Block(new(-20), new(20)), new()
        {
            View = View.Front,
            Highlights = [new(new(0, -20, 0), 5)],
        });

        Assert.Equal([true], image.HighlightsVisible);
        Assert.True(picture.Count(it => it == Picture.Failed) > 1000);
        // Striped, so that the mark doesn't depend on colour.
        var middle = Enumerable.Range(385, 30).Select(x => picture[x, 300]).ToList();
        Assert.Contains(Picture.Failed, middle);
        Assert.Contains(Picture.Background, middle);
    }

    // Far smaller than a pixel, and placed so that it falls between the points that are drawn.
    [Theory]
    [InlineData(0, 0)]
    [InlineData(0.031, 0.017)]
    [InlineData(-7.77, 3.33)]
    public void A_tiny_failed_area_in_plain_view_is_visible(float x, float z)
    {
        var (image, picture) = Render(Block(new(-20), new(20)), new()
        {
            View = View.Front,
            Highlights = [new(new(x, -20, z), 1e-4)],
        });

        Assert.Equal([true], image.HighlightsVisible);
        Assert.True(picture.Count(it => it == Picture.Failed) > 50);
    }

    // At this corner the usual place for the cross, up and to the right of the ring, is outside the picture.
    [Fact]
    public void The_cross_stays_inside_the_picture()
    {
        var (_, picture) = Render(Block(new(-20), new(20)), new()
        {
            View = View.Front,
            WidthPx = 600,
            HeightPx = 600,
            Highlights = [new(new(20, 0, 20), 3)],
        });

        // The middle and both ends of each arm of a cross centred 9 pixels from the top and right.
        Assert.All([(591, 9), (587, 5), (595, 13), (594, 5), (587, 12)],
            it => Assert.Equal(Picture.Failed, picture[it.Item1, it.Item2]));
    }

    // Windows refuses to delete a file that is open, unless whoever opened it allowed that.
    [Fact]
    public void Reading_a_part_does_not_stop_a_new_build_replacing_it()
    {
        var stl = Stl(Block(Min, Max));
        using var reading = StlFile.Open(stl);

        File.Delete(stl);
        File.Move(Stl(Block(Min, Max)), stl);

        Assert.True(File.Exists(stl));
    }

    [Fact]
    public void A_hidden_area_is_reported_until_a_cut_shows_it()
    {
        var options = new PreviewOptions { View = View.Front, Highlights = [new(Vector3.Zero, 5)] };
        var solid = Block(new(-20), new(20));

        var (hidden, picture) = Render(solid, options);
        var (shown, _) = Render(solid, options with { Section = new(Axis.Y, 0) });

        Assert.Equal([false], hidden.HighlightsVisible);
        Assert.NotEqual(Picture.Failed, picture.Centre);
        Assert.True(picture.Count(it => it == Picture.Failed) > 50, "The ring should still be drawn.");
        Assert.Equal([true], shown.HighlightsVisible);
    }

    [Fact]
    public void A_mark_outside_the_picture_is_ignored()
    {
        var (image, _) = Render(Block(Min, Max), new() { Highlights = [new(new(1e6f), 1), new(new(-1e30f), 1e-3)] });

        Assert.Equal([false, false], image.HighlightsVisible);
    }

    [Fact]
    public void Explains_a_cut_that_cannot_be_drawn()
    {
        Refused("runs from 100 to 140 mm", new() { Section = new(Axis.X, 99) });
        Refused("misses the part", new() { Section = new(Axis.X, 140) });
        Refused("misses the part", new() { Section = new(Axis.X, double.NaN) });
        Refused("edge-on", new() { View = View.Front, Section = new(Axis.Z, 0) });
    }

    [Fact]
    public void Refuses_options_that_make_no_sense()
    {
        Refused("pixels", new() { WidthPx = 0 });
        Refused("pixels", new() { HeightPx = 100_000 });
        Refused("elevation", new() { View = new(0, 91) });
        Refused("elevation", new() { View = new(0, double.NaN) });
        Refused("azimuth", new() { View = new(double.PositiveInfinity, 0) });
        Refused("radius", new() { Highlights = [new(Vector3.Zero, 0)] });
        Refused("radius", new() { Highlights = [new(new(float.NaN), 1)] });
        Refused("highlighted at once", new() { Highlights = [.. Enumerable.Repeat(new Highlight(Min, 1), 101)] });
    }

    [Fact]
    public void Explains_a_file_that_cannot_be_drawn()
    {
        Contains("can't be read", () => PreviewRenderer.Render(Path.Combine(_folder, "missing.stl"), new()));
        Contains("can't be read", () => PreviewRenderer.Render(Write([1, 2, 3]), new()));
        Contains("empty", () => PreviewRenderer.Render(Stl([]), new()));

        var file = File.ReadAllBytes(Stl(Block(Min, Max)));
        Contains("not a complete", () => PreviewRenderer.Render(Write(file[..^1]), new()));
        BitConverter.TryWriteBytes(file.AsSpan(84 + 12), float.NaN);
        Contains("invalid positions", () => PreviewRenderer.Render(Write(file), new()));
    }

    private static Vector3[] HollowCube => [.. Block(new(-20), new(20)), .. Block(new(-10), new(10)).Reverse()];

    /// <summary>A closed block. Its triangles run anticlockwise seen from outside. Reversing them makes a hole.</summary>
    private static Vector3[] Block(Vector3 min, Vector3 max)
    {
        var corners = new List<Vector3>();
        for (var axis = 0; axis < 3; axis++)
        {
            var (across, up) = ((axis + 1) % 3, (axis + 2) % 3);
            foreach (var far in new[] { false, true })
            {
                Vector3 At(bool a, bool b)
                {
                    var point = far ? max : min;
                    point[across] = a ? max[across] : min[across];
                    point[up] = b ? max[up] : min[up];
                    return point;
                }
                Vector3[] face = [At(false, false), At(true, false), At(true, true), At(false, false), At(true, true), At(false, true)];
                corners.AddRange(far ? face : face.Reverse());
            }
        }
        return [.. corners];
    }

    private (PreviewImage Image, Picture Picture) Render(Vector3[] corners, PreviewOptions options)
    {
        var image = PreviewRenderer.Render(Stl(corners), options);
        return (image, new Picture(image.Png));
    }

    private string Stl(Vector3[] corners)
    {
        using var stream = new MemoryStream();
        using var writer = new BinaryWriter(stream);
        writer.Write(new byte[80]);
        writer.Write((uint)corners.Length / 3);
        foreach (var triangle in corners.Chunk(3))
        {
            foreach (var point in triangle.Prepend(Vector3.Zero))
            {
                writer.Write(point.X);
                writer.Write(point.Y);
                writer.Write(point.Z);
            }
            writer.Write((ushort)0);
        }
        return Write(stream.ToArray());
    }

    private string Write(byte[] bytes)
    {
        var path = Path.Combine(_folder, $"{Guid.NewGuid():N}.stl");
        File.WriteAllBytes(path, bytes);
        return path;
    }

    private void Refused(string reason, PreviewOptions options) =>
        Contains(reason, () => PreviewRenderer.Render(Stl(Block(Min, Max)), options));

    private static void Contains(string reason, Action action) =>
        Assert.Contains(reason, Assert.Throws<PreviewException>(action).Message);

    private static void Near(double expected, double actual, double tolerance = 0.01) =>
        Assert.InRange(actual, expected * (1 - tolerance), expected * (1 + tolerance));

    private static double Square(double value) => value * value;
}
