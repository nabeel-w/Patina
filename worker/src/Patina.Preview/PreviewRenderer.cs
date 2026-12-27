using System.Numerics;
using static System.FormattableString;

namespace Patina.Preview;

/// <summary>
/// Draws a part to a PNG, entirely on the processor. Previews are for looking at. Checks measure the voxels instead.
/// </summary>
public static class PreviewRenderer
{
    private const int MinSizePx = 64;
    private const int MaxSizePx = 2048;
    private const int MaxHighlights = 100;

    /// <summary>Drawn larger and then averaged, which smooths edges.</summary>
    private const int Oversampling = 2;

    private const double Margin = 1.1;

    // From docs/design.md.
    private static readonly Vector3 Soot = new(0x12, 0x10, 0x0E);
    private static readonly Vector3 Metal = new(0xD2, 0xCC, 0xC4);
    private static readonly Vector3 Copper = new(0xC9, 0x8A, 0x5B);
    private static readonly Vector3 Crimson = new(0xEF, 0x5B, 0x5B);

    /// <summary>Draws the STL file from a build. Throws <see cref="PreviewException"/> if it can't.</summary>
    public static PreviewImage Render(string stlPath, PreviewOptions options)
    {
        Validate(options);
        var corners = StlFile.Read(stlPath);
        var camera = new Camera(options, corners);
        var frame = Draw(corners, camera);
        var visible = new bool[options.Highlights.Count];
        var rgb = Shrink(Shade(frame, corners, camera, options.Highlights, visible), camera);
        for (var i = 0; i < visible.Length; i++)
            Mark(rgb, camera, options, options.Highlights[i], visible[i]);
        return new PreviewImage(PngFile.Encode(rgb, options.WidthPx, options.HeightPx), camera.MmPerSample * Oversampling, visible);
    }

    private static void Validate(PreviewOptions options)
    {
        if (options.WidthPx is < MinSizePx or > MaxSizePx || options.HeightPx is < MinSizePx or > MaxSizePx)
            throw new PreviewException($"The image must be {MinSizePx} to {MaxSizePx} pixels wide and high.");
        if (!double.IsFinite(options.View.AzimuthDegrees) || !(Math.Abs(options.View.ElevationDegrees) <= 90))
            throw new PreviewException("The view needs an azimuth in degrees and an elevation from -90 to 90 degrees.");
        if (options.Highlights.Count > MaxHighlights)
            throw new PreviewException($"Only {MaxHighlights} areas can be highlighted at once. Show the worst ones.");
        foreach (var (centre, radius) in options.Highlights)
        {
            if (!float.IsFinite(centre.X + centre.Y + centre.Z) || !double.IsFinite(radius) || radius <= 0)
                throw new PreviewException("Each highlight needs a position and a radius above 0 mm.");
        }
    }

    /// <summary>An orthographic camera. Depth is in mm and grows away from the viewer.</summary>
    private sealed class Camera
    {
        private readonly Vector3 _centre;
        private readonly double _halfWidth, _halfHeight;
        private readonly double _cutAtCentre, _cutPerRight, _cutPerUp;

        public Camera(PreviewOptions options, Vector3[] corners)
        {
            var (sinA, cosA) = Math.SinCos(options.View.AzimuthDegrees * Math.PI / 180);
            var (sinE, cosE) = Math.SinCos(options.View.ElevationDegrees * Math.PI / 180);
            Right = new((float)cosA, (float)sinA, 0);
            Forward = new((float)(-cosE * sinA), (float)(cosE * cosA), (float)-sinE);
            Up = Vector3.Cross(Right, Forward);

            var (min, max) = (corners[0], corners[0]);
            foreach (var corner in corners)
                (min, max) = (Vector3.Min(min, corner), Vector3.Max(max, corner));
            _centre = (min + max) / 2;
            var size = max - min;
            Tolerance = size.Length() * 1e-4;

            Width = options.WidthPx * Oversampling;
            Height = options.HeightPx * Oversampling;
            (_halfWidth, _halfHeight) = (Width / 2.0, Height / 2.0);
            var wide = Vector3.Dot(Vector3.Abs(Right), size);
            var high = Vector3.Dot(Vector3.Abs(Up), size);
            MmPerSample = Math.Max(wide / Width, high / Height) * Margin;

            if (options.Section is not { } section)
                return;
            var axis = (int)section.Axis;
            if (!(section.PositionMm > min[axis] && section.PositionMm < max[axis]))
            {
                throw new PreviewException(Invariant(
                    $"The cut at {section.Axis} = {section.PositionMm:0.###} mm misses the part, which runs from {min[axis]:0.###} to {max[axis]:0.###} mm."));
            }
            if (Math.Abs(Forward[axis]) < 0.05)
                throw new PreviewException($"The cut across {section.Axis} is edge-on from this angle, so it can't be seen. Choose another angle.");
            HasCut = true;
            _cutAtCentre = (section.PositionMm - _centre[axis]) / Forward[axis];
            _cutPerRight = -Right[axis] / Forward[axis];
            _cutPerUp = -Up[axis] / Forward[axis];
        }

