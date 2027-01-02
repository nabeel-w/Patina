using System.Numerics;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;

namespace Patina.Solver;

/// <summary>
/// The numbers of one run of <see cref="VoxelFlowSolver"/>. Each open voxel has 19, for what stays and what goes to 18 neighbours, and
/// they are kept as what they differ from a fluid at rest. A step takes them from the neighbours, or back from a wall, and lets them meet.
/// Some of what they hold has no meaning for a flow, but decides exactly where a wall is, and makes a fast flow blow up. So it is kept next
/// to walls and dropped elsewhere (Latt and Chopard, 2006), as far as the speed allows.
/// </summary>
internal sealed class FlowRun
{
    private const int Ways = 19, InBlock = 4096, AtOnce = 128;

    // Each way and the opposite one follow each other. Neither x, y nor z changes in the first.
    private static readonly (int X, int Y, int Z)[] Way =
    [
        (0, 0, 0), (1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1), (1, 1, 0), (-1, -1, 0), (1, -1, 0), (-1, 1, 0),
        (1, 0, 1), (-1, 0, -1), (1, 0, -1), (-1, 0, 1), (0, 1, 1), (0, -1, -1), (0, 1, -1), (0, -1, 1),
    ];

    private const float Rest = 1 / 3f, Straight = 1 / 18f, Slanted = 1 / 36f;

    /// <summary>
    /// How much is kept next to walls, from the most exact to the safest. In a gyroid at a Reynolds number of 135, the first is within 4%
    /// with 24 voxels in a cell, and the last 25% off.
    /// </summary>
    public static readonly (double SlowestAtWall, bool KeepsAtWall)[] Care = [(10, true), (10, false), (5, false), (1, false)];

    // How quickly the force that drives the flow reacts: after about 50 steps.
    private const double Memory = 0.98;

    private readonly FlowPiece _piece;
    private readonly int[] _numbers; // Of each voxel, or -1 for a wall.
    private readonly int[] _from; // For each way, and in it for each open voxel: where its number comes from.
    private readonly (int At, float Share)[] _lid;
    private readonly Slope[] _slopes;
    private readonly bool _isCreeping;
    private readonly ParallelOptions _threads;
    private readonly (double Sum, double Energy, float Most)[] _blocks;
    private readonly bool[] _atWall;
    private float[] _now, _next;
    private float _evenRate, _oddRate, _wallRate, _wallKeeps, _lidSpeed;
    private double _wanted, _force, _before;

    public FlowRun(FlowPiece piece, bool isCreeping, int? threads, CancellationToken cancel)
    {
        (_piece, _isCreeping) = (piece, isCreeping);
        var depths = piece.Depths;
        _numbers = new int[depths.Length];
        for (var at = 0; at < depths.Length; at++)
            _numbers[at] = depths[at] > 0 ? Open++ : -1;
        if (!piece.HasLid && !GoesThrough(cancel))
            throw new SolverException("Nothing gets from one end of this piece to the other, so no pressure can drive a flow through it.");
        _from = new int[Ways * Open];
        (_now, _next) = (new float[Ways * Open], new float[Ways * Open]);
        _blocks = new (double, double, float)[(Open + InBlock - 1) / InBlock];
        _threads = new ParallelOptions { MaxDegreeOfParallelism = _blocks.Length == 1 ? 1 : threads ?? Environment.ProcessorCount };
        _atWall = new bool[Open];
        var (lid, slopes, walls) = (new List<(int, float)>(), new List<Slope>(), 0L);
        for (var z = 0; z < piece.CountZ; z++)
        {
            cancel.ThrowIfCancellationRequested();
            for (var y = 0; y < piece.CountY; y++)
                for (var x = 0; x < piece.CountX; x++)
                {
                    var here = x + (piece.CountX * (y + (piece.CountY * z)));
                    var number = _numbers[here];
                    if (number < 0)
                        continue;
                    for (var way = 0; way < Ways; way++)
                    {
                        var other = Number(x - Way[way].X, y - Way[way].Y, z - Way[way].Z);
                        _from[(way * Open) + number] = other >= 0 ? (way * Open) + other : (Opposite(way) * Open) + number;
                        _atWall[number] |= other < 0;
                        if (other < 0 && way is > 0 and < 7)
                            walls++;
                        // Behind it there has to be fluid, or the wall stays halfway.
                        if (other < 0 && Voxel(x - Way[way].X, y - Way[way].Y, z - Way[way].Z) is >= 0 and var wall && Number(x + Way[way].X, y + Way[way].Y, z + Way[way].Z) is >= 0 and var behind)
                            slopes.Add(Between(number, behind, Opposite(way), depths[here] / (depths[here] - depths[wall])));
                        // What a moving wall sends back takes some of its speed with it.
                        if (piece.HasLid && other < 0 && z - Way[way].Z == piece.CountZ && Way[way].X != 0)
                            lid.Add(((Opposite(way) * Open) + number, 6 * Slanted * Way[way].X));
                    }
                }
        }
        (_lid, _slopes) = ([.. lid], [.. slopes]);
        // Steps on a slanted wall have more surface than the wall: on average over all directions, half as much again.
        HydraulicDiameter = 4.0 * Open / Math.Max(1, walls / 1.5);
    }

