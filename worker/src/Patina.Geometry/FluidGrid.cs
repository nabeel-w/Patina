using System.Numerics;

namespace Patina.Geometry;

/// <summary>
/// Every point of the voxel grid in the box around a part, with a few empty points around it, as solid, empty or in doubt. A
/// search spreads from point to point here. Points are numbered along x, then y, then z.
/// </summary>
internal sealed class FluidGrid
{
    // What a point is. Exactly one of the first three.
    public const byte Empty = 1, Doubt = 2, Solid = 4, NotSolid = Empty | Doubt;

    /// <summary>In the shape of a named opening of any fluid.</summary>
    public const byte AnyCap = 8;

    // Which fluid was marked there, counted from 1, in the highest four bits.
    private const int OwnerShift = 4;

    // Notes for the fluid that is being looked at.
    public const byte CapIn = 1, CapOut = 2, Cap = CapIn | CapOut, Outside = 4, Air = 8, Inside = 16, Maybe = 32, Seen = 64, Front = 128;

    // Notes for the walls, once all fluids have been followed: right beside the outside at a mouth, one step in, and two steps in.
    public const byte Edge = 1, NearEdge = 2, Rim = 4;

    /// <summary>
    /// In voxels. A surface this close to a point goes through it, as far as single precision can tell. The exported surface may
    /// then leave a crack there, or none.
    /// </summary>
    private const float Noise = 0.01f;

    // Enough that no search has to look whether it is still in the box.
    private const int Margin = 3;

    // An opening stops this far from the outermost points, so that they are always outside, and so are those beside any fluid.
    private const int FromRim = 2;

    /// <summary>Six bytes are kept for each point, so that a build with the default 4 GB still fits.</summary>
    public const long MostPoints = 250_000_000;

    private readonly DistanceField _solid;
    private readonly int _lowX, _lowY, _lowZ;
    private readonly int[] _faces, _all;
    private int[] _current = new int[1 << 14], _next = new int[1 << 14];
    private int[]? _numbers;

    public FluidGrid(DistanceField solid, IReadOnlyList<DistanceField> spaces, CancellationToken cancel)
    {
        _solid = solid;
        var box = solid.Box;
        (_lowX, _lowY, _lowZ) = (box.LowX - Margin, box.LowY - Margin, box.LowZ - Margin);
        (CountX, CountY, CountZ) = (box.HighX + Margin - _lowX, box.HighY + Margin - _lowY, box.HighZ + Margin - _lowZ);
        Layer = CountX * CountY;
        var count = (long)CountX * CountY * CountZ;
        if (count > MostPoints)
            throw new PartException($"The part has {count / 1e6:0} million voxel points in the box around it, too many to follow its fluids. Use a larger voxel size.");
        (What, Notes) = (new byte[count], new byte[count]);
        _faces = [-1, 1, -CountX, CountX, -Layer, Layer];
        _all = [.. from z in Enumerable.Range(-1, 3) from y in Enumerable.Range(-1, 3) from x in Enumerable.Range(-1, 3)
                   where x != 0 || y != 0 || z != 0 select x + (y * CountX) + (z * Layer)];
        Parallel.For(0, CountZ, new ParallelOptions { CancellationToken = cancel }, k =>
        {
            var at = k * Layer;
            for (var j = 0; j < CountY; j++)
            {
                for (var i = 0; i < CountX; i++, at++)
                {
                    var (x, y, z) = (i + _lowX, j + _lowY, k + _lowZ);
                    var what = Kind(x, y, z);
                    // Not on the outermost points, so that everything around a fluid's point is still in the box.
                    if (what != Solid && !IsRim(i, j, k))
                    {
                        // Two marks that touch can both hold a point by a hundredth of a voxel. Then it doesn't matter which one it is.
                        for (var fluid = 0; fluid < spaces.Count && what >> OwnerShift == 0; fluid++)
                            if (spaces[fluid].At(x, y, z) < 0)
                                what |= (byte)((fluid + 1) << OwnerShift);
                    }
                    What[at] = what;
                }
            }
        });
    }

    public int CountX { get; }

    public int CountY { get; }

    public int CountZ { get; }

    /// <summary>How many points further the next one along z is.</summary>
    public int Layer { get; }

    public byte[] What { get; }

    public byte[] Notes { get; }

    /// <summary>One number for each point, for whoever needs one. It keeps what the last one left.</summary>
    public int[] Numbers => _numbers ??= new int[What.Length];

    /// <summary>The six points that share a face with one, as differences.</summary>
    public ReadOnlySpan<int> Faces => _faces;

    /// <summary>The 26 points around one, which share at least a corner.</summary>
    public ReadOnlySpan<int> All => _all;

    public float VoxelSizeMm => _solid.VoxelSizeMm;

    public int OwnerOf(int at) => What[at] >> OwnerShift;

    public (int X, int Y, int Z) Split(int at) => (at % CountX, at % Layer / CountX, at / Layer);

