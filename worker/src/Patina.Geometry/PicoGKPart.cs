using System.Numerics;
using PicoGK;

namespace Patina.Geometry;

public sealed class PicoGKPart : IPrintablePart, ISolidPart, IFluidPart
{
    private readonly Library _library;
    private readonly Voxels _voxels;
    private Mesh? _surface;
    private DistanceField? _field;
    private ThinPlaces? _thin;
    private Overhangs? _overhangs;
    private (IReadOnlyList<PartPiece> Pieces, IReadOnlyList<PartPiece> Voids, IReadOnlySet<int> Rounding)? _surfaces;

    private PicoGKPart(Library library, Voxels voxels) => (_library, _voxels) = (library, voxels);

    public static string KernelVersion => Versions.Of(typeof(Library));

    /// <summary>Opens a VDB file, which may come from code we don't trust.</summary>
    public static PicoGKPart Open(string vdbPath, float voxelSizeMm)
    {
        NativeFiles.Load();
        var library = KernelLibrary.Open(voxelSizeMm);
        try
        {
            using var file = new OpenVdbFile(library, vdbPath);
            if (file.nFieldCount() != 1 || file.eFieldType(0) != OpenVdbFile.EFieldType.Voxels)
                throw new PartException("The voxel file must contain exactly one part.");
            var voxels = file.voxGet(0);
            // PicoGK opens a file of any voxel size without complaint, and keeps the size it was saved with.
            if (voxels.fVoxelSize != voxelSizeMm)
                throw new PartException($"The part was saved with {voxels.fVoxelSize} mm voxels instead of {voxelSizeMm} mm.");
            return new PicoGKPart(library, voxels);
        }
        catch (Exception error)
        {
            library.Dispose();
            throw error as PartException ?? new PartException("The voxel file can't be read.", error);
        }
    }

    public float VoxelSizeMm => _voxels.fVoxelSize;

    // Everything is measured on the surface that goes into the STL. Voxels.CalculateProperties is slow, counts a sealed
    // void as solid, and can include stray voxels outside the part. See "How volume is measured" in docs/verification.md.
    private Mesh Surface => _surface ??= _voxels.mshAsMesh();

    internal DistanceField Field => _field ??= new DistanceField(_voxels);

    private ThinPlaces Thin => _thin ??= new ThinPlaces(Field);

    public PartSize Measure()
    {
        if (Surface.nTriangleCount() == 0)
            throw new PartException("The part is empty.");
        var bounds = Surface.oBoundingBox();
        return new PartSize(SurfaceVolume(bounds.vecCenter()), bounds.vecMin, bounds.vecMax);
    }

    /// <summary>
    /// Measures the regions in a file that the model saved, in its order. A region without any of the part's surface has no area.
    /// </summary>
    public IReadOnlyList<PartRegion> FindRegions(string vdbPath)
    {
        var regions = RegionFile.Read(_library, vdbPath);
        var found = new (double Area, Vector3 Min, Vector3 Max, double X, double Y, double Z)[regions.Count];
        Array.Fill(found, (0, new(float.PositiveInfinity), new(float.NegativeInfinity), 0, 0, 0));
        InRegions(regions, (r, _, a, b, c) =>
        {
            var (area, middle) = (Vector3.Cross(b - a, c - a).Length() / 2.0, (a + b + c) / 3);
            // In double precision, because a region can have millions of triangles.
            found[r] = (
                found[r].Area + area,
                Vector3.Min(found[r].Min, Vector3.Min(a, Vector3.Min(b, c))),
                Vector3.Max(found[r].Max, Vector3.Max(a, Vector3.Max(b, c))),
                found[r].X + (area * middle.X), found[r].Y + (area * middle.Y), found[r].Z + (area * middle.Z));
        });
        var empty = regions.Where((_, r) => !(found[r].Area > 0)).Take(MostMissedRegions).ToDictionary(it => it.Name, it => Missed(it.Where));
        return [.. regions.Zip(found, (region, it) => it.Area > 0
            ? new PartRegion(region.Name, it.Area, it.Min, it.Max) { MiddleMm = new((float)(it.X / it.Area), (float)(it.Y / it.Area), (float)(it.Z / it.Area)) }
            : new PartRegion(region.Name, 0, Vector3.Zero, Vector3.Zero) { Missed = empty.GetValueOrDefault(region.Name) })];
    }

