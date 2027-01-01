namespace Patina.Solver;

/// <summary>How the walls of a channel take or give heat, far enough along for the flow and the heat to repeat with each piece.</summary>
public enum WallHeat
{
    /// <summary>The whole wall has one temperature: Shah and London's "T".</summary>
    SameTemperature,

    /// <summary>Each length of wall takes the same heat, and around the channel the wall has one temperature: Shah and London's "H1".</summary>
    SameHeat,
}

/// <summary>
/// The temperature that a steady flow carries through a piece that repeats along x, solved with the lattice Boltzmann method for heat
/// (Krüger and others, 2017, chapter 8): in each open voxel, 7 numbers say how much heat goes to each neighbour and stays, with two
/// relaxation times. Only the shape of the flow and how fast it carries heat compared with how fast heat spreads are used, so the flow can
/// be scaled to suit the numbers.
/// <para>
/// The temperature is written so that it is the same in each piece (Wang, Shang and Zhang, 2017). With <see cref="WallHeat.SameHeat"/>
/// it is the wall's temperature minus one that rises by the same amount in each piece, and heat is taken out of the fluid where it flows.
/// With <see cref="WallHeat.SameTemperature"/> it is the fluid's temperature above the wall's, which falls by the same factor in each
/// piece: what crosses the end of the piece is scaled by that factor, and the factor is kept so that no heat is made or lost overall.
/// </para>
/// <para>
/// A wall has the temperature 0. Between two voxels, it lies where <see cref="FlowPiece.Depths"/> says, as in the flow, with the
/// interpolation of Li, Mei and Klausner (2013, their scheme 1). Their temperatures are exact to the second order, but the heat through
/// each part of the wall only to the first, so the heat is counted from what the flow carries, never from the wall.
/// </para>
/// </summary>
internal sealed class FlowHeatRun
{
    private const int Ways = 7, InBlock = 4096;

    /// <summary>
    /// Memory for each open voxel: three speeds, where each way comes from and whether it crosses an end, two sets of numbers, and room for the
    /// walls that it touches.
    /// </summary>
    internal const long BytesPerOpenVoxel = 12 + (Ways * (4 + 1 + 8 + 8)) + 4 + 40;

    // Each way and the opposite one follow each other, as in FlowRun.
    private static readonly (int X, int Y, int Z)[] Way = [(0, 0, 0), (1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)];

    // The speed of sound squared is a quarter.
    private const double RestWeight = 0.25, Weight = 0.125;

    /// <summary>
    /// The product of both relaxation times, less a half each. A quarter is the most stable (Ginzburg, 2012), and puts a straight wall
    /// halfway between voxels for every rate of spreading.
    /// </summary>
    internal const double Pairing = 0.25;

    private readonly FlowPiece _piece;
    private readonly WallHeat _wall;
    private readonly ParallelOptions _threads;
    private readonly int[] _from; // For each way, and in it for each open voxel: where its number comes from.
    private readonly sbyte[] _crossing; // How many times that way crosses an end of the piece, along x: +1 from upstream, -1 from downstream.
    private readonly Bounce[] _bounces;
    private readonly int[] _plane; // The x of each open voxel.
    private readonly float[] _speeds; // Along x, y and z, in voxels per step.
    private readonly (double Post, double Up, double Down, double Others)[] _blocks;
    private readonly double _spreading, _evenRate, _oddRate;
    private readonly bool _entry;
    private readonly (int Into, int Back)[] _inlets; // With an inlet: each number that comes in through it, and the one that leaves through it from the same voxel.
    private double[] _now, _next;
    private double _factor = 1, _energy, _brought;