    public int Open { get; }

    public double HydraulicDiameter { get; }

    /// <summary>The highest speed in the last step, in voxels per step.</summary>
    public float MostSpeed { get; private set; }

    /// <summary>
    /// About, because how many walls there are isn't known yet. It counts the speeds that <see cref="VoxelFlowSolver"/> keeps to see whether
    /// they have settled: three numbers for each open voxel, twice.
    /// </summary>
    public static long BytesFor(FlowPiece piece) =>
        (piece.OpenVoxels * (((long)Ways * ((2 * sizeof(float)) + sizeof(int))) + 48 + (2 * 3 * sizeof(float)))) + (sizeof(int) * (long)piece.Depths.Length);

    /// <summary>What a wall sends back if it isn't halfway between two voxels: a mix of the number at one place and at another.</summary>
    private readonly record struct Slope(int At, int Other, float Share, float OtherShare);

    /// <param name="way">Towards the wall.</param>
    /// <param name="behind">The voxel on the other side.</param>
    /// <param name="share">How far away the wall is, as a share of the way to the next voxel.</param>
    private Slope Between(int number, int behind, int way, float share) => share < 0.5f
        ? new((way * Open) + number, (way * Open) + behind, 2 * share, 1 - (2 * share))
        : new((way * Open) + number, (Opposite(way) * Open) + number, 1 / (2 * share), 1 - (1 / (2 * share)));

    private static int Opposite(int way) => way == 0 ? 0 : way % 2 == 1 ? way + 1 : way - 1;

    /// <summary>Whether the first layer along x is connected to the last one inside the piece.</summary>
    private bool GoesThrough(CancellationToken cancel)
    {
        var (seen, waiting) = (new bool[_numbers.Length], new Stack<(int X, int Y, int Z)>());
        void Visit(int x, int y, int z)
        {
            if (x < 0 || x >= _piece.CountX || Voxel(x, y, z) is not (>= 0 and var at) || _numbers[at] < 0 || seen[at])
                return;
            seen[at] = true;
            waiting.Push((x, (y + _piece.CountY) % _piece.CountY, (z + _piece.CountZ) % _piece.CountZ));
        }
        for (var z = 0; z < _piece.CountZ; z++)
            for (var y = 0; y < _piece.CountY; y++)
                Visit(0, y, z);
        cancel.ThrowIfCancellationRequested();
        while (waiting.TryPop(out var at))
        {
            if (at.X == _piece.CountX - 1)
                return true;
            for (var way = 1; way < 7; way++)
                Visit(at.X + Way[way].X, at.Y + Way[way].Y, at.Z + Way[way].Z);
        }
        return false;
    }

    private int Number(int x, int y, int z) => Voxel(x, y, z) is >= 0 and var at ? _numbers[at] : -1;

    /// <summary>Which one it is in the box, or -1 outside it.</summary>
    private int Voxel(int x, int y, int z)
    {
        var (a, b, c) = (FlowPiece.Next(x, _piece.CountX, !_piece.HasLid), FlowPiece.Next(y, _piece.CountY, _piece.RepeatsAcross), FlowPiece.Next(z, _piece.CountZ, _piece.RepeatsAcross && !_piece.HasLid));
        return a < 0 || b < 0 || c < 0 ? -1 : a + (_piece.CountX * (b + (_piece.CountY * c)));
    }

