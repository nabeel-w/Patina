using System.Numerics;
using PicoGK;

namespace Patina.Sdk;

/// <summary>
/// A box filled with a gyroid, with a solid rim on every face and holes for the powder to come out. The gyroid is stretched a
/// little so that it lines up with the faces. Pockets that powder couldn't leave are filled.
/// </summary>
/// <param name="min">Lowest corner of the box, in mm.</param>
/// <param name="max">Highest corner of the box, in mm.</param>
/// <param name="cell">
/// Size of one cell, in mm. Half cells have to fit exactly, so the real size can be up to a sixth smaller or a quarter larger. It
/// is closest when the space inside the rim is a whole number of half cells.
/// </param>
/// <param name="wall">Thickness of the gyroid's walls, in mm. At most 0.35 of the real cell, or its channels close.</param>
public sealed class GyroidBlock(Vector3 min, Vector3 max, float cell, float wall)
{
    /// <summary>Thickness of the solid rim, in mm.</summary>
    public float Rim { get; init; } = 2;

    /// <summary>Largest width of the drain holes, in mm. They are narrower where the channels are.</summary>
    public float Drain { get; init; } = 2;

    /// <summary>
    /// The two opposite faces with drain holes: 0 for x, 1 for y and 2 for z. Each has one hole for each of the gyroid's two
    /// channels. Leave both faces open to the air, and choose sides rather than the bottom, where a hole leaves walls hanging.
    /// </summary>
    public int DrainAxis { get; init; }

    /// <summary>Builds the block. Join it to other shapes with an overlap, because shapes that only touch stay apart.</summary>
    public Voxels Build(Library lib)
    {
        ArgumentNullException.ThrowIfNull(lib);
        var inside = max - min - new Vector3(2 * Rim);
        if (!(cell > 0) || !(wall > 0) || !(Rim > 0) || !(Drain > 0) || DrainAxis is < 0 or > 2)
            throw new ArgumentException("A gyroid block needs a cell, wall, rim and drain above 0 mm, and a drain axis of 0, 1 or 2.");
        if (!(Math.Min(inside.X, Math.Min(inside.Y, inside.Z)) >= cell))
            throw new ArgumentException($"A gyroid block needs room for one {cell} mm cell inside its rim in every direction. Make it larger, or the cell smaller.");
        if (Math.Min(wall, Rim) < LeastVoxelsAcross * lib.fVoxelSize)
            throw new ArgumentException($"The walls and the rim of a gyroid block need to be at least {LeastVoxelsAcross * lib.fVoxelSize:0.##} mm thick with {lib.fVoxelSize:0.###} mm voxels. Make them thicker, or use smaller voxels.");
        var real = Math.Min(RealCell(inside.X, cell), Math.Min(RealCell(inside.Y, cell), RealCell(inside.Z, cell)));
        if (wall > MostWall * real)
            throw new ArgumentException($"Half cells have to fit this block exactly, which makes them {real:0.##} mm. That needs walls of at most {MostWall * real:0.##} mm, or its channels close.");
        var shape = new Shape(min, max, inside, cell, wall, Rim, Drain, DrainAxis, lib.fVoxelSize);
        return new Voxels(lib, shape, new BBox3(min - new Vector3(cell), max + new Vector3(cell)));
    }

    /// <summary>One face of the rim, with its drain holes left out, to mark as a region.</summary>
    /// <param name="direction">Where the face looks, along one axis: Vector3.UnitZ for the top, -Vector3.UnitZ for the bottom.</param>
    public Voxels Face(Library lib, Vector3 direction) => Solid.Face(lib, "a gyroid block", min, max, direction);

    private const float MostWall = GyroidSurface.MostWall;
    private const float LeastVoxelsAcross = Solid.LeastVoxelsAcross;

    private static float RealCell(float length, float cell) => 2 * length / MathF.Round(2 * length / cell);

    private sealed class Shape : IImplicit
    {
        // Blocks whose channels were open lost 4% of their open space at most.
        private const double MostFilled = 0.1;