    /// <param name="shape">For each open voxel, its speed along x, y and z as a share of the average speed along x in the open space.</param>
    /// <param name="spreading">How quickly heat spreads, in voxels² per step, which sets how fast the flow goes.</param>
    /// <param name="entry">
    /// Instead of a piece that repeats, the fluid comes in at x = 0 with the temperature 1, above the walls' 0, and leaves at the far end,
    /// where its temperature stops changing along x. Only with <see cref="WallHeat.SameTemperature"/>.
    /// </param>
    public FlowHeatRun(FlowPiece piece, ReadOnlySpan<float> shape, double scale, double spreading, WallHeat wall, int? threads, CancellationToken cancel, bool entry = false)
    {
        if (piece.HasLid)
            throw new ArgumentException("A piece with a lid carries no heat along it.", nameof(piece));
        if (entry && wall != WallHeat.SameTemperature)
            throw new ArgumentException("An inlet is only for walls with one temperature.", nameof(entry));
        (_piece, _wall, _spreading, _entry) = (piece, wall, spreading, entry);
        var depths = piece.Depths;
        var numbers = new int[depths.Length];
        Open = 0;
        for (var at = 0; at < depths.Length; at++)
            numbers[at] = depths[at] > 0 ? Open++ : -1;
        if (shape.Length != 3 * Open)
            throw new ArgumentException("There must be three speeds for each open voxel.", nameof(shape));
        _speeds = new float[3 * Open];
        for (var i = 0; i < _speeds.Length; i++)
            _speeds[i] = (float)(shape[i] * scale);
        (_from, _crossing, _plane) = (new int[Ways * Open], new sbyte[Ways * Open], new int[Open]);
        (_now, _next) = (new double[Ways * Open], new double[Ways * Open]);
        _blocks = new (double, double, double, double)[(Open + InBlock - 1) / InBlock];
        _threads = new ParallelOptions { MaxDegreeOfParallelism = _blocks.Length == 1 ? 1 : threads ?? Environment.ProcessorCount };

        int Voxel(int x, int y, int z)
        {
            var (a, b, c) = (FlowPiece.Next(x, piece.CountX, true), FlowPiece.Next(y, piece.CountY, piece.RepeatsAcross), FlowPiece.Next(z, piece.CountZ, piece.RepeatsAcross));
            return a < 0 || b < 0 || c < 0 ? -1 : a + (piece.CountX * (b + (piece.CountY * c)));
        }
        int Number(int x, int y, int z) => Voxel(x, y, z) is >= 0 and var at ? numbers[at] : -1;
        sbyte Crossing(int x) => x < 0 ? (sbyte)1 : x >= piece.CountX ? (sbyte)-1 : (sbyte)0;

        var bounces = new List<Bounce>();
        var inlets = new List<(int, int)>();
        for (var z = 0; z < piece.CountZ; z++)
        {
            cancel.ThrowIfCancellationRequested();
            for (var y = 0; y < piece.CountY; y++)
                for (var x = 0; x < piece.CountX; x++)
                {
                    var here = x + (piece.CountX * (y + (piece.CountY * z)));
                    var number = numbers[here];
                    if (number < 0)
                        continue;
                    _plane[number] = x;
                    for (var way = 0; way < Ways; way++)
                    {
                        var (bx, by, bz) = (x - Way[way].X, y - Way[way].Y, z - Way[way].Z);
                        var into = (way * Open) + number;
                        if (entry && Crossing(bx) != 0)
                        {
                            // At the outlet, what leaves the last voxel upstream comes back as it was, so the temperature stops changing there.
                            // At the inlet it is replaced in each step.
                            _from[into] = into;
                            if (Crossing(bx) > 0)
                                inlets.Add((into, (Opposite(way) * Open) + number));
                            continue;
                        }
                        var other = Number(bx, by, bz);
                        if (other >= 0)
                        {
                            (_from[into], _crossing[into]) = ((way * Open) + other, Crossing(bx));
                            continue;
                        }
                        // A wall: what went towards it comes back, as the opposite of what it was, so that the wall stays at 0.
                        var back = Opposite(way);
                        _from[into] = into;
                        var share = Voxel(bx, by, bz) is >= 0 and var solid ? depths[here] / (depths[here] - depths[solid]) : 0.5f;
                        var (fx, fy, fz) = (x + Way[way].X, y + Way[way].Y, z + Way[way].Z);
                        var far = entry && Crossing(fx) != 0 ? -1 : Number(fx, fy, fz);
                        if (share >= 0.5f)
                            bounces.Add(new(into, (back * Open) + number, -1 / (2 * share), into, 1 - (1 / (2 * share)), 0));
                        else if (far >= 0)
                            bounces.Add(new(into, (back * Open) + number, -2 * share, (back * Open) + far, -(1 - (2 * share)), Crossing(fx)));
                        else
                            bounces.Add(new(into, (back * Open) + number, -1, into, 0, 0)); // Too thin to interpolate.
                    }
                }
        }
        _bounces = [.. bounces];
        _inlets = [.. inlets];
        var odd = (4 * spreading) + 0.5;
        (_oddRate, _evenRate) = (1 / odd, 1 / (0.5 + (Pairing / (odd - 0.5))));
    }

