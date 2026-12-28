using System.Numerics;
using Patina.Geometry;
using PicoGK;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>Finds holes in plates where the size and place of each is known exactly.</summary>
[Collection(typeof(UsesPicoGKDirectly))]
public sealed class HoleTests : IDisposable
{
    private readonly string _folder = Directory.CreateTempSubdirectory("patina-test-").FullName;

    public void Dispose() => Directory.Delete(_folder, recursive: true);

    // Not along any axis, and off the voxel grid.
    private static readonly Quaternion Tilt = Quaternion.CreateFromAxisAngle(Vector3.Normalize(new(1, 2, 0.5f)), 0.6f);
    private static readonly Vector3 Moved = new(0.13f, 0.07f, 0.21f);

    [Theory]
    [InlineData(0.5f, false, 5)]
    [InlineData(0.5f, true, 5)]
    [InlineData(0.25f, false, 5)]
    [InlineData(0.25f, true, 5)]
    public void Finds_each_hole_with_its_diameter_and_place(float voxel, bool tilted, float thickness)
    {
        Vector2[] places = [new(-8, -5), new(8, -5), new(-8, 5), new(8, 5)];
        using var part = Plate(voxel, thickness, p => places.Min(at => Vector2.Distance(p, at) - 2), tilted);

        var holes = part.FindRoundHoles(3, 5.5);

        Assert.Equal(4, holes.Count);
        foreach (var place in places)
        {
            var at = tilted ? Vector3.Transform(new Vector3(place, 0), Quaternion.Inverse(Tilt)) + Moved : new Vector3(place, 0);
            var hole = holes.MinBy(it => Vector3.Distance(it.CentreMm, at))!;
            Assert.InRange(Vector3.Distance(hole.CentreMm, at), 0, voxel);
            // The error that the check allows for, in docs/verification.md.
            Assert.InRange(hole.NarrowestMm, 4 - 0.15 * voxel, 4 + 0.15 * voxel);
            Assert.InRange(hole.WidestMm, 4 - 0.15 * voxel, 4 + 0.15 * voxel);
            Assert.InRange(hole.ClearMm, 3.8, 4.2);
            Assert.False(hole.IsSealed);
        }
    }

    public static TheoryData<string, Func<Vector2, float>?, Checks.Outcome> Shapes => new()
    {
        { "round", p => p.Length() - 2, Checks.Outcome.Pass },
        { "teardrop", p => Math.Min(p.Length() - 2, Math.Max((Math.Abs(p.X) + p.Y) * 0.70711f - 2, 1.41421f - p.Y)), Checks.Outcome.Pass },
        { "none", null, Checks.Outcome.Fail },
        { "too small", p => p.Length() - 1.6f, Checks.Outcome.Fail },
        { "too large", p => p.Length() - 2.5f, Checks.Outcome.Fail },
        { "slot", p => new Vector2(Math.Max(Math.Abs(p.X) - 2, 0), p.Y).Length() - 2, Checks.Outcome.Fail },
        { "open notch", p => new Vector2(p.X, p.Y - 9.5f).Length() - 2, Checks.Outcome.Fail },
        { "hexagon", p => Math.Max(Math.Abs(p.X) * 0.866025f + Math.Abs(p.Y) * 0.5f, Math.Abs(p.Y)) - 1.95f, Checks.Outcome.Inconclusive },
    };