    /// <param name="speed">The average speed that the flow is held at, or that of the lid, in voxels per step.</param>
    /// <param name="viscosity">In voxels² per step.</param>
    /// <param name="care">Which of <see cref="Care"/>.</param>
    public void Start(double speed, double viscosity, int care)
    {
        Array.Clear(_now);
        MostSpeed = 0;
        var (slowest, keeps) = Care[care];
        var slow = (3 * viscosity) + 0.5;
        var exact = 0.5 + (VoxelFlowSolver.Magic / (slow - 0.5));
        (_evenRate, _oddRate) = ((float)(1 / slow), (float)(1 / Math.Min(1, exact)));
        _wallRate = (float)(1 / Math.Min(slowest, exact));
        _wallKeeps = keeps ? 1 - _evenRate : 0;
        (_wanted, _force, _before) = (_piece.HasLid ? 0 : speed, 0, 0);
        _lidSpeed = (float)speed;
        // A little disorder, the same in every run. Without it, an even shape can keep a flow that would soon break up in a real one.
        for (var number = 0; number < Open; number++)
        {
            var mixed = (uint)number * 2654435761u;
            for (var axis = 0; axis < 3; axis++)
            {
                mixed = (mixed ^ (mixed >> 15)) * 2246822519u;
                var push = (float)(speed * 0.1 * ((mixed / (double)uint.MaxValue) - 0.5));
                _now[(((2 * axis) + 1) * Open) + number] = push / 2;
                _now[(((2 * axis) + 2) * Open) + number] = -push / 2;
            }
        }
        Push();
    }

    /// <summary>One step of time. Gives back the force on each open voxel that drove it, in voxels per step².</summary>
    public double Step()
    {
        var force = (float)_force;
        Parallel.For(0, _blocks.Length, _threads, block =>
            _blocks[block] = Meet(block * InBlock, Math.Min(Open, (block + 1) * InBlock), force));
        (_now, _next) = (_next, _now);
        Push();
        var (sum, energy, most) = (0.0, 0.0, 0f);
        foreach (var block in _blocks)
            (sum, energy, most) = (sum + block.Sum, energy + block.Energy, MathF.Max(most, block.Most));
        MostSpeed = float.IsNaN(most) || double.IsNaN(sum) ? float.PositiveInfinity : MathF.Sqrt(most);
        if (_piece.HasLid)
            return energy; // Nothing goes through, so there is no pressure to settle.
        // Holds the average speed: what is missing, and how that changes.
        var missing = _wanted - (sum / Open);
        const double slow = (1 - Memory) * (1 - Memory), quick = 1 - (Memory * Memory);
        _force += (slow * missing) + (quick * (missing - _before));
        _before = missing;
        return force;
    }

    /// <summary>Changes what waits at the walls to be sent back. Nothing else reads those numbers, so the order doesn't matter.</summary>
    private void Push()
    {
        const int atOnce = 16_384;
        Parallel.For(0, (_slopes.Length + atOnce - 1) / atOnce, _threads, block =>
        {
            foreach (var (at, other, share, otherShare) in _slopes.AsSpan(block * atOnce, Math.Min(atOnce, _slopes.Length - (block * atOnce))))
                _now[at] = (share * _now[at]) + (otherShare * _now[other]);
        });
        foreach (var (at, share) in _lid)
            _now[at] += share * _lidSpeed;
    }

    /// <summary>The speed along x.</summary>
    public double SpeedAt(int x, int y, int z)
    {
        var number = _numbers[x + (_piece.CountX * (y + (_piece.CountY * z)))];
        if (number < 0)
            return 0;
        var sum = _force / 2;
        for (var way = 1; way < Ways; way++)
            sum += Way[way].X * _now[_from[(way * Open) + number]];
        return sum;
    }

    /// <summary>
    /// The speed in each open voxel along x, y and z, one after the other, divided by <paramref name="scale"/>. The voxels are numbered as in
    /// <see cref="FlowHeatRun"/>: those of <see cref="FlowPiece.Depths"/> above 0, in order.
    /// </summary>
    public float[] Velocities(double scale)
    {
        var all = new float[3 * Open];
        for (var number = 0; number < Open; number++)
        {
            var (x, y, z) = (_force / 2, 0.0, 0.0);
            for (var way = 1; way < Ways; way++)
            {
                var it = _now[_from[(way * Open) + number]];
                (x, y, z) = (x + (Way[way].X * it), y + (Way[way].Y * it), z + (Way[way].Z * it));
            }
            (all[3 * number], all[(3 * number) + 1], all[(3 * number) + 2]) = ((float)(x / scale), (float)(y / scale), (float)(z / scale));
        }
        return all;
    }