    public int Open { get; }

    /// <summary>How much the temperature above the wall's falls along one piece, as a factor: 1 for <see cref="WallHeat.SameHeat"/>.</summary>
    public double Fall => _factor;

    /// <summary>About.</summary>
    public static long BytesFor(FlowPiece piece) => piece.OpenVoxels * (((long)Ways * ((2 * sizeof(double)) + sizeof(int) + 1)) + (3 * sizeof(float)) + sizeof(int) + 24);

    /// <summary>
    /// What comes back from a wall: a mix of what went towards it from here (<see cref="Near"/>) and of something further from the wall
    /// (<see cref="Far"/>), which may be in the next piece.
    /// </summary>
    private readonly record struct Bounce(int Into, int Near, float NearShare, int Far, float FarShare, sbyte FarCrossing);

    private static int Opposite(int way) => way == 0 ? 0 : way % 2 == 1 ? way + 1 : way - 1;

    /// <summary>What heat is made in a voxel in each step, for <see cref="WallHeat.SameHeat"/>: the temperature rises by 1 in each voxel along x.</summary>
    private double Made(int number) => _wall == WallHeat.SameHeat ? -_speeds[3 * number] : 0;

    public void Start()
    {
        Array.Clear(_now);
        _factor = 1;
        if (_wall == WallHeat.SameTemperature)
        {
            // The fluid 1 above the wall everywhere, at rest.
            for (var number = 0; number < Open; number++)
            {
                _now[number] = RestWeight;
                for (var way = 1; way < Ways; way++)
                    _now[(way * Open) + number] = Weight;
            }
        }
        _energy = _now.Sum();
    }

    /// <summary>
    /// With an inlet: the heat that crosses each boundary between slices across the flow in one step, from the inlet to the outlet, divided
    /// by how fast heat spreads, and the mixed temperature at each boundary. The first is in voxels, as <see cref="Measure"/>. Also how far
    /// the heat that the walls take is from what comes in less what goes out, as a share.
    /// </summary>
    public (double[] Heat, double[] Mixed, double Balance) Crossings()
    {
        var count = _piece.CountX;
        var (carried, flowing) = (new double[count], new double[count]);
        for (var number = 0; number < Open; number++)
        {
            var temperature = 0.0;
            for (var way = 0; way < Ways; way++)
                temperature += _now[(way * Open) + number];
            carried[_plane[number]] += _speeds[3 * number] * temperature;
            flowing[_plane[number]] += _speeds[3 * number];
        }
        var mixed = new double[count + 1];
        mixed[0] = 1;
        for (var x = 1; x < count; x++)
            mixed[x] = ((carried[x - 1] / flowing[x - 1]) + (carried[x] / flowing[x])) / 2;
        mixed[count] = carried[count - 1] / flowing[count - 1];

        // From the numbers after they meet and before they move.
        var saved = _now;
        _now = (double[])saved.Clone();
        for (var number = 0; number < Open; number++)
            Meet(number);
        var heat = new double[count + 1];
        for (var number = 0; number < Open; number++)
        {
            var (x, up, down) = (_plane[number], Open + number, (2 * Open) + number);
            if (x == 0)
                heat[0] += (2 * Weight) - (2 * _now[down]);
            else if (_from[up] != up)
                heat[x] += _now[_from[up]];
            if (x == count - 1)
                heat[count] += _now[up] - _now[down];
            else if (_from[down] != down)
                heat[x + 1] -= _now[_from[down]];
        }
        var taken = 0.0;
        foreach (var (_, near, nearShare, far, farShare, _) in _bounces)
            taken += _now[near] - ((nearShare * _now[near]) + (farShare * _now[far]));
        _now = saved;
        var balance = Math.Abs(taken - (heat[0] - heat[count])) / Math.Abs(taken);
        for (var x = 0; x <= count; x++)
            heat[x] /= _spreading;
        return (heat, mixed, balance);
    }