    [Theory]
    [MemberData(nameof(Shapes))]
    public void Only_round_holes_of_the_right_size_pass(string name, Func<Vector2, float>? shape, Checks.Outcome expected)
    {
        foreach (var tilted in new[] { false, true })
        {
            using var part = Plate(0.25f, 5, shape ?? (_ => 100), tilted);
            Assert.True(expected == Check(part, 1).Outcome, $"{name}, tilted: {tilted}: {Check(part, 1).Explanation}");
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void A_blind_hole_a_rod_and_a_hole_into_a_sealed_space_never_pass(bool tilted)
    {
        using (var blind = Part(0.25f, p => Math.Max(Box(p, new(14, 9, 4)), -Math.Max(Round(p), -3 - p.Z)), tilted))
            Assert.Equal(Checks.Outcome.Fail, Check(blind, 1).Outcome);
        using (var rod = Part(0.25f, p => Math.Max(Round(p), Math.Abs(p.Z) - 8), tilted))
            Assert.Equal(Checks.Outcome.Fail, Check(rod, 1).Outcome);
        // Two rooms joined by a hole, with no way out.
        using var hidden = Part(0.25f, p => Math.Max(Box(p, new(10, 10, 12)), -Math.Min(Box(p with { Z = Math.Abs(p.Z) - 6 }, new(7, 7, 4)), Math.Max(Round(p), Math.Abs(p.Z) - 6))), tilted);
        Assert.Equal(Checks.Outcome.Inconclusive, Check(hidden, 1).Outcome);
    }

    // What stops a straight pin, although every part of the hole looks right.
    public static TheoryData<string, Func<Vector3, float>> Blocked => new()
    {
        { "a rib across, beside the middle", p => Math.Min(-Round(p), Math.Max(Math.Abs(p.X - 1) - 0.25f, Math.Abs(p.Z) - 0.5f)) },
        { "a thin pin out of the wall", p => Math.Min(-Round(p), Math.Max(new Vector2(p.Z, p.Y - 0.17f).Length() - 0.3f, 1 - p.X)) },
        { "a bend", p => 2 - new Vector2(p.X - 30 + MathF.Sqrt(900 - p.Z * p.Z), p.Y).Length() },
        { "a short neck", p => 2 - 0.15f * MathF.Exp(-(p.Z - 5) * (p.Z - 5) / 0.6f) - new Vector2(p.X, p.Y).Length() },
    };

    [Theory]
    [MemberData(nameof(Blocked))]
    public void A_hole_that_a_straight_pin_does_not_fit_through_never_passes(string what, Func<Vector3, float> cut)
    {
        // `cut` is how far a point is into the hole.
        using var part = Part(0.25f, p => Math.Max(Box(p, new(9, 9, 15)), cut(p)));

        Assert.True(Check(part, 1).Outcome != Checks.Outcome.Pass, $"{what}: {Check(part, 1).Explanation}");
    }

    [Fact]
    public void A_hole_past_a_sealed_space_still_counts_if_it_leads_outside()
    {
        // A tube through the middle of a sealed room.
        using var part = Part(0.25f, p => Math.Max(Math.Max(Box(p, new(9, 9, 9)), -Math.Max(Box(p, new(7, 7, 7)), 3.5f - new Vector2(p.X, p.Y).Length())), -Round(p)));

        Assert.NotEmpty(part.FindSealedVoids());
        Assert.Equal(Checks.Outcome.Pass, Check(part, 1).Outcome);
    }

    [Fact]
    public void A_hole_nearly_as_wide_as_its_tube_is_not_reported_as_missing()
    {
        using var part = Part(0.25f, p =>
        {
            var across = new Vector2(p.Y, p.Z).Length();
            return Math.Max(Math.Max(Math.Max(across - 2.4f, 1.2f - across), Math.Abs(p.X) - 12), -Round(p));
        });

        Assert.Equal(Checks.Outcome.Inconclusive, Check(part, 1).Outcome);
    }

    [Fact]
    public void A_countersink_does_not_change_the_hole_below_it()
    {
        using var part = Part(0.25f, p => Math.Max(Box(p, new(14, 9, 4)), -Math.Min(Round(p), (Round(p) - (p.Z - 2)) * 0.70711f)));

        Assert.Equal(Checks.Outcome.Pass, Check(part, 1).Outcome);
    }

    [Fact]
    public void One_hole_through_both_sides_of_a_box_is_not_certainly_two()
    {
        using var part = Part(0.25f, p => Math.Max(Math.Max(Box(p, new(10, 10, 10)), -Box(p, new(7, 12, 7))), -Round(p)));

        Assert.Equal(Checks.Outcome.Pass, Check(part, 1).Outcome);
        Assert.Equal(Checks.Outcome.Inconclusive, Check(part, 2).Outcome);
        Assert.Equal(Checks.Outcome.Fail, Check(part, 3).Outcome);
    }

    [Fact]
    public void The_pores_of_a_gyroid_are_not_holes()
    {
        using var part = Part(0.25f, p =>
        {
            var q = p * (MathF.Tau / 8);
            var gyroid = MathF.Sin(q.X) * MathF.Cos(q.Y) + MathF.Sin(q.Y) * MathF.Cos(q.Z) + MathF.Sin(q.Z) * MathF.Cos(q.X);
            return Math.Max(Box(p, new(9, 9, 9)), (Math.Abs(gyroid) - 0.6f) * 8 / MathF.Tau / 1.5f);
        });

        // Some are nearly round for half the way, but never round enough.
        Assert.NotEqual(Checks.Outcome.Pass, Check(part, 1, 2, 8).Outcome);
    }

    // The openings between the cells of a Schwarz P lattice are round and lead right through. Only their walls give them away.
    [Theory]
    [InlineData(0.5f)]
    [InlineData(0.25f)]
    public void The_round_pores_of_a_lattice_are_not_certainly_holes(float voxel)
    {
        using var part = Part(voxel, p =>
        {
            var q = p * (MathF.Tau / 12);
            return Math.Max(Box(p, new(11, 11, 11)), (Math.Abs(MathF.Cos(q.X) + MathF.Cos(q.Y) + MathF.Cos(q.Z)) - 0.35f) * 12 / MathF.Tau / 1.73f);
        });

        Assert.NotEmpty(part.FindRoundHoles(4, 10));
        Assert.Equal(Checks.Outcome.Inconclusive, Check(part, 1, 4, 10).Outcome);
    }

    [Fact]
    public void Diameters_that_make_no_sense_are_refused()
    {
        using var part = Plate(0.5f, 5, p => p.Length() - 2);

        Assert.Throws<ArgumentOutOfRangeException>(() => part.FindRoundHoles(0, 4));
        Assert.Throws<ArgumentOutOfRangeException>(() => part.FindRoundHoles(5, 4));
        Assert.Throws<ArgumentOutOfRangeException>(() => part.FindRoundHoles(5, double.NaN));
    }

    // The voxels round off its rims, which are most of it, so it can be missed.
    [Theory]
    [InlineData(1, true)]
    [InlineData(0.5f, false)]
    [InlineData(0.5f, true)]
    public void A_hole_in_a_very_thin_wall_is_never_reported_as_missing(float thickness, bool tilted)
    {
        using var part = Plate(0.25f, thickness, p => p.Length() - 2, tilted);

        Assert.Equal(Checks.Outcome.Inconclusive, Check(part, 1).Outcome);
    }

    private static Checks.CheckResult Check(PicoGKPart part, int count, double min = 3.8, double max = 4.2) => Checks.HoleChecks.ThroughHoles(
        (from, to) => [.. part.FindRoundHoles(from, to).Select(it => new Checks.RoundHole(
            it.NarrowestMm, it.WidestMm, it.CentreMm, it.Axis, it.LengthMm, it.StraightShare, it.RoundDegrees, it.OffRound, it.ClearMm, it.IsOpenAtSide, it.IsSealed))],
        limit => [.. part.FindThinWalls(limit).Select(it => new Checks.ThinPlace(
            it.TypicalMm, it.NarrowMm, it.WideMm, it.PositionMm, it.MinMm, it.MaxMm, it.AreaMm2, it.IsParallel))],
        part.VoxelSizeMm, count, min, max);

    private static float Round(Vector3 p) => new Vector2(p.X, p.Y).Length() - 2;

    private static float Box(Vector3 p, Vector3 half)
    {
        var outside = Vector3.Abs(p) - half;
        return Vector3.Max(outside, Vector3.Zero).Length() + Math.Min(Math.Max(outside.X, Math.Max(outside.Y, outside.Z)), 0);
    }

    private PicoGKPart Plate(float voxel, float thickness, Func<Vector2, float> hole, bool tilted = false) =>
        Part(voxel, p => Math.Max(Box(p, new(14, 9, thickness / 2)), -hole(new(p.X, p.Y))), tilted);

    private PicoGKPart Part(float voxel, Func<Vector3, float> distance, bool tilted = false)
    {
        var vdb = Path.Combine(_folder, "part.vdb");
        using (var library = new Library(voxel))
        {
            var shape = new Implicit(p => distance(tilted ? Vector3.Transform(p - Moved, Tilt) : p));
            new Voxels(library, shape, new BBox3(new Vector3(-20), new Vector3(20))).SaveToVdbFile(vdb);
        }
        return PicoGKPart.Open(vdb, voxel);
    }

    private sealed class Implicit(Func<Vector3, float> distance) : IImplicit
    {
        public float fSignedDistance(in Vector3 p) => distance(p);
    }
}
