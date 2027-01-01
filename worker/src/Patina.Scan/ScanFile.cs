using System.Buffers.Binary;
using System.Globalization;
using System.Numerics;

namespace Patina.Scan;

/// <summary>A surface can't be used. The message says why and what to do.</summary>
public sealed class ScanException(string message, Exception? inner = null) : Exception(message, inner);

/// <summary>
/// Reads an STL file, binary or as text, into three corners for each triangle. A scan is a file from outside, so its length and every number
/// are checked before they are used.
/// </summary>
public static class ScanFile
{
    public const int MostTriangles = 10_000_000;

    private const int HeaderBytes = 84;
    private const int TriangleBytes = 50;
    private const long MostTextBytes = 2L * 1024 * 1024 * 1024;

    // No part is this far across in mm. Beyond it, the sums below would lose their meaning.
    private const float Furthest = 1e7f;

    /// <param name="what">What the file is, in the messages, such as "The scan".</param>
    public static Vector3[] Read(string path, string what)
    {
        try
        {
            using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete, bufferSize: 1 << 20);
            var header = new byte[HeaderBytes];
            var read = file.ReadAtLeast(header, HeaderBytes, throwOnEndOfStream: false);
            if (read == HeaderBytes)
            {
                // A file in text can start with the same word, so a binary one is known by its length.
                var count = BinaryPrimitives.ReadUInt32LittleEndian(header.AsSpan(80));
                if (file.Length == HeaderBytes + (long)TriangleBytes * count)
                    return ReadBinary(file, count, what);
            }
            if (!header.AsSpan(0, read).TrimStart(" \t\r\n"u8).StartsWith("solid"u8))
                throw new ScanException($"{what} isn't a complete STL file. Export it again as STL, and check that it copied completely.");
            if (file.Length > MostTextBytes)
                throw TooLarge(what);
            file.Position = 0;
            return ReadText(file, what);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            throw new ScanException($"{what} can't be read. Check that the file is there and that you may open it.", error);
        }
    }

    private static Vector3[] ReadBinary(FileStream file, uint count, string what)
    {
        if (count == 0)
            throw Empty(what);
        if (count > MostTriangles)
            throw TooLarge(what);
        var corners = new Vector3[count * 3];
        Span<byte> triangle = stackalloc byte[TriangleBytes];
        for (var i = 0; i < corners.Length; i += 3)
        {
            file.ReadExactly(triangle);
            // The stored normal comes first. It is often wrong, so it is worked out from the corners instead.
            for (var corner = 0; corner < 3; corner++)
            {
                var bytes = triangle.Slice(12 + 12 * corner, 12);
                corners[i + corner] = Checked(
                    BinaryPrimitives.ReadSingleLittleEndian(bytes), BinaryPrimitives.ReadSingleLittleEndian(bytes[4..]),
                    BinaryPrimitives.ReadSingleLittleEndian(bytes[8..]), what);
            }
        }
        return corners;
    }

    private static Vector3[] ReadText(FileStream file, string what)
    {
        using var reader = new StreamReader(file);
        var corners = new List<Vector3>();
        while (reader.ReadLine() is { } line)
        {
            var words = line.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
            if (words is not ["vertex", ..])
                continue;
            if (words.Length != 4 || !Number(words[1], out var x) || !Number(words[2], out var y) || !Number(words[3], out var z))
                throw new ScanException($"{what} has a corner that isn't three numbers. Export it again as STL.");
            if (corners.Count >= MostTriangles * 3)
                throw TooLarge(what);
            corners.Add(Checked(x, y, z, what));
        }
        if (corners.Count == 0)
            throw Empty(what);
        return corners.Count % 3 == 0
            ? [.. corners]
            : throw new ScanException($"{what} ends partway through a triangle. Export it again, and check that it copied completely.");
    }

    private static bool Number(string text, out float value) => float.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out value);

    private static Vector3 Checked(float x, float y, float z, string what) =>
        MathF.Abs(x) <= Furthest && MathF.Abs(y) <= Furthest && MathF.Abs(z) <= Furthest // Also false for what isn't a number.
            ? new Vector3(x, y, z)
            : throw new ScanException($"{what} has a corner in an impossible place. Export it again as STL.");

    private static ScanException Empty(string what) => new($"{what} has no triangles. Export it again as a surface, not as points.");

    private static ScanException TooLarge(string what) =>
        new($"{what} has more than 10 million triangles, which is more than Patina compares. Reduce it in the scanner's program, to about a million.");
}
