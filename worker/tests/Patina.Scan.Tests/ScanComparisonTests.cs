using System.Numerics;
using Xunit;

namespace Patina.Scan.Tests;

/// <summary>Scans whose differences are known (row 64 in docs/decisions.md). Never raise a limit here.</summary>
public class ScanComparisonTests
{
    private const double SameMm = 0.02, PositionMm = 0.02, Share = 0.05, PlaceMm = 1;

    // As a scanner would give it: lying anywhere.
    public static TheoryData<int> Ways => [0, 1, 2, 3, 4, 5];

    private static (Quaternion Turn, Vector3 By) Way(int i)
    {
        var random = new Random(i);
        var turn = i == 0 ? Quaternion.Identity : Quaternion.Normalize(new(
            random.NextSingle() * 2 - 1, random.NextSingle() * 2 - 1, random.NextSingle() * 2 - 1, random.NextSingle() * 2 - 1));
        return (turn, new Vector3(random.NextSingle(), random.NextSingle(), random.NextSingle()) * 400 - new Vector3(200));
    }

    private static Comparison Compare(Vector3[] part, Vector3[] scan, int way = 3)
    {
        var (turn, by) = Way(way);
        return ScanComparison.Compare(part, Shapes.Moved(scan, turn, by), TestContext.Current.CancellationToken);
    }

    private static double Largest(Comparison it) => it.Outwards.Concat(it.Inwards).Select(place => Math.Abs(place.DifferenceMm)).DefaultIfEmpty(0).Max();

    private static void IsEverywhere(double limitMm, IEnumerable<float> field) =>
        Assert.InRange(field.Where(it => !float.IsNaN(it)).Max(MathF.Abs), 0, limitMm);

    [Theory]
    [MemberData(nameof(Ways))]
    public void The_part_itself_has_no_differences(int way)
    {
        var it = Compare(Shapes.Bracket(), Shapes.Bracket(0.7f), way);

        Assert.InRange(Largest(it), 0, SameMm);
        IsEverywhere(SameMm, it.Field);
        Assert.Equal([1, 1, 1], it.Within);
        Assert.Equal(1, it.Covered, 1e-6);
        Assert.Empty(it.Doubts);
    }

    [Theory]
    [MemberData(nameof(Ways))]
    public void Finds_the_position_through_noise(int way)
    {
        var (turn, by) = Way(way);
        var scan = new Surface(Shapes.Moved(Shapes.Bracket(0.5f, noiseMm: 0.05f), turn, by));

        var (best, _) = new Alignment(new Surface(Shapes.Bracket()), TestContext.Current.CancellationToken).Find(scan);

        // Where each true point of the part ends up, after it was moved away and laid back.
        var off = Shapes.Bracket(5).Max(it => Vector3.Distance(it, best.Pose.Apply(Vector3.Transform(it, turn) + by)));
        Assert.InRange(off, 0, PositionMm);
    }

    [Theory]
    [InlineData(0.2f)]
    [InlineData(-0.2f)]
    public void A_box_that_is_larger_on_every_side(float moreMm)
    {
        var it = Compare(Shapes.Box(50, 30, 20), Shapes.Box(50 + 2 * moreMm, 30 + 2 * moreMm, 20 + 2 * moreMm));

        Assert.All(it.Field, value => Assert.InRange(value / moreMm, 1 - Share, 1 + Share));
        Assert.InRange(it.MeanMm / moreMm, 1 - Share, 1 + Share);
        Assert.Equal(0, it.Within[0]);
        // A box looks the same when it is turned around.
        Assert.Contains("another position", Assert.Single(it.Doubts));
    }

    // Laying it over as well as possible must not hide either of them, or show them anywhere else.
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void A_bump_and_a_dent(bool underside)
    {
        var part = Shapes.Bracket();
        var it = Compare(part, Shapes.Bracket(0.25f, bumpMm: 0.5f, dentMm: 0.5f, underside: underside));

        Assert.InRange(it.Outwards[0].DifferenceMm / 0.5, 1 - Share, 1 + Share);
        Assert.InRange(Vector3.Distance(it.Outwards[0].AtMm, Shapes.BumpAt), 0, PlaceMm);
        Assert.InRange(it.Inwards[0].DifferenceMm / -0.5, 1 - Share, 1 + Share);
        Assert.InRange(Vector3.Distance(it.Inwards[0].AtMm, Shapes.DentAt), 0, PlaceMm);
        var surface = new Surface(part);
        IsEverywhere(SameMm, it.Field.Where((_, i) => Vector3.Distance(surface.MiddleOf(i), Shapes.BumpAt) > 3.5 && Vector3.Distance(surface.MiddleOf(i), Shapes.DentAt) > 3.5));
        Assert.Empty(it.Doubts);
    }