    /// <summary>Where a point is on one axis: 0 for x, 1 for y, 2 for z.</summary>
    public int On(int at, int axis) => axis == 0 ? at % CountX : axis == 1 ? at % Layer / CountX : at / Layer;

    public Vector3 PlaceMm(int at)
    {
        var (x, y, z) = Split(at);
        return new Vector3(x + _lowX, y + _lowY, z + _lowZ) * VoxelSizeMm;
    }

    public Vector3 PlaceMm(Vector3 point) => (point + new Vector3(_lowX, _lowY, _lowZ)) * VoxelSizeMm;

    /// <summary>The point nearest to a place, which may be outside the box.</summary>
    public (int X, int Y, int Z) Nearest(Vector3 mm)
    {
        var it = mm / VoxelSizeMm;
        return ((int)MathF.Round(it.X) - _lowX, (int)MathF.Round(it.Y) - _lowY, (int)MathF.Round(it.Z) - _lowZ);
    }

    public int Number(int x, int y, int z) => x + (y * CountX) + (z * Layer);

    public bool Holds(int x, int y, int z) => x >= 0 && y >= 0 && z >= 0 && x < CountX && y < CountY && z < CountZ;

    private bool IsRim(int x, int y, int z, int width = 1) =>
        x < width || y < width || z < width || x >= CountX - width || y >= CountY - width || z >= CountZ - width;

    /// <summary>To the surface, in voxels, at most 3. A rough number: a shape function can give any scale.</summary>
    public float ClearVoxels(int at)
    {
        var (x, y, z) = Split(at);
        return Math.Clamp(_solid.At(x + _lowX, y + _lowY, z + _lowZ) / VoxelSizeMm, 0, 3);
    }

    /// <summary>
    /// By the sign, except where the surface goes through the point. That is judged by where the surface crosses the lines to the
    /// points around it, and not by the number alone, which a shape function can make as small as it likes.
    /// </summary>
    private byte Kind(int x, int y, int z)
    {
        var here = _solid.At(x, y, z);
        if (MathF.Abs(here) > Noise * VoxelSizeMm)
            return here > 0 ? Empty : Solid;
        for (var i = -1; i <= 1; i++)
        {
            for (var j = -1; j <= 1; j++)
            {
                for (var k = -1; k <= 1; k++)
                {
                    var other = _solid.At(x + i, y + j, z + k);
                    if (other >= 0 == here < 0 && here / (here - other) * MathF.Sqrt((i * i) + (j * j) + (k * k)) <= Noise)
                        return Doubt;
                }
            }
        }
        return here >= 0 ? Empty : Solid; // The surface has nothing where 0 is only next to open points.
    }

    /// <summary>Notes the points that aren't solid in an opening, and those up to 2 further steps through what isn't solid.</summary>
    /// <remarks>
    /// Rounding can put a channel's own wall up to a voxel outside a mark that has the same shape. Without the steps, the search
    /// would get past the mark along the wall.
    /// </remarks>
    /// <returns>All of them.</returns>
    public PointList MarkCap(DistanceField opening, byte note)
    {
        var box = opening.Box;
        var found = new PointList();
        for (var z = Math.Max(box.LowZ - _lowZ, FromRim); z < Math.Min(box.HighZ - _lowZ, CountZ - FromRim); z++)
            for (var y = Math.Max(box.LowY - _lowY, FromRim); y < Math.Min(box.HighY - _lowY, CountY - FromRim); y++)
                for (var x = Math.Max(box.LowX - _lowX, FromRim); x < Math.Min(box.HighX - _lowX, CountX - FromRim); x++)
                    if (opening.At(x + _lowX, y + _lowY, z + _lowZ) < 0 && (What[Number(x, y, z)] & NotSolid) != 0)
                        found.Add(Number(x, y, z));
        foreach (var at in found.Span)
            Notes[at] |= note;
        for (int step = 0, start = 0; step < 2; step++)
        {
            for (var (i, end) = (start, start = found.Count); i < end; i++)
            {
                foreach (var way in _all)
                {
                    var at = found[i] + way;
                    if ((What[at] & NotSolid) == 0 || (Notes[at] & note) != 0)
                        continue;
                    var (x, y, z) = Split(at);
                    if (IsRim(x, y, z, FromRim))
                        continue;
                    Notes[at] |= note;
                    found.Add(at);
                }
            }
        }
        return found;
    }

    /// <summary>Whether it is one of the outermost points, which are always empty and outside.</summary>
    public bool IsRim(int at)
    {
        var (x, y, z) = Split(at);
        return IsRim(x, y, z);
    }

    /// <summary>Whether any of the points around one has any of these notes.</summary>
    public bool IsBeside(int at, byte notes)
    {
        foreach (var way in _all)
            if ((Notes[at + way] & notes) != 0)
                return true;
        return false;
    }