        private readonly Vector3 _centre, _half, _halfInside;
        private readonly GyroidSurface _gyroid;
        private readonly float _wall, _voxel;
        private readonly int _axis;
        private readonly List<(Vector3 At, float Radius)> _holes = [];

        // The voxels of the box that are open, and which of those the powder can leave.
        private readonly int _x, _y, _z, _countX, _countY, _countZ;
        private readonly bool[] _isPocket;

        public Shape(Vector3 min, Vector3 max, Vector3 inside, float cell, float wall, float rim, float drain, int axis, float voxel)
        {
            (_centre, _half, _halfInside) = ((min + max) / 2, (max - min) / 2, inside / 2);
            (_wall, _voxel, _axis) = (wall, voxel, axis);
            // Whole half cells, so that every face meets the gyroid in the same way.
            _gyroid = new GyroidSurface(min + new Vector3(rim), new Vector3(RealCell(inside.X, cell), RealCell(inside.Y, cell), RealCell(inside.Z, cell)));
            foreach (var end in (int[])[-1, 1])
            {
                foreach (var channel in (int[])[-1, 1])
                    _holes.Add(Hole(end, channel, cell, rim, drain));
            }

            var narrowest = 2 * _holes.Min(it => it.Radius);
            if (narrowest < LeastVoxelsAcross * voxel)
                throw new ArgumentException($"A drain hole would be {Math.Max(narrowest, 0):0.##} mm wide, which is too narrow for {voxel:0.###} mm voxels. Use smaller voxels, thinner walls, a larger cell or a wider drain.");

            (_x, _y, _z) = (Index(min.X) - 1, Index(min.Y) - 1, Index(min.Z) - 1);
            (_countX, _countY, _countZ) = (Index(max.X) + 2 - _x, Index(max.Y) + 2 - _y, Index(max.Z) + 2 - _z);
            _isPocket = FindPockets();
        }

        public float fSignedDistance(in Vector3 p)
        {
            var distance = Distance(p);
            if (distance < 0)
                return distance;
            // PicoGK asks for the value at each voxel, so these are the same points.
            var (i, j, k) = (Index(p.X) - _x, Index(p.Y) - _y, Index(p.Z) - _z);
            var isInBox = i >= 0 && j >= 0 && k >= 0 && i < _countX && j < _countY && k < _countZ;
            return isInBox && _isPocket[At(i, j, k)] ? -_voxel : distance;
        }

        private int Index(float at) => (int)MathF.Round(at / _voxel);

        private int At(int i, int j, int k) => (((k * _countY) + j) * _countX) + i;

        /// <summary>Everything open that can't be reached from outside the box.</summary>
        private bool[] FindPockets()
        {
            if ((long)_countX * _countY * _countZ > Array.MaxLength)
                throw new ArgumentException($"This gyroid block is too large for {_voxel:0.###} mm voxels. Use larger voxels or a smaller block.");
            var isOpen = new bool[_countX * _countY * _countZ];
            Parallel.For(0, _countZ, k =>
            {
                for (var j = 0; j < _countY; j++)
                {
                    for (var i = 0; i < _countX; i++)
                        isOpen[At(i, j, k)] = Distance(new Vector3(i + _x, j + _y, k + _z) * _voxel) >= 0;
                }
            });
            var inside = CountInside(isOpen);
            // From the first corner, which is outside the box. A whole row at a time, because point by point the list of what is
            // still to do took more memory than the part.
            var waiting = new Stack<int>([0]);
            while (waiting.TryPop(out var at))
            {
                if (!isOpen[at])
                    continue;
                var row = at - (at % _countX);
                var (first, last) = (at, at);
                while (first > row && isOpen[first - 1])
                    first--;
                while (last < row + _countX - 1 && isOpen[last + 1])
                    last++;
                Array.Fill(isOpen, false, first, last - first + 1);
                var (j, k) = (row / _countX % _countY, row / _countX / _countY);
                if (j > 0)
                    AddRow(-_countX);
                if (j < _countY - 1)
                    AddRow(_countX);
                if (k > 0)
                    AddRow(-_countX * _countY);
                if (k < _countZ - 1)
                    AddRow(_countX * _countY);

                void AddRow(int away)
                {
                    for (var i = first + away; i <= last + away; i++)
                    {
                        if (isOpen[i] && (i == first + away || !isOpen[i - 1]))
                            waiting.Push(i);
                    }
                }
            }
            var filled = CountInside(isOpen);
            if (filled > MostFilled * inside)
                throw new ArgumentException($"Powder couldn't leave {100.0 * filled / inside:0}% of the space in this block, because its channels are too narrow for {_voxel:0.###} mm voxels. Use smaller voxels, thinner walls or a larger cell.");
            return isOpen;
        }