    // Each goes through the whole surface once more.
    private const int MostMissedRegions = 3;

    /// <summary>The middle of a shape, and the corner of the part's surface nearest to it. Null if the shape is empty.</summary>
    private (Vector3, Vector3)? Missed(Voxels shape)
    {
        if (shape.bIsEmpty())
            return null;
        var box = shape.oCalculateBoundingBox();
        var middle = (box.vecMin + box.vecMax) / 2;
        var (nearest, least) = (Vector3.Zero, float.PositiveInfinity);
        var count = Surface.nTriangleCount();
        for (var i = 0; i < count; i++)
        {
            Surface.GetTriangle(i, out var a, out var b, out var c);
            Try(a);
            Try(b);
            Try(c);
        }
        return (middle, nearest);

        void Try(Vector3 corner)
        {
            var far = Vector3.DistanceSquared(corner, middle);
            if (far < least)
                (nearest, least) = (corner, far);
        }
    }

    /// <summary>
    /// The fluids in a file that the model saved, and where they share space with each other or with the solid. Throws
    /// <see cref="PartException"/> if the file can't be read, or a fluid's space has holes in its surface.
    /// </summary>
    public PartFluids FindFluids(string vdbPath)
    {
        var (fluids, openings) = FluidFile.Read(_library, vdbPath);
        var spaces = new FluidSpaces(Field);
        var fields = fluids.ToDictionary(it => it.Name, it => Distances(it.Space, $"The space of the fluid {it.Name}"));
        var shared = new List<(string, string, Vector3)>();
        for (var i = 0; i < fluids.Count; i++)
            for (var j = i + 1; j < fluids.Count; j++)
                if (spaces.Shared(fields[fluids[i].Name], fields[fluids[j].Name]) is { } at)
                    shared.Add((fluids[i].Name, fluids[j].Name, at));
        var marked = openings.Select(it =>
        {
            var where = Distances(it.Where, $"The opening {it.Name}");
            var others = fields.Where(fluid => fluid.Key != it.Fluid && spaces.Reached(fluid.Value, where) is not null).Select(fluid => fluid.Key);
            return (it.Fluid, Opening: new PartOpening(it.Name, spaces.Reached(fields[it.Fluid], where), [.. others]));
        }).ToList();
        return new PartFluids([.. fluids.Select(it =>
        {
            var (volume, min, max) = Empty(it.Name, it.Space);
            return new PartFluid(it.Name, volume, min, max, spaces.InSolid(fields[it.Name]), [.. marked.Where(mark => mark.Fluid == it.Name).Select(mark => mark.Opening)]);
        })], shared);
    }

    /// <summary>What measuring the channels of each fluid, and the wall between two, may add to the time.</summary>
    public static TimeSpan MostTimeToMeasure => FluidSearch.MostTimeToMeasure;

    public FluidPaths FindFluidPaths(string vdbPath, IReadOnlyList<FluidPath> needed, CancellationToken cancel = default, bool sizes = false)
    {
        FindPieces(); // Refuses a surface with holes or that is inside out, where empty and solid mean nothing.
        var (fluids, openings) = FluidFile.Read(_library, vdbPath);
        foreach (var it in needed)
            if (fluids.All(fluid => fluid.Name != it.Fluid) || new[] { it.Inlet, it.Outlet }.Any(name => !openings.Any(opening => opening.Name == name && opening.Fluid == it.Fluid)))
                throw new PartException($"The model doesn't mark the fluid {it.Fluid} with its openings {it.Inlet} and {it.Outlet}.");
        return new FluidSearch(Field, [.. fluids.Select(it => (it.Name, Distances(it.Space, $"The space of the fluid {it.Name}")))])
            .Find(needed, name => Distances(openings.First(it => it.Name == name).Where, $"The opening {name}"), Surface, sizes, cancel);
    }

    private static DistanceField Distances(Voxels shape, string what) => new(shape, what, "check where it is");

    /// <summary>The part of a fluid's space that isn't solid, measured on its surface as the part is.</summary>
    private (double VolumeMm3, Vector3 Min, Vector3 Max) Empty(string fluid, Voxels space)
    {
        using var empty = space.voxBoolSubtract(_voxels);
        using var surface = empty.mshAsMesh();
        if (surface.nTriangleCount() == 0)
            return default;
        var bounds = surface.oBoundingBox();
        var volume = SixTimesVolume(surface, bounds.vecCenter(), $"The surface around the space of the fluid {fluid}") / 6;
        return volume >= Math.Pow(VoxelSizeMm, 3) ? (volume, bounds.vecMin, bounds.vecMax) : default;
    }