        public Vector3 Right { get; }
        public Vector3 Up { get; }
        public Vector3 Forward { get; }
        public int Width { get; }
        public int Height { get; }
        public double MmPerSample { get; }

        /// <summary>Surfaces closer together than this are treated as touching.</summary>
        public double Tolerance { get; }

        public bool HasCut { get; }

        public (double X, double Y, double Depth) Project(Vector3 point)
        {
            var offset = point - _centre;
            return (_halfWidth + Vector3.Dot(offset, Right) / MmPerSample,
                _halfHeight - Vector3.Dot(offset, Up) / MmPerSample,
                Vector3.Dot(offset, Forward));
        }

        public Vector3 PointAt(double x, double y, double depth) => _centre
            + Right * (float)((x - _halfWidth) * MmPerSample)
            + Up * (float)((_halfHeight - y) * MmPerSample)
            + Forward * (float)depth;

        /// <summary>Everything in front of this depth has been cut away.</summary>
        public double CutDepth(double x, double y) => HasCut
            ? _cutAtCentre + _cutPerRight * (x - _halfWidth) * MmPerSample + _cutPerUp * (_halfHeight - y) * MmPerSample
            : double.NegativeInfinity;
    }

    /// <summary>The nearest surface at each sample.</summary>
    private sealed class Frame(int samples)
    {
        public const int Empty = -1;

        public readonly double[] Depth = Filled(samples, double.PositiveInfinity);
        public readonly int[] Corner = Filled(samples, Empty);

        /// <summary>Whether we see the inside of the surface.</summary>
        public readonly bool[] Inside = new bool[samples];

        private static T[] Filled<T>(int length, T value)
        {
            var array = new T[length];
            Array.Fill(array, value);
            return array;
        }
    }

    private static Frame Draw(Vector3[] corners, Camera camera)
    {
        var frame = new Frame(camera.Width * camera.Height);
        for (var i = 0; i < corners.Length; i += 3)
        {
            var a = camera.Project(corners[i]);
            var b = camera.Project(corners[i + 1]);
            var c = camera.Project(corners[i + 2]);
            // Twice the area on screen. Outward triangles run anticlockwise, and Y points down here.
            var area = (b.X - a.X) * (c.Y - a.Y) - (b.Y - a.Y) * (c.X - a.X);
            if (area == 0)
                continue;
            var inside = area > 0;

            var left = Math.Max(0, (int)Math.Ceiling(Math.Min(a.X, Math.Min(b.X, c.X)) - 0.5));
            var right = Math.Min(camera.Width - 1, (int)Math.Floor(Math.Max(a.X, Math.Max(b.X, c.X)) - 0.5));
            var top = Math.Max(0, (int)Math.Ceiling(Math.Min(a.Y, Math.Min(b.Y, c.Y)) - 0.5));
            var bottom = Math.Min(camera.Height - 1, (int)Math.Floor(Math.Max(a.Y, Math.Max(b.Y, c.Y)) - 0.5));
            for (var row = top; row <= bottom; row++)
            {
                for (var column = left; column <= right; column++)
                {
                    var (x, y) = (column + 0.5, row + 0.5);
                    var u = ((c.X - b.X) * (y - b.Y) - (c.Y - b.Y) * (x - b.X)) / area;
                    var v = ((a.X - c.X) * (y - c.Y) - (a.Y - c.Y) * (x - c.X)) / area;
                    var w = 1 - u - v;
                    // Edges count as part of both triangles, so no gap can open between them.
                    if (u < -1e-9 || v < -1e-9 || w < -1e-9)
                        continue;
                    var depth = u * a.Depth + v * b.Depth + w * c.Depth;
                    if (depth < camera.CutDepth(x, y) + camera.Tolerance)
                        continue;
                    var sample = row * camera.Width + column;
                    // Where an outside and an inside surface meet, such as at an outline, the outside one is shown.
                    var limit = frame.Depth[sample];
                    if (frame.Corner[sample] != Frame.Empty && inside != frame.Inside[sample])
                        limit += inside ? -camera.Tolerance : camera.Tolerance;
                    if (depth >= limit)
                        continue;
                    (frame.Depth[sample], frame.Corner[sample], frame.Inside[sample]) = (depth, i, inside);
                }
            }
        }
        return frame;
    }