    /// <summary>Adds the speed in each open voxel along x, y and z, times <paramref name="share"/>, to <paramref name="into"/>, numbered as in <see cref="Velocities"/>.</summary>
    public void AddVelocities(float[] into, double share)
    {
        for (var number = 0; number < Open; number++)
        {
            var (x, y, z) = (_force / 2, 0.0, 0.0);
            for (var way = 1; way < Ways; way++)
            {
                var it = _now[_from[(way * Open) + number]];
                (x, y, z) = (x + (Way[way].X * it), y + (Way[way].Y * it), z + (Way[way].Z * it));
            }
            into[3 * number] += (float)(x * share);
            into[(3 * number) + 1] += (float)(y * share);
            into[(3 * number) + 2] += (float)(z * share);
        }
    }

    private (double Sum, double Energy, float Most) Meet(int from, int to, float force)
    {
        Span<float> space = stackalloc float[Ways * AtOnce], rates = stackalloc float[AtOnce], keeps = stackalloc float[AtOnce];
        var (sum, energy, most) = (0.0, 0.0, 0f);
        for (var start = from; start < to; start += AtOnce)
        {
            var count = Math.Min(AtOnce, to - start);
            // The last ones are filled up with zeros, so that they always fit.
            if (count < AtOnce)
                space.Clear();
            for (var way = 0; way < Ways; way++)
            {
                var into = space.Slice(way * AtOnce, count);
                var places = _from.AsSpan((way * Open) + start, count);
                for (var i = 0; i < into.Length; i++)
                    into[i] = _now[places[i]];
            }
            for (var i = 0; i < count; i++)
                (rates[i], keeps[i]) = _atWall[start + i] ? (_wallRate, _wallKeeps) : (_oddRate, 0);
            var (some, squares, highest) = Meet(space, rates, keeps, force);
            // The empty ones feel the force too.
            var empty = (AtOnce - count) * (force / 2.0);
            (sum, energy, most) = (sum + some - empty, energy + squares - (empty * (force / 2.0)), highest > most || float.IsNaN(highest) ? highest : most);
            for (var way = 0; way < Ways; way++)
                space.Slice(way * AtOnce, count).CopyTo(_next.AsSpan((way * Open) + start, count));
        }
        return (sum, energy, most);
    }