    public IReadOnlyList<RegionSurface> FindRegionSurfaces(string vdbPath)
    {
        FindPieces(); // Refuses a surface that is inside out, where a pressure would pull.
        var regions = RegionFile.Read(_library, vdbPath);
        var found = regions.Select(_ => new List<(Vector3, Vector3)>()).ToArray();
        InRegions(regions, (r, _, a, b, c) => found[r].Add(((a + b + c) / 3, Vector3.Cross(b - a, c - a) / 2)));
        return [.. regions.Select((region, r) => new RegionSurface(region.Name, found[r]))];
    }

    public IReadOnlyList<Vector3> FindWholeAreas(
        RegionSurface region, IReadOnlyList<(Vector3 MiddleMm, Vector3 AreaMm2)> surface, CancellationToken cancel = default) =>
        FaceBeyond.Add(region.Patches, surface, VoxelSizeMm, cancel);

    public SolidCubes FindSolid(long mostBytes = long.MaxValue, CancellationToken cancel = default, int voxelsAlong = 1)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(voxelsAlong, 1);
        var size = Measure();
        var voxel = VoxelSizeMm;
        var cube = voxel * voxelsAlong;
        // A face on the grid may be a hair off it in single precision.
        static int Down(float at) => (int)MathF.Floor(at + 0.01f);
        static int Up(float at) => (int)MathF.Ceiling(at - 0.01f);
        var (low, high) = (size.MinMm / cube, size.MaxMm / cube);
        var (x, y, z) = (Down(low.X), Down(low.Y), Down(low.Z));
        var (countX, countY, countZ) = (Math.Max(1, Up(high.X) - x), Math.Max(1, Up(high.Y) - y), Math.Max(1, Up(high.Z) - z));
        var count = (long)countX * countY * countZ;
        if (count > Math.Min(mostBytes, Array.MaxLength))
            throw new TooManyVoxelsException("The part is too large to simulate. Use a larger voxel size.");
        var (field, fill) = (Field, new byte[count]);
        Parallel.For(0, countZ, new ParallelOptions { CancellationToken = cancel }, k =>
        {
            for (var j = 0; j < countY; j++)
                for (var i = 0; i < countX; i++)
                    fill[i + countX * (j + countY * k)] = (byte)MathF.Round(CubeShare(x + i, y + j, z + k) * byte.MaxValue);
        });
        return new SolidCubes(countX, countY, countZ, new Vector3(x, y, z) * cube, fill);

        // The average of its voxels, so that it holds as much of the part as they do.
        float CubeShare(int i, int j, int k)
        {
            var sum = 0f;
            for (var c = 0; c < voxelsAlong; c++)
                for (var b = 0; b < voxelsAlong; b++)
                    for (var a = 0; a < voxelsAlong; a++)
                        sum += SolidShare(new Vector3((i * voxelsAlong) + a + 0.5f, (j * voxelsAlong) + b + 0.5f, (k * voxelsAlong) + c + 0.5f));
            return sum / (voxelsAlong * voxelsAlong * voxelsAlong);
        }