    /// <summary>
    /// Spreads from some points to every one that can be reached through allowed ones, and notes them.
    /// </summary>
    /// <param name="starts">Those that aren't allowed or are already noted are left out.</param>
    /// <param name="allowed">What a point may be, as in <see cref="What"/>.</param>
    /// <param name="blocked">Points with any of these notes are not entered.</param>
    /// <param name="note">Written on each point. It blocks too.</param>
    /// <param name="corners">Also over edges and corners, and not only through faces.</param>
    /// <param name="into">Gets every point that was reached, nearest first.</param>
    /// <param name="until">Stops beside the first point with any of these notes, and returns it.</param>
    /// <returns>The point that <paramref name="until"/> asks for, or -1.</returns>
    public int Spread(IEnumerable<int> starts, byte allowed, byte blocked, byte note, bool corners, CancellationToken cancel, PointList? into = null, byte until = 0)
    {
        var (what, notes, ways, stop) = (What, Notes, corners ? _all : _faces, (byte)(blocked | note));
        var count = 0;
        foreach (var at in starts)
        {
            if ((what[at] & allowed) == 0 || (notes[at] & stop) != 0)
                continue;
            notes[at] |= note;
            Add(ref _current, ref count, at);
            into?.Add(at);
        }
        while (count > 0)
        {
            cancel.ThrowIfCancellationRequested();
            var found = 0;
            for (var i = 0; i < count; i++)
            {
                var from = _current[i];
                foreach (var way in ways)
                {
                    var at = from + way;
                    // Only the outermost points have neighbours outside the array, or on the other side of the box.
                    if ((uint)at >= (uint)what.Length)
                        continue;
                    if ((notes[at] & until) != 0)
                        return at;
                    if ((what[at] & allowed) == 0 || (notes[at] & stop) != 0)
                        continue;
                    notes[at] |= note;
                    Add(ref _next, ref found, at);
                    into?.Add(at);
                }
            }
            (_current, _next, count) = (_next, _current, found);
        }
        return -1;
    }

    /// <summary>
    /// Spreads through a fluid's space like <see cref="Spread"/>, but also on into its openings, and beyond them, as far as the part is
    /// around it. Only there it has to ask what is outside, which takes long, so it asks for many points at once.
    /// </summary>
    /// <param name="isOutside">Asked once for each point that is in an opening or that the outside leads to.</param>
    /// <param name="air">Gets the points that are outside, noted as <see cref="Air"/>.</param>
    public void SpreadInside(IEnumerable<int> starts, byte allowed, byte note, bool corners, Func<int, bool> isOutside, PointList into, PointList air, CancellationToken cancel)
    {
        var (what, notes, ways, stop) = (What, Notes, corners ? _all : _faces, (byte)(note | Air | Seen));
        var (count, asked, answers) = (0, new PointList(), Array.Empty<bool>());
        foreach (var at in starts)
            Reach(at);
        Ask();
        while (count > 0)
        {
            cancel.ThrowIfCancellationRequested();
            (_current, _next) = (_next, _current);
            var end = count;
            count = 0;
            for (var i = 0; i < end; i++)
                foreach (var way in ways)
                    if ((uint)(_current[i] + way) < (uint)what.Length)
                        Reach(_current[i] + way);
            Ask();
        }

        void Reach(int at)
        {
            if ((what[at] & allowed) == 0 || (notes[at] & stop) != 0)
                return;
            if ((notes[at] & (Cap | Outside)) == 0 || (notes[at] & Inside) != 0)
            {
                Take(at);
                return;
            }
            notes[at] |= Seen;
            asked.Add(at);
        }

        void Take(int at)
        {
            notes[at] |= note;
            Add(ref _next, ref count, at);
            into.Add(at);
        }

        void Ask()
        {
            if (answers.Length < asked.Count)
                answers = new bool[asked.Count * 2];
            if (asked.Count > 0)
                Parallel.For(0, asked.Count, new ParallelOptions { CancellationToken = cancel }, i => answers[i] = isOutside(asked[i]));
            for (var i = 0; i < asked.Count; i++)
            {
                notes[asked[i]] &= unchecked((byte)~Seen);
                if (!answers[i])
                    Take(asked[i]);
                else
                {
                    notes[asked[i]] |= Air;
                    air.Add(asked[i]);
                }
            }
            asked.Clear();
        }
    }

    private static void Add(ref int[] list, ref int count, int value)
    {
        if (count == list.Length)
            Array.Resize(ref list, count * 2);
        list[count++] = value;
    }
}

/// <summary>A list of points that can grow to many millions without boxing or a copy for each reader.</summary>
internal sealed class PointList
{
    private int[] _points = new int[1 << 12];

    public int Count { get; private set; }

    public ReadOnlySpan<int> Span => _points.AsSpan(0, Count);

    public int this[int index] => _points[index];

    public void Add(int point)
    {
        if (Count == _points.Length)
            Array.Resize(ref _points, Count * 2);
        _points[Count++] = point;
    }

    public void Clear() => Count = 0;

    public IEnumerable<int> Each()
    {
        for (var i = 0; i < Count; i++)
            yield return _points[i];
    }
}
