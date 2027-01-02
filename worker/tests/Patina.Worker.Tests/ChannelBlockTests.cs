using System.Globalization;
using System.Numerics;
using System.Text.RegularExpressions;
using Patina.Checks;
using Patina.Geometry;
using Patina.Sdk;
using Patina.Solver;
using PicoGK;
using Xunit;
using Outcome = Patina.Checks.Outcome;

namespace Patina.Worker.Tests;

/// <summary>
/// Channels, fins and manifolds against volumes worked out by hand, and put together into heat exchangers that have to pass the
/// checks of the fluids (#72).
/// </summary>
[Collection(typeof(UsesPicoGKDirectly))]
public sealed class ChannelBlockTests : IDisposable
{
    private static readonly Vector3 At = new(0.13f, 0.07f, 0.21f);

    private readonly string _folder = Directory.CreateTempSubdirectory("patina-test-").FullName;

    public void Dispose() => TemporaryFolder.Delete(_folder);

    // Two voxels past both ends, along a slanted line, so that no side lies on the grid.
    [Theory]
    [InlineData(false, 1)]
    [InlineData(false, 5)]
    [InlineData(true, 1)]
    [InlineData(true, 5)]
    public void Channels_have_the_volume_of_their_sizes(bool isRound, int count)
    {
        const float voxel = 0.1f, wide = 3, length = 20;
        var high = isRound ? wide : 2;
        var along = Vector3.Normalize(new(3, 1, 0.5f));
        var channels = new Channels(At, At + (along * length), Vector3.Cross(along, Vector3.UnitZ), wide, high) { Count = count, Wall = 1, Round = isRound };

        var volume = VolumeOf(voxel, channels.Build);

        var section = isRound ? Math.PI * wide * wide / 4 : wide * high;
        Assert.InRange(volume, count * section * (length + (4 * voxel)) * 0.98, count * section * (length + (4 * voxel)) * 1.002);
    }

    [Fact]
    public void Fins_have_the_volume_of_their_sizes()
    {
        var fins = new Fins(At, new(0, 0, 4), new(20, 0, 0), 1, 1.5f, 4) { Root = 0.5f, Tip = 1 };

        Assert.InRange(VolumeOf(0.1f, fins.Build), 4 * 20 * 5.5 * 0.97, 4 * 20 * 5.5 * 1.002);
    }

    // A space of 21 by 6 by 4 mm, and a round port from its side to 5 mm further out and two voxels past that.
    [Fact]
    public void A_manifold_has_the_volume_of_its_space_and_its_port()
    {
        var row = new Channels(At, At + new Vector3(30, 0, 0), Vector3.UnitY, 3, 4) { Count = 6, Wall = 0.6f };
        var manifold = new Manifold(row, At + new Vector3(-3, -10.5f - 5, 0), 3) { Depth = 6 };

        var expected = (21 * 6 * 4) + (Math.PI * 9 / 4 * 5.2);
        Assert.InRange(VolumeOf(0.1f, manifold.Build), expected * 0.98, expected * 1.002);
    }

    public static TheoryData<string, Action<Library>> Wrong => new()
    {
        { "square to the way", lib => new Channels(default, new(20, 0, 0), new(1, 1, 0), 3, 3).Build(lib) },
        { "the same width and height", lib => new Channels(default, new(20, 0, 0), Vector3.UnitY, 3, 2) { Round = true }.Build(lib) },
        { "The wall between two channels needs to be at least 1.5 mm", lib => new Channels(default, new(20, 0, 0), Vector3.UnitY, 3, 3) { Count = 2, Wall = 1 }.Build(lib) },
        { "A channel needs to be at least 1.5 mm", lib => new Channels(default, new(20, 0, 0), Vector3.UnitY, 1, 3).Build(lib) },
        { "from 1 to 1000 channels", lib => new Channels(default, new(20, 0, 0), Vector3.UnitY, 3, 3) { Count = 0 }.Build(lib) },
        { "square to its length", lib => new Fins(default, new(1, 0, 4), new(20, 0, 0), 2, 2, 3).Build(lib) },
        { "The gap between two fins needs", lib => new Fins(default, new(0, 0, 4), new(20, 0, 0), 2, 1, 3).Build(lib) },
        { "must be outside of its space", lib => new Manifold(new Channels(default, new(20, 0, 0), Vector3.UnitY, 4, 4), new(-3, 0, 0), 3).Build(lib) },
        { "can't be on the side of its channels", lib => new Manifold(new Channels(default, new(20, 0, 0), Vector3.UnitY, 4, 4), new(10, 0, 0), 3).Build(lib) },
        { "has to fit in the side that it leaves from, which is 4 by 5 mm", lib => new Manifold(new Channels(default, new(20, 0, 0), Vector3.UnitY, 4, 4), new(-3, -9, 0), 4.5f).Build(lib) },
    };