        // In eight smaller cubes, so that an edge or a thin gap inside a cube isn't lost. A flat face cuts each into two parts by
        // its distance.
        float SolidShare(Vector3 middle)
        {
            var distance = field.Distance(middle * voxel) / voxel;
            if (MathF.Abs(distance) > 1)
                return distance < 0 ? 1 : 0;
            var sum = 0f;
            for (var corner = 0; corner < 8; corner++)
            {
                var part = new Vector3((corner & 1) - 0.5f, (corner >> 1 & 1) - 0.5f, (corner >> 2) - 0.5f) / 2;
                sum += Math.Clamp(0.5f - (field.Distance((middle + part) * voxel) / voxel * 2), 0, 1);
            }
            return sum / 8;
        }
    }

    /// <summary>
    /// The names carry the units, because PicoGK 2.4.1 can crash when it reads a text from a file's metadata. See AGENTS.md.
    /// </summary>
    public void SaveWithFields(string path, IEnumerable<FieldValue> values)
    {
        using var stress = new ScalarField(_library);
        using var movement = new VectorField(_library);
        foreach (var it in values)
        {
            stress.SetValue(it.AtMm, it.StressMPa);
            movement.SetValue(it.AtMm, it.MovedMm);
        }
        using var file = new OpenVdbFile(_library);
        file.nAdd(_voxels, "part");
        file.nAdd(stress, "von_mises_mpa");
        file.nAdd(movement, "movement_mm");
        file.SaveToFile(path);
    }

    public IReadOnlyList<(Vector3 MiddleMm, Vector3 AreaMm2)> FindSurface()
    {
        FindPieces(); // Refuses a surface that is inside out.
        var patches = new (Vector3, Vector3)[Surface.nTriangleCount()];
        for (var i = 0; i < patches.Length; i++)
        {
            Surface.GetTriangle(i, out var a, out var b, out var c);
            patches[i] = ((a + b + c) / 3, Vector3.Cross(b - a, c - a) / 2);
        }
        return patches;
    }

    public MarkedSurface FindMarked(string vdbPath, string name)
    {
        var region = RegionFile.Read(_library, vdbPath).Where(it => it.Name == name).ToList();
        if (region.Count == 0)
            throw new PartException($"The model doesn't mark a region called {name}.");
        var places = new MarkedSurface.Place[Surface.nTriangleCount()];
        var areas = new List<(int Triangle, double Mm2)>();
        InRegions(region, (_, i, a, b, c) =>
        {
            places[i] = MarkedSurface.Place.Inside;
            areas.Add((i, Vector3.Cross(b - a, c - a).Length() / 2));
        });
        RegionEdge.Find(Surface, places, VoxelSizeMm);
        var clear = areas.Where(it => places[it.Triangle] == MarkedSurface.Place.Inside).Sum(it => it.Mm2);
        return new MarkedSurface(name, areas.Sum(it => it.Mm2), clear, places);
    }

    /// <summary>Calls back with every triangle of the part's surface that a region covers: the number of the region, and of the triangle.</summary>
    private void InRegions(IReadOnlyList<(string Name, Voxels Where)> regions, Action<int, int, Vector3, Vector3, Vector3> found)
    {
        // Asking for one point is slow, and most regions are small.
        var boxes = regions.Select(it => it.Where.oCalculateBoundingBox()).ToArray();
        var count = Surface.nTriangleCount();
        for (var i = 0; i < count; i++)
        {
            Surface.GetTriangle(i, out var a, out var b, out var c);
            var middle = (a + b + c) / 3;
            for (var r = 0; r < regions.Count; r++)
            {
                var (min, max) = (boxes[r].vecMin, boxes[r].vecMax);
                if (Vector3.Min(middle, min) == min && Vector3.Max(middle, max) == max && regions[r].Where.bIsInside(middle))
                    found(r, i, a, b, c);
            }
        }
    }

    private double SurfaceVolume(Vector3 point)
    {
        var sixTimes = SixTimesVolume(Surface, point, "The part's surface");
        // Only a damaged or inside-out part gets here.
        return double.IsFinite(sixTimes) && sixTimes > 0 ? sixTimes / 6 : throw new PartException("The part has no volume.");
    }

    /// <summary>
    /// Adds up the volume between each triangle and one point, which is negative where the triangle faces that point. In a
    /// closed surface everything outside cancels out, so any point gives the same answer.
    /// </summary>
    private static double SixTimesVolume(Mesh surface, Vector3 point, string what)
    {
        var sixTimes = 0.0;
        var edges = 0L;
        var count = surface.nTriangleCount();
        for (var i = 0; i < count; i++)
        {
            surface.GetTriangle(i, out var a, out var b, out var c);
            sixTimes += SixTimesVolume(point, a, b, c);
            edges = unchecked(edges + Edges(a, b, c));
        }
        RefuseHoles(edges, what);
        return sixTimes;
    }

    public IReadOnlyList<PartPiece> FindPieces() => Surfaces.Pieces;

    public IReadOnlyList<PartPiece> FindSealedVoids() => Surfaces.Voids;

    // Rounding leaves sealed bubbles and slivers with less volume than a voxel, often at the peak of a hole, and
    // triangles squeezed into one point. The last of these has the corners of both.
    private (IReadOnlyList<PartPiece> Pieces, IReadOnlyList<PartPiece> Voids, IReadOnlySet<int> Rounding) Surfaces =>
        _surfaces ??= SeparateSurfaces();

    private (IReadOnlyList<PartPiece>, IReadOnlyList<PartPiece>, IReadOnlySet<int>) SeparateSurfaces()
    {
        if (Surface.nTriangleCount() == 0)
            throw new PartException("The part is empty.");
        var points = new Vector3[Surface.nVertexCount()];
        for (var i = 0; i < points.Length; i++)
            points[i] = Surface.vecVertexAt(i);

        // Each point leads to another in the same surface, and the last one, which leads to itself, stands for all of them.
        var next = Enumerable.Range(0, points.Length).ToArray();
        int Last(int point)
        {
            while (next[point] != point)
                point = next[point] = next[next[point]];
            return point;
        }

        var edges = 0L;
        var count = Surface.nTriangleCount();
        for (var i = 0; i < count; i++)
        {
            var triangle = Surface.oTriangleAt(i);
            next[Last(triangle.B)] = Last(triangle.A);
            next[Last(triangle.C)] = Last(triangle.A);
            edges = unchecked(edges + Edges(points[triangle.A], points[triangle.B], points[triangle.C]));
        }
        RefuseHoles(edges, "The part's surface");

        var surfaces = new Dictionary<int, (double SixTimes, Vector3 Min, Vector3 Max)>();
        for (var i = 0; i < count; i++)
        {
            var triangle = Surface.oTriangleAt(i);
            var (a, b, c) = (points[triangle.A], points[triangle.B], points[triangle.C]);
            var last = Last(triangle.A);
            // Any point would do. One on the same surface keeps rounding too small to change the sign of a tiny piece.
            var from = points[last];
            var (sixTimes, min, max) = surfaces.GetValueOrDefault(last, (0, from, from));
            surfaces[last] = (
                sixTimes + SixTimesVolume(from, a, b, c),
                Vector3.Min(min, Vector3.Min(a, Vector3.Min(b, c))),
                Vector3.Max(max, Vector3.Max(a, Vector3.Max(b, c))));
        }

        if (surfaces.Values.Any(it => !double.IsFinite(it.SixTimes)))
            throw new PartException("The part has no volume.");
        // PicoGK can leave a few triangles squeezed into one point where curved surfaces meet. There is nothing inside them.
        // The surface of a void faces inwards, so its volume is negative.
        var pieces = surfaces.Values
            .Where(it => it.SixTimes >= 0 && it.Min != it.Max)
            .Select(it => new PartPiece(it.SixTimes / 6, it.Min, it.Max))
            .OrderByDescending(it => it.VolumeMm3)
            .ToList();
        // Leaving out something that isn't a void would hide a loose piece.
        var voids = surfaces.Values
            .Where(it => it.SixTimes < 0)
            .Select(it => new PartPiece(-it.SixTimes / 6, it.Min, it.Max))
            .OrderByDescending(it => it.VolumeMm3)
            .ToList();
        if (voids.Any(it => !pieces.Any(piece => Encloses(piece, it.MinMm, it.MaxMm))))
            throw new PartException("Part of the surface is inside out, so its pieces can't be told apart.");
        var voxel = Math.Pow(VoxelSizeMm, 3);
        var small = surfaces
            .Where(it => it.Value.Min == it.Value.Max || (it.Value.SixTimes < 0 && -it.Value.SixTimes / 6 < voxel))
            .Select(it => it.Key)
            .ToHashSet();
        var rounding = small.Count == 0 ? [] : Enumerable.Range(0, points.Length).Where(it => small.Contains(Last(it))).ToHashSet();
        return (pieces, voids, rounding);
    }

    public IReadOnlyList<ThinPlace> FindThinWalls(double limitMm, CancellationToken cancel = default, MarkedSurface? region = null) =>
        FindThinPlaces(limitMm, gaps: false, cancel, region);

    public IReadOnlyList<ThinPlace> FindNarrowGaps(double limitMm, CancellationToken cancel = default, MarkedSurface? region = null) =>
        FindThinPlaces(limitMm, gaps: true, cancel, region);

    private IReadOnlyList<ThinPlace> FindThinPlaces(double limitMm, bool gaps, CancellationToken cancel, MarkedSurface? region)
    {
        if (!double.IsFinite(limitMm) || limitMm <= 0)
            throw new ArgumentOutOfRangeException(nameof(limitMm), limitMm, "A limit must be a number greater than zero.");
        // Finding nothing must mean that there is nothing thin. This refuses a surface that is empty, has holes or is inside
        // out, where a wall would look like a gap.
        FindPieces();
        if (region is not null && region.Places.Length != Surface.nTriangleCount())
            throw new ArgumentException("The region belongs to another part.", nameof(region));
        return Thin.Find(Surface, (float)limitMm, gaps, cancel, region);
    }

    public IReadOnlyList<Overhang> FindOverhangs(double limitDegrees, Vector3 up, double bridgeMm = 0)
    {
        var (way, rounding) = Ready(limitDegrees, up, bridgeMm);
        return (_overhangs ??= new Overhangs(Field)).Find(Surface, (float)limitDegrees, way, (float)bridgeMm, rounding);
    }

    /// <summary>The space that supports would fill under the undersides that need them, straight down to the part or the plate.</summary>
    /// <param name="limitDegrees">Undersides flatter than this angle to the build plate need supports, as in <see cref="FindOverhangs"/>.</param>
    /// <param name="up">Points away from the build plate. Any length.</param>
    /// <param name="stripMm">Flat strips up to this wide need none, if something holds them up.</param>
    /// <param name="bridgeMm">Nor do bridges up to this long.</param>
    public SupportSpace FindSupportSpace(double limitDegrees, Vector3 up, double stripMm, double bridgeMm)
    {
        if (!double.IsFinite(stripMm) || stripMm < 0)
            throw new ArgumentOutOfRangeException(nameof(stripMm), stripMm, "The widest strip must be 0 mm or more.");
        var (way, rounding) = Ready(limitDegrees, up, bridgeMm);
        var patches = (_overhangs ??= new Overhangs(Field)).FindPatches(Surface, (float)limitDegrees, way, (float)bridgeMm, rounding);
        return Supports.Measure(Field, Surface, way, [.. patches.Where(it => it.Found.UnbridgedMm > stripMm).Select(it => it.Triangles)]);
    }

    /// <summary>How tall the part is in a direction, which is what the number of layers depends on.</summary>
    public double HeightAlong(Vector3 up)
    {
        var way = Direction(up);
        var (low, high) = (float.PositiveInfinity, float.NegativeInfinity);
        for (var i = 0; i < Surface.nVertexCount(); i++)
        {
            var height = Vector3.Dot(Surface.vecVertexAt(i), way);
            (low, high) = (MathF.Min(low, height), MathF.Max(high, height));
        }
        return high >= low ? high - low : throw new PartException("The part is empty.");
    }

    private static Vector3 Direction(Vector3 up)
    {
        var length = up.Length();
        return float.IsFinite(length) && length > 0
            ? up / length
            : throw new ArgumentOutOfRangeException(nameof(up), up, "The build direction needs a length and must be finite.");
    }

    private (Vector3 Up, IReadOnlySet<int> Rounding) Ready(double limitDegrees, Vector3 up, double bridgeMm)
    {
        if (!(limitDegrees is > 0 and <= 90))
            throw new ArgumentOutOfRangeException(nameof(limitDegrees), limitDegrees, "An angle to the build plate must be over 0° and at most 90°.");
        var way = Direction(up);
        if (!double.IsFinite(bridgeMm) || bridgeMm < 0)
            throw new ArgumentOutOfRangeException(nameof(bridgeMm), bridgeMm, "The longest bridge must be 0 mm or more.");
        // As for thin places, this refuses a damaged surface. In an inside-out one, down would look like up.
        return (way, Surfaces.Rounding);
    }

    public IReadOnlyList<RoundHole> FindRoundHoles(double fromMm, double toMm)
    {
        if (!double.IsFinite(fromMm) || fromMm <= 0)
            throw new ArgumentOutOfRangeException(nameof(fromMm), fromMm, "A diameter must be a number greater than zero.");
        if (!double.IsFinite(toMm) || toMm < fromMm)
            throw new ArgumentOutOfRangeException(nameof(toMm), toMm, "The largest diameter can't be less than the smallest.");
        // As for thin places, this refuses a damaged surface. In an inside-out one, a rod would look like a hole.
        var voids = FindSealedVoids().Where(it => it.VolumeMm3 >= Math.Pow(VoxelSizeMm, 3)).ToList(); // Smaller ones are rounding.
        return [.. new RoundHoles(Field).Find(Surface, (float)fromMm, (float)toMm)
            .Select(hole => hole with { IsSealed = voids.Any(it => Encloses(it, hole.CentreMm, hole.CentreMm)) && !LeadsOutside(hole) })];
    }

    /// <summary>Whether nothing is in the way from the middle of the hole to outside the part, in one direction at least.</summary>
    private bool LeadsOutside(RoundHole hole)
    {
        var bounds = Surface.oBoundingBox();
        bool Leads(Vector3 direction)
        {
            for (var at = hole.CentreMm; Vector3.Clamp(at, bounds.vecMin, bounds.vecMax) == at; at += direction * (VoxelSizeMm / 2))
            {
                if (Field.Distance(at) <= 0)
                    return false;
            }
            return true;
        }
        return Leads(hole.Axis) || Leads(-hole.Axis);
    }

    private static bool Encloses(PartPiece piece, Vector3 min, Vector3 max) =>
        Vector3.Min(piece.MinMm, min) == piece.MinMm && Vector3.Max(piece.MaxMm, max) == piece.MaxMm;

    // In double precision, because the rounding of millions of triangles adds up. In single precision, a 100 mm lattice
    // came out up to 15 mm³ different depending on the point.
    private static double SixTimesVolume(Vector3 point, Vector3 a, Vector3 b, Vector3 c)
    {
        double ax = (double)a.X - point.X, ay = (double)a.Y - point.Y, az = (double)a.Z - point.Z;
        double bx = (double)b.X - point.X, by = (double)b.Y - point.Y, bz = (double)b.Z - point.Z;
        double cx = (double)c.X - point.X, cy = (double)c.Y - point.Y, cz = (double)c.Z - point.Z;
        return ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
    }

    private static void RefuseHoles(long edges, string what)
    {
        if (edges != 0)
        {
            throw new PartException(
                $"{what} has holes, so its volume can't be measured. Either the bounds given to Voxels cut through " +
                "solid material, or a shape function changes too quickly. Make the bounds larger than the shape, or intersect " +
                "it with a solid. A shape function should return roughly the distance to the surface in mm.");
        }
    }

    /// <summary>
    /// Adds up a number for each edge that changes sign with its direction. Neighbouring triangles use their shared edge in
    /// opposite directions, so the sum over a closed surface is exactly zero.
    /// </summary>
    private static long Edges(Vector3 a, Vector3 b, Vector3 c)
    {
        long hashA = a.GetHashCode(), hashB = b.GetHashCode(), hashC = c.GetHashCode();
        return unchecked(Edge(hashA, hashB) + Edge(hashB, hashC) + Edge(hashC, hashA));
    }

    private static long Edge(long from, long to) => unchecked(from * to * (from - to));

    public void SaveStl(string path) => Surface.SaveToStlFile(path, Mesh.EStlUnit.MM);

    /// <summary>
    /// Saves the voxels again, with text beside them that other programs can read. The voxels stay as they are. A model can
    /// store text there too, which could look like Patina's own, so everything that PicoGK didn't store itself is removed.
    /// </summary>
    public void SaveVdb(string path, IReadOnlyDictionary<string, string> notes)
    {
        var stored = new StoredText(_voxels);
        foreach (var name in stored.Names().ToList().Where(it => !IsPicoGKs(StoredText.Read(it))))
            stored.Remove(name);
        foreach (var (name, text) in notes)
            stored.Set(name, text);
        _voxels.SaveToVdbFile(path);
    }

    /// <summary>The names of everything stored beside the voxels.</summary>
    public IReadOnlyList<string> NoteNames => [.. new StoredText(_voxels).Names().Select(StoredText.Read)];

    /// <summary>
    /// Whether PicoGK, or OpenVDB inside it, stores this itself. PicoGK lets nobody set or remove these, by the same rule,
    /// and a test checks that. A list wouldn't do, because each system's library stores different ones.
    /// </summary>
    public static bool IsPicoGKs(string name) =>
        name.StartsWith("PicoGK.", StringComparison.OrdinalIgnoreCase) || name.StartsWith("file_", StringComparison.OrdinalIgnoreCase)
        || name.Equals("class", StringComparison.OrdinalIgnoreCase) || name.Equals("name", StringComparison.OrdinalIgnoreCase);

    /// <summary>The text saved beside the voxels under this name, or null.</summary>
    public string? NoteOf(string name) => new StoredText(_voxels).Get(name);

    public void Dispose()
    {
        _surface?.Dispose();
        _voxels.Dispose();
        _library.Dispose();
    }
}