    private static Vector3[] Shade(
        Frame frame, Vector3[] corners, Camera camera, IReadOnlyList<Highlight> highlights, bool[] visible)
    {
        var light = Vector3.Normalize(-camera.Forward + 0.7f * camera.Up - 0.5f * camera.Right);
        var colours = new Vector3[frame.Corner.Length];
        // At least two pixels, or an area smaller than the gap between samples would be missed and reported as hidden.
        var smallest = 2 * Oversampling * camera.MmPerSample;
        for (var sample = 0; sample < colours.Length; sample++)
        {
            var i = frame.Corner[sample];
            if (i == Frame.Empty)
            {
                colours[sample] = Soot;
                continue;
            }
            var (row, column) = Math.DivRem(sample, camera.Width);
            var (x, y) = (column + 0.5, row + 0.5);
            // Seeing the inside of a closed part means the cut went through solid material here.
            var isCut = camera.HasCut && frame.Inside[sample];
            var depth = isCut ? camera.CutDepth(x, y) : frame.Depth[sample];
            var colour = Copper;
            if (!isCut)
            {
                var normal = Vector3.Normalize(Vector3.Cross(corners[i + 1] - corners[i], corners[i + 2] - corners[i]));
                // Light wraps around the part, so that faces turned away from it still show their shape.
                var lit = 0.5f + 0.5f * Vector3.Dot(frame.Inside[sample] ? -normal : normal, light);
                colour = Metal * (0.12f + 0.88f * lit * lit);
            }

            var point = camera.PointAt(x, y, depth);
            var marked = false;
            for (var h = 0; h < highlights.Count; h++)
            {
                if (Vector3.Distance(point, highlights[h].CentreMm) <= Math.Max(highlights[h].RadiusMm, smallest))
                    marked = visible[h] = true;
            }
            // Stripes, so that it doesn't depend on seeing red.
            if (marked)
                colour = (row + column) / Oversampling % 8 < 5 ? Crimson : Soot;
            colours[sample] = colour;
        }
        return colours;
    }

    private static byte[] Shrink(Vector3[] colours, Camera camera)
    {
        var (width, height) = (camera.Width / Oversampling, camera.Height / Oversampling);
        var rgb = new byte[width * height * 3];
        for (var y = 0; y < height; y++)
        {
            for (var x = 0; x < width; x++)
            {
                var sum = Vector3.Zero;
                for (var dy = 0; dy < Oversampling; dy++)
                {
                    for (var dx = 0; dx < Oversampling; dx++)
                        sum += colours[(y * Oversampling + dy) * camera.Width + x * Oversampling + dx];
                }
                Set(rgb, width, x, y, sum / (Oversampling * Oversampling));
            }
        }
        return rgb;
    }

    /// <summary>Draws a ring and a cross around a failed area. The ring is dashed when the area is hidden.</summary>
    private static void Mark(byte[] rgb, Camera camera, PreviewOptions options, Highlight highlight, bool visible)
    {
        const double arm = 5;
        const double space = arm + 4;
        var projected = camera.Project(highlight.CentreMm);
        var (centreX, centreY) = (projected.X / Oversampling, projected.Y / Oversampling);
        var ring = Math.Max(highlight.RadiusMm / camera.MmPerSample / Oversampling, 6) + 4;
        Stroke(rgb, options, centreX, centreY, ring, (dx, dy) =>
            !visible && (int)Math.Floor((Math.Atan2(dy, dx) + Math.PI) / (Math.PI / 12)) % 2 == 1
                ? double.MaxValue
                : Math.Abs(Math.Sqrt(dx * dx + dy * dy) - ring));

        // The part always fits in the picture, so a centre outside it is nowhere near the part.
        if (centreX < 0 || centreX > options.WidthPx || centreY < 0 || centreY > options.HeightPx)
            return;
        // Up and to the right of the ring, but never outside the picture.
        var crossX = Math.Min(centreX + ring * Math.Sqrt(0.5) + space, options.WidthPx - space);
        var crossY = Math.Max(centreY - ring * Math.Sqrt(0.5) - space, space);
        Stroke(rgb, options, crossX, crossY, arm, (dx, dy) =>
            Math.Max(Math.Abs(dx), Math.Abs(dy)) <= arm ? Math.Abs(Math.Abs(dx) - Math.Abs(dy)) * Math.Sqrt(0.5) : double.MaxValue);
    }

    /// <summary>Draws a line wherever the distance to it is small, with a dark edge to keep it clear on a bright part.</summary>
    private static void Stroke(
        byte[] rgb, PreviewOptions options, double centreX, double centreY, double reach, Func<double, double, double> distanceTo)
    {
        var (left, right) = Range(centreX, reach + 3, options.WidthPx);
        var (top, bottom) = Range(centreY, reach + 3, options.HeightPx);
        for (var y = top; y <= bottom; y++)
        {
            for (var x = left; x <= right; x++)
            {
                var distance = distanceTo(x + 0.5 - centreX, y + 0.5 - centreY);
                if (distance <= 2.2)
                    Set(rgb, options.WidthPx, x, y, distance <= 1.2 ? Crimson : Soot);
            }
        }
    }

    private static (int First, int Last) Range(double centre, double reach, int size) =>
        ((int)Math.Clamp(centre - reach, 0, size), (int)Math.Clamp(centre + reach, -1, size - 1));

    private static void Set(byte[] rgb, int width, int x, int y, Vector3 colour)
    {
        var at = (y * width + x) * 3;
        (rgb[at], rgb[at + 1], rgb[at + 2]) = ((byte)(colour.X + 0.5f), (byte)(colour.Y + 0.5f), (byte)(colour.Z + 0.5f));
    }
}