    [Theory]
    [MemberData(nameof(Wrong))]
    public void A_size_that_cant_work_says_what_to_change(string advice, Action<Library> build)
    {
        using var library = KernelLibrary.Open(0.5f);
        Assert.Contains(advice, Assert.Throws<ArgumentException>(() => build(library)).Message);
    }

    public static TheoryData<string, Channels, Vector3, float, float, float, bool> Ports
    {
        get
        {
            // Twelve channels of 4 by 3 mm, as in the cooler that an agent gave up on (#286).
            var cooler = new Channels(new(34, 4, 2.5f), new(34, 88, 2.5f), Vector3.UnitX, 4, 3) { Count = 12, Wall = 1.5f };
            var turned = new Channels(new(3, 2, 1), new(15, 14, 1), new(-1, 1, 0), 3, 3) { Count = 3, Wall = 1.5f };
            return new()
            {
                { "too wide for the depth", cooler, new(24, 4, 0), 6, 5, 0, false },
                { "at the other end", cooler, new(44, 88, 0), 6, 5, 0, true },
                { "only in the wrong place", cooler, new(24, 4, 0), 4, 5, 0, false },
                { "past the end of the row", cooler, new(90, 1.5f, 0), 4, 5, 0, false },
                { "sideways, too wide for the height", cooler, new(0, 1, 2.5f), 5, 6, 0, false },
                { "sideways, too wide for both", cooler, new(0, 1, 2.5f), 7, 5, 0.5f, false },
                { "straight on, too wide for the height", cooler, new(34, -5, 2.5f), 5, 5, 0, false },
                { "as wide as the side, which has no round size", cooler, new(24, 4, 0), 10f / 3, 10f / 3, 0, false },
                { "channels at an angle", turned, new(2, 1, -4), 7, 5, 0, false },
            };
        }
    }

    /// <summary>What the message names has to work, or it would send an agent round in circles.</summary>
    [Theory]
    [MemberData(nameof(Ports))]
    public void A_port_that_doesnt_fit_gets_a_size_and_a_place_that_do(string what, Channels row, Vector3 port, float diameter, float depth, float extra, bool atEnd)
    {
        using var library = KernelLibrary.Open(0.5f);
        Manifold Made(Vector3 at, float wide, float deep, float more) => new(row, at, wide) { Depth = deep, Extra = more, AtEnd = atEnd };

        var message = Assert.Throws<ArgumentException>(() => Made(port, diameter, depth, extra).Build(library)).Message;

        static float Number(string text) => float.Parse(text, CultureInfo.InvariantCulture);
        float? Named(string pattern) => Regex.Match(message, pattern) is { Success: true } it ? Number(it.Groups[1].Value) : null;
        var places = Regex.Matches(message, @"middle at \((\S+), (\S+), (\S+)\) mm")
            .Select(it => new Vector3(Number(it.Groups[1].Value), Number(it.Groups[2].Value), Number(it.Groups[3].Value))).ToList();
        Assert.Contains($"{diameter:0.###} mm", message);
        Assert.True(places.Count > 0, $"{what}: {message}");
        using var fits = Made(places[0], Named(@"at most (\S+) mm fits") ?? diameter, depth, extra).Build(library);
        if (places.Count == 1)
            return;
        // The diameter that was asked for, with the changes that it needs.
        using var wide = Made(places[1], diameter, Named(@"Depth = ([\d.]+)") ?? depth, Named(@"Extra = ([\d.]+)") ?? extra).Build(library);
    }