    /// <summary>One step of time.</summary>
    public void Step()
    {
        // Every voxel meets before any number moves, because a number can come from another block.
        Parallel.For(0, _blocks.Length, _threads, block =>
        {
            var post = 0.0;
            for (var number = block * InBlock; number < Math.Min(Open, (block + 1) * InBlock); number++)
                post += Meet(number);
            _blocks[block] = (post, 0, 0, 0);
        });
        Parallel.For(0, _blocks.Length, _threads, block =>
        {
            var (from, to) = (block * InBlock, Math.Min(Open, (block + 1) * InBlock));
            var (up, down, rest) = (0.0, 0.0, 0.0);
            for (var way = 0; way < Ways; way++)
                for (var number = from; number < to; number++)
                {
                    var into = (way * Open) + number;
                    var it = _now[_from[into]];
                    switch (_crossing[into])
                    {
                        case 1:
                            up += it;
                            break;
                        case -1:
                            down += it;
                            break;
                        default:
                            rest += it;
                            break;
                    }
                    _next[into] = it;
                }
            _blocks[block] = (_blocks[block].Post, up, down, rest);
        });
        var (posts, ups, downs, rests) = (0.0, 0.0, 0.0, 0.0);
        foreach (var (post, up, down, rest) in _blocks)
            (posts, ups, downs, rests) = (posts + post, ups + up, downs + down, rests + rest);
        // What went into walls, and what came back from them.
        foreach (var (into, near, nearShare, far, farShare, farCrossing) in _bounces)
        {
            var (toWall, fromFar) = (_now[near], _now[far]);
            var (kept, farPart) = (nearShare * toWall, farShare * fromFar);
            rests -= _next[into]; // Counted above as a number that stays, which it isn't.
            _next[into] = kept + farPart;
            switch (farCrossing)
            {
                case 1:
                    (rests, ups) = (rests + kept, ups + farPart);
                    break;
                case -1:
                    (rests, downs) = (rests + kept, downs + farPart);
                    break;
                default:
                    rests += kept + farPart;
                    break;
            }
        }
        // The inlet has the temperature 1 halfway between the first voxel and the one before it, as a wall has 0.
        foreach (var (into, back) in _inlets)
            _next[into] = (2 * Weight) - _now[back];
        if (_wall == WallHeat.SameTemperature && !_entry)
        {
            // What crossed an end is scaled so that the heat in the piece stays as it was: up × f² + (rest − before) × f + down = 0.
            var b = rests - posts;
            var root = (b * b) - (4 * ups * downs);
            if (ups > 0 && root >= 0)
                _factor = Math.Max(1, (-b + Math.Sqrt(root)) / (2 * ups));

            // What the ends of the piece brought in: what crossed the upstream one was that much warmer, and what crossed the downstream one cooler.
            _brought = ((_factor - 1) * ups) - ((1 - (1 / _factor)) * downs);
            ScaleCrossings();
            var total = 0.0;
            foreach (var it in _next)
                total += it;
            // Nothing else changes a temperature with none made, so it may be scaled back to where it started.
            if (total > 0)
            {
                var back = _energy / total;
                for (var i = 0; i < _next.Length; i++)
                    _next[i] *= back;
            }
        }
        (_now, _next) = (_next, _now);
    }