    /// <summary>Lets the numbers of some voxels meet. Gives back the sum of their speeds along x, the sum of all speeds squared, and the highest of those.</summary>
    private (double Sum, double Energy, float Most) Meet(Span<float> space, ReadOnlySpan<float> rates, ReadOnlySpan<float> keeps, float force)
    {
        var all = MemoryMarshal.Cast<float, Vector<float>>(space);
        var step = AtOnce / Vector<float>.Count;
        ref var f = ref MemoryMarshal.GetReference(all);
        var (sums, energy, most) = (Vector<float>.Zero, Vector<float>.Zero, Vector<float>.Zero);
        var inertia = _isCreeping ? 0f : 1f;
        var even = new Vector<float>(_evenRate);
        var odds = MemoryMarshal.Cast<float, Vector<float>>(rates);
        var kepts = MemoryMarshal.Cast<float, Vector<float>>(keeps);
        var pushEven = (1 - (0.5f * _evenRate)) * force * inertia;
        for (var i = 0; i < step; i++)
        {
            ref var at = ref Unsafe.Add(ref f, i);
            Vector<float> F(ref Vector<float> first, int way) => Unsafe.Add(ref first, way * step);
            var odd = odds[i];
            var pushOdd = (Vector<float>.One - (odd * 0.5f)) * (3 * force);
            var rest = at;
            var pressure = rest;
            for (var way = 1; way < Ways; way++)
                pressure += F(ref at, way);
            var x = F(ref at, 1) - F(ref at, 2) + (F(ref at, 7) - F(ref at, 8)) + (F(ref at, 9) - F(ref at, 10)) + (F(ref at, 11) - F(ref at, 12)) + (F(ref at, 13) - F(ref at, 14));
            var y = F(ref at, 3) - F(ref at, 4) + (F(ref at, 7) - F(ref at, 8)) - (F(ref at, 9) - F(ref at, 10)) + (F(ref at, 15) - F(ref at, 16)) + (F(ref at, 17) - F(ref at, 18));
            var z = F(ref at, 5) - F(ref at, 6) + (F(ref at, 11) - F(ref at, 12)) - (F(ref at, 13) - F(ref at, 14)) + (F(ref at, 15) - F(ref at, 16)) - (F(ref at, 17) - F(ref at, 18));
            x += new Vector<float>(force / 2);
            sums += x;
            var squares = (x * x) + (y * y) + (z * z);
            energy += squares;
            most = Vector.Max(most, squares);
            // The speeds only appear squared where inertia is counted.
            var still = pressure - (squares * (1.5f * inertia));
            var push = x * (3 * pushEven);
            // What friction adds to the numbers. The part that stands for shear always stays, and the rest only next to a wall.
            var (xx, yy, zz) = (Along(ref at, 1), Along(ref at, 3), Along(ref at, 5));
            var (xyUp, xyDown, xzUp, xzDown, yzUp, yzDown) = (Along(ref at, 7), Along(ref at, 9), Along(ref at, 11), Along(ref at, 13), Along(ref at, 15), Along(ref at, 17));
            var third = new Vector<float>(1 / 3f);
            xx += xyUp + xyDown + xzUp + xzDown - (still * third) - (x * x * inertia);
            yy += xyUp + xyDown + yzUp + yzDown - (still * third) - (y * y * inertia);
            zz += xzUp + xzDown + yzUp + yzDown - (still * third) - (z * z * inertia);
            var xy = xyUp - xyDown - (x * y * inertia);
            var xz = xzUp - xzDown - (x * z * inertia);
            var yz = yzUp - yzDown - (y * z * inertia);
            var mean = (xx + yy + zz) * third;
            var kept = new Vector<float>(4.5f);
            var stays = Vector<float>.One - even;
            var rests = kepts[i];
            (xx, yy, zz) = ((xx - mean) * kept, (yy - mean) * kept, (zz - mean) * kept);
            (xy, xz, yz) = (xy * kept * 2, xz * kept * 2, yz * kept * 2);
            at = ((still - push) * Rest) + (rests * (rest - (still * Rest)));
            Pair(ref at, 1, x, xx, 1, Straight);
            Pair(ref at, 3, y, yy, 0, Straight);
            Pair(ref at, 5, z, zz, 0, Straight);
            Pair(ref at, 7, x + y, xx + yy + xy, 1, Slanted);
            Pair(ref at, 9, x - y, xx + yy - xy, 1, Slanted);
            Pair(ref at, 11, x + z, xx + zz + xz, 1, Slanted);
            Pair(ref at, 13, x - z, xx + zz - xz, 1, Slanted);
            Pair(ref at, 15, y + z, yy + zz + yz, 0, Slanted);
            Pair(ref at, 17, y - z, yy + zz - yz, 0, Slanted);

            [MethodImpl(MethodImplOptions.AggressiveInlining)]
            Vector<float> Along(ref Vector<float> first, int way) => F(ref first, way) + F(ref first, way + 1);

            // One way and its opposite: what they share comes from pressure, speed and shear, and what they differ in relaxes at its own rate.
            [MethodImpl(MethodImplOptions.AggressiveInlining)]
            void Pair(ref Vector<float> first, int way, Vector<float> along, Vector<float> shear, float forced, float weight)
            {
                ref var one = ref Unsafe.Add(ref first, way * step);
                ref var other = ref Unsafe.Add(ref first, (way + 1) * step);
                var settled = (still + (along * along * (4.5f * inertia))) * weight;
                var sheared = shear * weight;
                var shared = settled + (sheared * stays) + (rests * (((one + other) * 0.5f) - settled - sheared)) + (((along * (9 * forced * pushEven)) - push) * weight);
                var differs = (one - other) * 0.5f;
                differs -= odd * (differs - (along * (3 * weight)));
                differs += pushOdd * (forced * weight);
                one = shared + differs;
                other = shared - differs;
            }
        }
        var highest = 0f;
        for (var i = 0; i < Vector<float>.Count; i++)
            highest = most[i] > highest || float.IsNaN(most[i]) ? most[i] : highest;
        return (Vector.Sum(sums), Vector.Sum(energy), highest);
    }
}