    [Fact]
    public void A_port_wider_than_its_row_says_so()
    {
        using var library = KernelLibrary.Open(0.5f);
        var row = new Channels(default, new(20, 0, 0), Vector3.UnitY, 4, 4);

        var message = Assert.Throws<ArgumentException>(() => new Manifold(row, new(-4, 0, -6), 6) { Depth = 8 }.Build(library)).Message;

        Assert.Contains("at most 4 mm fits there", message);
        Assert.Contains("needs a wider row", message);
    }

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(3)]
    [InlineData(4)]
    [InlineData(5)]
    [InlineData(35)]
    [InlineData(16)]
    public void An_exchanger_of_two_layers_with_manifolds_passes(int seed)
    {
        var random = new Random(seed);
        float Pick(float from, float to) => from + ((to - from) * random.NextSingle());
        const float voxel = 0.25f;
        var (isRound, count) = (seed % 2 == 0, random.Next(1, 7));
        var (wide, wall, between, length) = (Pick(2.5f, 5), Pick(0.8f, 1.5f), Pick(0.8f, 1.5f), Pick(15, 30));
        var high = isRound ? wide : Pick(2.5f, 5);
        var depth = Pick(4, 7);
        // Hot leaves through the top, and cold through the bottom, or both sideways.
        var isSideways = seed % 3 == 0;
        var port = isSideways ? MathF.Min(high, depth) * 0.8f : MathF.Min((count * wide) + ((count - 1) * wall), depth) * 0.8f;
        Channels Row(int layer) => new(At + new Vector3(0, 0, layer * (high + between)), At + new Vector3(length, 0, layer * (high + between)), Vector3.UnitY, wide, high)
        {
            Count = count,
            Wall = wall,
            Round = isRound,
        };
        var side = ((count * wide) + ((count - 1) * wall)) / 2;
        Vector3 min = At + new Vector3(-depth - 3, -side - 3, -(high / 2) - 3), max = At + new Vector3(length + depth + 3, side + 3, (1.5f * high) + between + 3);
        Manifold Of(int layer, bool atEnd) => new(Row(layer), isSideways
            ? new((atEnd ? length + (depth / 2) : -depth / 2) + At.X, layer == 0 ? min.Y : max.Y, At.Z + (layer * (high + between)))
            : new((atEnd ? length + (depth / 2) : -depth / 2) + At.X, At.Y, layer == 0 ? min.Z : max.Z), port)
        { AtEnd = atEnd, Depth = depth };

        var (separate, thinnest, paths, sizes) = Follow(voxel, (lib, fluids) =>
        {
            using var block = new Plate(min, max).Build(lib);
            var part = block.voxDuplicate();
            for (var layer = 0; layer < 2; layer++)
            {
                var name = layer == 0 ? "cold" : "hot";
                var space = Row(layer).Build(lib);
                space.BoolAdd(Of(layer, false).Build(lib));
                space.BoolAdd(Of(layer, true).Build(lib));
                part.BoolSubtract(space);
                space.BoolIntersect(block);
                fluids.Fill(name, space);
                // Counterflow.
                fluids.Open($"{name}_in", name, Of(layer, layer == 1).Mouth(lib));
                fluids.Open($"{name}_out", name, Of(layer, layer == 0).Mouth(lib));
            }
            return part;
        });

        Assert.True(separate.Outcome == Outcome.Pass, separate.Explanation);
        Assert.True(thinnest.Outcome == Outcome.Pass, thinnest.Explanation);
        Assert.Equal(4, paths.Mouths.Count);
        Assert.InRange(paths.Thinnest!.ThicknessMm, between - (0.15 * voxel), between + (0.15 * voxel));
        Assert.All(paths.Mouths, it => Assert.InRange(it.AreaMm2, Math.PI * port * port / 4 * 0.85, Math.PI * port * port / 4 * 1.15));

        // What the formulas need, measured on the part, against what was drawn. The limit of 3% was set before the first result.
        var (section, edge) = isRound ? (Math.PI * wide * wide / 4, Math.PI * wide) : (wide * high, 2.0 * (wide + high));
        Assert.Equal(["hot", "cold"], sizes.Channels!.Select(it => it.Fluid));
        foreach (var it in sizes.Channels!)
        {
            Assert.Equal((isRound ? ChannelOutline.Round : ChannelOutline.Rectangular, count, ChannelDoubt.None), (it.Outline, it.Count, it.Doubt));
            Near(section, it.FlowAreaMm2, "flow area");
            // The manifolds of a single rectangular channel go on with its section, up to their ports.
            Near(edge * (count == 1 && !isRound ? length + depth - port : length), it.WettedAreaMm2, "wetted area");
            Near(4 * section / edge, it.HydraulicDiameterMm, "hydraulic diameter");
            // The corners of a manifold lead nowhere, so they aren't a narrow place.
            Assert.True(it.NarrowestMm2 is not { } least || least > 0.85 * Math.Min(Math.PI * port * port / 4, Math.Min(depth * high, section)), $"{it.NarrowestMm2}");
        }
        Assert.True(Vector3.Dot(sizes.Channels![0].Along, sizes.Channels[1].Along) < -0.999f);
        // Where heat goes from one to the other, by the cuts through the part and by the same cut through what was drawn.
        Near(Drawn(min, max, (y, z) =>
        {
            var middle = y - At.Y + ((count - 1) * (wide + wall) / 2);
            var across = middle - (Math.Clamp(MathF.Round(middle / (wide + wall)), 0, count - 1) * (wide + wall));
            double To(int layer) => Hole(across, z - At.Z - (layer * (high + between)), wide, high, isRound);
            return (To(1), To(0));
        }), new FlowingFluids.WallCuts(sizes.Contact, TestContext.Current.CancellationToken).Spread!.Value, "conductance");
        if (!isRound)
        {
            // The headers lie over each other too.
            var facing = count * wide * length;
            var headers = 2 * depth * ((count * wide) + ((count - 1) * wall));
            // Ports face the other fluid too, through thicker walls.
            Assert.InRange(sizes.Contact!.ThicknessMm, between * 0.97, between * 1.1);
            Assert.InRange(sizes.Contact.AreaMm2, facing * 0.97, (facing + headers) * 1.03);
        }
    }

    // Rows that end in the faces, hot between two layers of cold, with fins in the hot one.
    [Theory]
    [InlineData(5)]
    [InlineData(6)]
    public void Rows_that_go_right_through_pass_and_so_do_fins_in_them(int seed)
    {
        var random = new Random(seed);
        float Pick(float from, float to) => from + ((to - from) * random.NextSingle());
        const float voxel = 0.25f, high = 5;
        const float wide = 14; // The fins and five gaps of 2.
        var (between, length) = (Pick(0.9f, 1.5f), Pick(20, 30));
        var hot = new Channels(At, At + new Vector3(length, 0, 0), Vector3.UnitY, wide, high);
        var fins = new Fins(At + new Vector3(length / 2, 0, -high / 2), new(0, 0, high), new(length - (8 * voxel), 0, 0), 1, 2, 4) { Tip = 1 };
        var up = (high / 2) + between + 1.5f;
        var cold = new[] { -1, 1 }.Select(it => new Channels(At + new Vector3(0, 0, it * up), At + new Vector3(length, 0, it * up), Vector3.UnitY, 3, 3) { Count = 4, Round = true }).ToList();
        Vector3 min = At + new Vector3(0, (-wide / 2) - 2, -up - 3.5f), max = At + new Vector3(length, (wide / 2) + 2, up + 3.5f);

        var (separate, thinnest, _, sizes) = Follow(voxel, (lib, fluids) =>
        {
            using var block = new Plate(min, max).Build(lib);
            var part = block.voxDuplicate();
            var space = hot.Build(lib);
            space.BoolSubtract(fins.Build(lib));
            part.BoolSubtract(space);
            space.BoolIntersect(block);
            fluids.Fill("hot", space);
            fluids.Open("hot_in", "hot", hot.StartMouth(lib));
            fluids.Open("hot_out", "hot", hot.EndMouth(lib));
            foreach (var row in cold)
            {
                var many = row.Build(lib);
                part.BoolSubtract(many);
                many.BoolIntersect(block);
                fluids.Fill("cold", many);
                fluids.Open("cold_in", "cold", row.EndMouth(lib));
                fluids.Open("cold_out", "cold", row.StartMouth(lib));
            }
            return part;
        });

        Assert.True(separate.Outcome == Outcome.Pass, separate.Explanation);
        Assert.True(thinnest.Outcome == Outcome.Pass, thinnest.Explanation);
        // Four fins make five channels of the hot one, which join again for the last 4 voxels at each end.
        Assert.Equal([ChannelDoubt.None, ChannelDoubt.None], sizes.Channels!.Select(it => it.Doubt));
        Assert.Equal((ChannelOutline.Rectangular, 5), (sizes.Channels![0].Outline, sizes.Channels[0].Count));
        Near(2 * high, sizes.Channels[0].FlowAreaMm2, "flow area between fins");
        Assert.Equal((ChannelOutline.Round, 8), (sizes.Channels![1].Outline, sizes.Channels[1].Count));
        Near(Math.PI * 9 / 4, sizes.Channels[1].FlowAreaMm2, "flow area");
        Near(Drawn(min, max, (y, z) =>
        {
            var (there, above) = (y - At.Y, z - At.Z);
            var gap = there - (Math.Clamp(MathF.Round(there / 3), -2, 2) * 3);
            var tube = there - ((Math.Clamp(MathF.Floor(there / 4), -2, 1) + 0.5f) * 4);
            return (Hole(gap, above, 2, high, false), Math.Min(Hole(tube, above - up, 3, 3, true), Hole(tube, above + up, 3, 3, true)));
        }), new FlowingFluids.WallCuts(sizes.Contact, TestContext.Current.CancellationToken).Spread!.Value, "conductance");
    }

    [Theory]
    [InlineData(1, true)]
    [InlineData(0.6f, false)]
    public void A_wall_with_too_few_voxels_is_not_cut(float between, bool isCut)
    {
        var (_, _, _, sizes) = Follow(0.25f, (lib, fluids) =>
        {
            var part = new Plate(At, At + new Vector3(20, 9, 13)).Build(lib);
            for (var layer = 0; layer < 2; layer++)
            {
                var (name, middle) = (layer == 0 ? "hot" : "cold", At + new Vector3(0, 4.5f, 4 + (layer * (3 + between))));
                var one = new Channels(middle, middle + new Vector3(20, 0, 0), Vector3.UnitY, 3, 3);
                var space = one.Build(lib);
                part.BoolSubtract(space);
                space.BoolIntersect(new Plate(At, At + new Vector3(20, 9, 13)).Build(lib));
                fluids.Fill(name, space);
                fluids.Open($"{name}_in", name, one.StartMouth(lib));
                fluids.Open($"{name}_out", name, one.EndMouth(lib));
            }
            return part;
        });
        Assert.Equal(isCut, sizes.Contact!.Cuts is not null);
        Assert.Equal(isCut, FlowingFluids.Wall(sizes.Contact, new(sizes.Contact, TestContext.Current.CancellationToken), 100).CountsSpread);
    }

    // Narrow channels far apart, in a thick plate, so that most of the heat goes sideways. The lower ones are opposite, or shifted by half.
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void Heat_spreads_between_the_channels_as_the_heat_solver_says(bool isShifted)
    {
        const float voxel = 0.25f, side = 2, pitch = 6, between = 4, length = 30, depth = 5, margin = 3;
        const int count = 4;
        var shift = isShifted ? pitch / 2 : 0;
        Channels Row(int layer) => new(At + new Vector3(0, layer * shift, layer * (side + between)), At + new Vector3(length, layer * shift, layer * (side + between)), Vector3.UnitY, side, side)
        { Count = count, Wall = pitch - side };
        var half = (((count - 1) * pitch) + side) / 2;
        Vector3 min = At + new Vector3(-depth - margin, -half - margin, -(side / 2) - margin), max = At + new Vector3(length + depth + margin, half + shift + margin, (1.5f * side) + between + margin);
        Manifold Of(int layer, bool atEnd) => new(Row(layer), new((atEnd ? length + (depth / 2) : -depth / 2) + At.X, At.Y, layer == 0 ? min.Z : max.Z), 4) { AtEnd = atEnd, Depth = depth };

        var (separate, _, _, sizes) = Follow(voxel, (lib, fluids) =>
        {
            using var block = new Plate(min, max).Build(lib);
            var part = block.voxDuplicate();
            for (var layer = 0; layer < 2; layer++)
            {
                var name = layer == 0 ? "cold" : "hot";
                var space = Row(layer).Build(lib);
                space.BoolAdd(Of(layer, false).Build(lib));
                space.BoolAdd(Of(layer, true).Build(lib));
                part.BoolSubtract(space);
                space.BoolIntersect(block);
                fluids.Fill(name, space);
                fluids.Open($"{name}_in", name, Of(layer, layer == 1).Mouth(lib));
                fluids.Open($"{name}_out", name, Of(layer, layer == 0).Mouth(lib));
            }
            return part;
        });
        Assert.True(separate.Outcome == Outcome.Pass, separate.Explanation);

        // One layer of small voxels across the channels, for the solver that max_temperature uses. All sizes are whole numbers of them.
        const double fine = 0.125;
        var (wide, high) = ((int)((max.Y - min.Y) / fine), (int)((max.Z - min.Z) / fine));
        // 1 in a hot channel or on its surface, 0 for a cold one, and null in the metal.
        double? Celsius(double y, double z)
        {
            for (var layer = 0; layer < 2; layer++)
                for (var i = 0; i < count; i++)
                    if (Math.Abs(y - margin - (side / 2) - (i * pitch) - (layer * shift)) <= side / 2 && Math.Abs(z - margin - (side / 2) - (layer * (side + between))) <= side / 2)
                        return layer;
            return null;
        }
        var grid = new VoxelGrid(1, wide, high, fine);
        for (var y = 0; y < wide; y++)
            for (var z = 0; z < high; z++)
                grid[0, y, z] = Celsius((y + 0.5) * fine, (z + 0.5) * fine) is null;
        var touched = (from x in Enumerable.Range(0, 2)
                       from y in Enumerable.Range(0, wide + 1)
                       from z in Enumerable.Range(0, high + 1)
                       let celsius = Celsius(y * fine, z * fine)
                       where celsius is not null && new[] { (0, 0), (-1, 0), (0, -1), (-1, -1) }.Any(it => grid[0, y + it.Item1, z + it.Item2])
                       select (Node: new Node(x, y, z), IsHot: celsius == 1)).ToLookup(it => it.IsHot, it => it.Node);
        // The cold side takes heat so well that its surface is at 0 °C, to within a thousandth. The solver adds up all given temperatures.
        var solved = new VoxelHeatSolver().Solve(new HeatProblem(
            grid, 100, [.. touched[true].Select(it => new NodeTemperature(it, 1))], [], [.. touched[false].Select(it => new NodeExchange(it, 100, 0))]), cancel: TestContext.Current.CancellationToken);
        var expected = solved.FixedW / (100 * fine / 1000);

        var cuts = new FlowingFluids.WallCuts(sizes.Contact, TestContext.Current.CancellationToken);
        Near(expected, cuts.Spread!.Value, "conductance");
        Assert.Equal("hot", sizes.Channels![0].Fluid);

        // With water that flows fast past a poor conductor, most of the heat goes through the side that faces the other channels (#295). The
        // limit was set before the first result.
        foreach (var (hot, cold, conductivity) in new[] { (10_000.0, 10_000.0, 16.0), (20_000, 2_000, 16), (3_000, 3_000, 130) })
        {
            double CoefficientAt(bool isHot) => isHot ? hot : cold;
            var exchanges = new List<NodeExchange>();
            for (var y = 0; y < wide; y++)
                for (var z = 0; z < high; z++)
                    foreach (var (dy, dz) in new[] { (1, 0), (-1, 0), (0, 1), (0, -1) })
                    {
                        if (!grid[0, y, z] || Celsius((y + dy + 0.5) * fine, (z + dz + 0.5) * fine) is not { } beside)
                            continue;
                        // A face of this voxel that a fluid touches, shared out over its four corners.
                        foreach (var x in new[] { 0, 1 })
                            foreach (var end in new[] { 0, 1 })
                                exchanges.Add(new(
                                    dy != 0 ? new(x, y + ((dy + 1) / 2), z + end) : new(x, y + end, z + ((dz + 1) / 2)),
                                    CoefficientAt(beside == 1) * fine * fine * 1e-6 / 4, beside));
                    }
            var with = new VoxelHeatSolver().Solve(new HeatProblem(grid, conductivity, [], [], exchanges), cancel: TestContext.Current.CancellationToken);
            var watts = exchanges.Where(it => it.FluidCelsius == 1).Sum(it => it.WattsPerKelvin * (1 - with.Celsius(it.Node)!.Value));
            // As HeatExchanger does it, with the edge and the metal between the channels as they were measured.
            double Film(int fluid, double coefficient) => 1 / (coefficient * sizes.Channels![fluid].Count * sizes.Channels[fluid].WettedAreaMm2 / sizes.Channels[fluid].LengthMm / 1000);
            var apart = 1 / (Film(0, hot) + (1 / (cuts.Spread.Value * conductivity)) + Film(1, cold));
            Near(watts / (fine / 1000), apart * cuts.Left(hot, cold, conductivity)!.Value, $"U A for each metre at {hot} and {cold} W/(m² K)");
        }
    }

    /// <summary>The distance to a hole in the solid, negative in it. Its middle is at 0.</summary>
    internal static double Hole(double y, double z, double wide, double high, bool isRound)
    {
        if (isRound)
            return Math.Sqrt((y * y) + (z * z)) - (wide / 2);
        var (a, b) = (Math.Abs(y) - (wide / 2), Math.Abs(z) - (high / 2));
        return a > 0 && b > 0 ? Math.Sqrt((a * a) + (b * b)) : Math.Max(a, b);
    }

    /// <summary>The conductance between two fluids in a cut of what was drawn.</summary>
    /// <param name="holes">How far a place is from the hot and the cold fluid, negative in it.</param>
    internal static double Drawn(Vector3 min, Vector3 max, Func<float, float, (double Hot, double Cold)> holes) =>
        DrawnSection(min, max, holes).Conductance(TestContext.Current.CancellationToken)!.Value;

    internal static WallSection DrawnSection(Vector3 min, Vector3 max, Func<float, float, (double Hot, double Cold)> holes)
    {
        const float fine = 0.05f, around = 0.1f;
        var (width, height) = ((int)((max.Y - min.Y + (2 * around)) / fine), (int)((max.Z - min.Z + (2 * around)) / fine));
        var (distances, places) = (new float[width * height], new SectionPlace[width * height]);
        for (var at = 0; at < distances.Length; at++)
        {
            var (y, z) = (min.Y - around + (at % width * fine), min.Z - around + (at / width * fine));
            var (hot, cold) = holes(y, z);
            var outside = Math.Min(Math.Min(y - min.Y, max.Y - y), Math.Min(z - min.Z, max.Z - z));
            var least = Math.Min(Math.Min(hot, cold), outside);
            distances[at] = (float)-least;
            places[at] = distances[at] < 0 ? SectionPlace.Solid : hot == least ? SectionPlace.First : cold == least ? SectionPlace.Second : SectionPlace.Outside;
        }
        return new(width, height, fine, distances, places);
    }

    private static void Near(double expected, double found, string what) =>
        Assert.True(Math.Abs(found / expected - 1) <= 0.03, $"{what}: {found:0.####} instead of {expected:0.####}, {100 * (found / expected - 1):0.0}% off");

    private static double VolumeOf(float voxel, Func<Library, Voxels> build)
    {
        using var library = KernelLibrary.Open(voxel);
        using var shape = build(library);
        shape.CalculateProperties(out var volume, out _);
        return volume;
    }

    private (CheckResult Separate, CheckResult Wall, Patina.Checks.FluidPaths Paths, Patina.Geometry.FluidPaths Sizes) Follow(float voxel, Func<Library, Fluids, Voxels> build)
    {
        var (vdb, marks) = (Path.Combine(_folder, $"{Guid.NewGuid():N}.vdb"), Path.Combine(_folder, $"{Guid.NewGuid():N}.vdb"));
        using (var library = KernelLibrary.Open(voxel))
        {
            var fluids = new Fluids();
            using var solid = build(library, fluids);
            solid.SaveToVdbFile(vdb);
            fluids.Save(library, marks);
        }
        using var part = PicoGKPart.Open(vdb, voxel);
        Assert.Null(FluidProblems.Find(part.FindFluids(marks), []));
        var sizes = part.FindFluidPaths(marks, [new("hot", "hot_in", "hot_out"), new("cold", "cold_in", "cold_out")], TestContext.Current.CancellationToken, sizes: true);
        var found = RequirementChecks.Paths(sizes);
        return (FluidChecks.SeparateFluids(found, voxel), FluidChecks.MinFluidWall(found, voxel, 0.75), found, sizes);
    }
}