    private void ScaleCrossings()
    {
        var (up, down) = (_factor, 1 / _factor);
        Parallel.For(0, _blocks.Length, _threads, block =>
        {
            for (var way = 1; way < 3; way++)
                for (var number = block * InBlock; number < Math.Min(Open, (block + 1) * InBlock); number++)
                {
                    var into = (way * Open) + number;
                    if (_crossing[into] != 0)
                        _next[into] *= _crossing[into] > 0 ? up : down;
                }
        });
        foreach (var (into, _, _, far, farShare, farCrossing) in _bounces)
            if (farCrossing != 0)
                _next[into] += farShare * _now[far] * ((farCrossing > 0 ? up : down) - 1);
    }

    /// <summary>Lets the numbers of one voxel meet, in place. Gives back their sum afterwards.</summary>
    private double Meet(int number)
    {
        var made = Made(number);
        var sum = 0.0;
        for (var way = 0; way < Ways; way++)
            sum += _now[(way * Open) + number];
        // With heat made in the step, the temperature is what is there plus half of that (Guo, Zheng and Shi, 2002).
        var temperature = sum + (made / 2);
        var added = made * (1 - (_evenRate / 2));
        ref var rest = ref _now[number];
        rest += (_evenRate * ((RestWeight * temperature) - rest)) + (RestWeight * added);
        for (var axis = 0; axis < 3; axis++)
        {
            ref var one = ref _now[(((2 * axis) + 1) * Open) + number];
            ref var other = ref _now[(((2 * axis) + 2) * Open) + number];
            var (shared, differs) = ((one + other) / 2, (one - other) / 2);
            shared += (_evenRate * ((Weight * temperature) - shared)) + (Weight * added);
            differs += _oddRate * ((4 * Weight * temperature * _speeds[(3 * number) + axis]) - differs);
            (one, other) = (shared + differs, shared - differs);
        }
        return sum + made;
    }

    /// <summary>
    /// The heat that the walls take from the fluid in one step, divided by how fast heat spreads and by the mixed temperature above the
    /// wall's, averaged along the piece. In voxels: multiplied by the voxel size and by the fluid's conductivity, it is the heat that the walls
    /// of one piece take for each degree.
    /// </summary>
    /// <remarks>The mixed temperature of each slice across the flow is weighted by the speed along x (Shah and London, 1978).</remarks>
    public (double Conductance, double Balance) Measure()
    {
        var (carried, flowing) = (new double[_piece.CountX], new double[_piece.CountX]);
        var made = 0.0;
        for (var number = 0; number < Open; number++)
        {
            var temperature = Made(number) / 2;
            for (var way = 0; way < Ways; way++)
                temperature += _now[(way * Open) + number];
            var along = _speeds[3 * number];
            carried[_plane[number]] += along * temperature;
            flowing[_plane[number]] += along;
            made += Made(number);
        }
        var mixed = 0.0;
        for (var x = 0; x < _piece.CountX; x++)
            mixed += carried[x] / flowing[x];
        mixed /= _piece.CountX;

        // What the walls take in a step: what goes towards them less what comes back, from the numbers before they move.
        var taken = 0.0;
        var saved = _now;
        _now = (double[])saved.Clone();
        for (var number = 0; number < Open; number++)
            Meet(number);
        foreach (var (into, near, nearShare, far, farShare, farCrossing) in _bounces)
        {
            var scale = farCrossing == 0 ? 1 : farCrossing > 0 ? _factor : 1 / _factor;
            taken += _now[near] - ((nearShare * _now[near]) + (farShare * _now[far] * scale));
        }
        _now = saved;
        if (_wall == WallHeat.SameHeat)
            return (made / (_spreading * mixed), Math.Abs(taken - made) / Math.Abs(made)); // Heat is taken out of the fluid where it flows, and the walls give it back.
        return (taken / (_spreading * mixed), Math.Abs(taken - _brought) / Math.Abs(taken)); // What the walls take has to come in through the ends.
    }
}