    [Fact]
    public void Says_what_the_scan_does_not_cover()
    {
        var part = Shapes.Bracket();
        var it = Compare(part, Shapes.Bracket(underside: false));

        var surface = new Surface(part);
        for (var i = 0; i < it.Field.Length; i++)
        {
            var isUnderneath = surface.Normal(i).Z < -0.99f && surface.MiddleOf(i).Z < 0.01f;
            // Beside the edge of what was scanned, the nearest scanned place is close enough to count.
            if (isUnderneath && surface.MiddleOf(i) is { X: > 1 and < 45, Y: > 1 and < 19 })
                Assert.True(float.IsNaN(it.Field[i]));
            else if (!isUnderneath)
                Assert.InRange(MathF.Abs(it.Field[i]), 0, SameMm);
        }
        var total = surface.AreaMm2;
        Assert.InRange(it.Covered, 1 - 46 * 20 / total, 1 - 44 * 18 / total);
    }

    // Never stretched: a part that shrank by 1% still shows it.
    [Fact]
    public void Shrinkage_stays_visible()
    {
        var it = Compare(Shapes.Bracket(), [.. Shapes.Bracket().Select(corner => corner * 0.99f)]);

        Assert.InRange(it.MeanMm, -0.2, -0.03);
        Assert.InRange(Largest(it), 0.1, 0.5);
    }

    [Fact]
    public void A_scan_that_is_inside_out_gives_the_same_answer()
    {
        var scan = Shapes.Bracket(0.25f, bumpMm: 0.5f);
        for (var i = 0; i < scan.Length; i += 3)
            (scan[i], scan[i + 1]) = (scan[i + 1], scan[i]);

        var it = Compare(Shapes.Bracket(), scan);

        Assert.InRange(it.Outwards[0].DifferenceMm / 0.5, 1 - Share, 1 + Share);
        Assert.Equal(1, it.Covered, 0.01);
    }

    // A wall 1 mm thick whose one side is 0.7 mm off. The other side is nearer, and must not be taken for it.
    [Fact]
    public void The_other_side_of_a_thin_wall_is_not_taken_for_this_one()
    {
        var scan = Shapes.Box(40, 25, 1);
        for (var i = 0; i < scan.Length; i++)
            scan[i] = scan[i] with { X = scan[i].X + 0.1f * scan[i].Y };
        var part = (Vector3[])scan.Clone();
        for (var i = 0; i < scan.Length; i++)
        {
            if (scan[i].Z > 0)
                scan[i].Z += 0.7f;
        }

        var it = Compare(part, scan, 0);

        // Halfway between, because it is laid over as well as possible.
        Assert.InRange(it.Outwards[0].DifferenceMm, 0.3, 0.75);
        Assert.InRange(it.MeanMm, 0.25, 0.45);
    }

    [Theory]
    [InlineData(1 / 25.4f, "inches")]
    [InlineData(0.001f, "metres")]
    [InlineData(0.1f, "cm")]
    [InlineData(1000, "µm")]
    [InlineData(5, "5 times larger")]
    public void Refuses_another_unit(float times, string expected)
    {
        var error = Assert.Throws<ScanException>(() => Compare(Shapes.Bracket(), [.. Shapes.Bracket().Select(it => it * times)], 0));

        Assert.Contains(expected, error.Message);
        Assert.Contains("needs mm", error.Message);
    }

    [Fact]
    public void Says_when_it_is_something_else()
    {
        var it = Compare(Shapes.Bracket(), Shapes.Box(60, 60, 60));

        Assert.Contains(it.Doubts, doubt => doubt.Contains("something else"));
    }

    [Fact]
    public void Gives_the_same_answer_every_time()
    {
        var (part, scan) = (Shapes.Bracket(), Shapes.Bracket(0.6f, bumpMm: 0.3f, noiseMm: 0.02f));
        var (first, second) = (Compare(part, scan), Compare(part, scan));

        Assert.Equal(first.Field, second.Field);
        Assert.Equal(first.Outwards, second.Outwards);
        Assert.Equal(first.MeanMm, second.MeanMm);
    }

    [Fact]
    public void Can_be_stopped()
    {
        using var stop = new CancellationTokenSource();
        stop.Cancel();

        Assert.ThrowsAny<OperationCanceledException>(() => ScanComparison.Compare(Shapes.Bracket(), Shapes.Bracket(), stop.Token));
    }
}