        private int CountInside(bool[] isOpen)
        {
            var count = 0;
            for (var k = 0; k < _countZ; k++)
            {
                for (var j = 0; j < _countY; j++)
                {
                    for (var i = 0; i < _countX; i++)
                    {
                        if (isOpen[At(i, j, k)] && Box(new Vector3(i + _x, j + _y, k + _z) * _voxel, _halfInside) < 0)
                            count++;
                    }
                }
            }
            return count;
        }

        private float Distance(Vector3 p)
        {
            var solid = MathF.Max(Box(p, _half), MathF.Min(MathF.Abs(_gyroid.Distance(p)) - (_wall / 2), -Box(p, _halfInside)));
            foreach (var (at, radius) in _holes)
            {
                var away = p - at;
                var along = MathF.Abs(away[_axis]);
                away[_axis] = 0;
                // Only just through the rim, so that it doesn't cut the walls behind it.
                solid = MathF.Max(solid, -MathF.Max(away.Length() - radius, along - ((_half - _halfInside)[_axis] / 2) - _voxel));
            }
            return solid;
        }

        private float Box(Vector3 p, Vector3 half)
        {
            var q = Vector3.Abs(p - _centre) - half;
            return Vector3.Max(q, Vector3.Zero).Length() + MathF.Min(MathF.Max(q.X, MathF.Max(q.Y, q.Z)), 0);
        }

        /// <summary>Where a channel is wide enough just inside the rim, or widest if it is too narrow everywhere.</summary>
        private (Vector3 At, float Radius) Hole(int end, int channel, float cell, float rim, float drain)
        {
            var (across, up) = ((_axis + 1) % 3, (_axis + 2) % 3);
            var (best, widest) = (_centre, float.NegativeInfinity);
            var step = cell / 32;
            for (var a = -_halfInside[across]; a <= _halfInside[across]; a += step)
            {
                for (var b = -_halfInside[up]; b <= _halfInside[up]; b += step)
                {
                    var room = MathF.Min(_halfInside[across] - MathF.Abs(a), _halfInside[up] - MathF.Abs(b));
                    for (var depth = 0f; depth < 0.25f * cell; depth += 0.05f * cell)
                    {
                        var p = _centre;
                        p[_axis] += end * (_halfInside[_axis] - depth);
                        p[across] += a;
                        p[up] += b;
                        room = MathF.Min(room, (channel * _gyroid.Distance(p)) - (_wall / 2));
                    }
                    // Enough rim is left between this hole and the last one on the same face.
                    if (_holes.Count % 2 == 1)
                    {
                        var (last, radius) = _holes[^1];
                        var apart = _centre + Offset(a, b) - last;
                        apart[_axis] = 0;
                        room = MathF.Min(room, apart.Length() - radius - (1.25f * _wall));
                    }
                    room = MathF.Min(room, drain / 2);
                    if (room > widest + (0.01f * cell))
                        (widest, best) = (room, _centre + Offset(a, b));
                }
            }
            best[_axis] += end * (_halfInside[_axis] + (rim / 2));
            return (best, widest);

            Vector3 Offset(float a, float b)
            {
                var offset = Vector3.Zero;
                offset[across] = a;
                offset[up] = b;
                return offset;
            }
        }
    }
}
