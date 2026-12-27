using System.Buffers.Binary;
using System.Numerics;

namespace Patina.Preview;

/// <summary>Reads the binary STL that the worker writes for each build.</summary>
internal static class StlFile
{
    private const int HeaderBytes = 84;
    private const int TriangleBytes = 50;

    /// <summary>Lets a new build replace the file while we read this one.</summary>
    internal static FileStream Open(string path) =>
        new(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete, bufferSize: 1 << 20);

    /// <summary>Three corners for each triangle.</summary>
    public static Vector3[] Read(string path)
    {
        try
        {
            using var file = Open(path);
            Span<byte> header = stackalloc byte[HeaderBytes];
            file.ReadExactly(header);
            var count = BinaryPrimitives.ReadUInt32LittleEndian(header[80..]);
            if (count == 0)
                throw new PreviewException("The part is empty, so there is nothing to draw.");
            if (file.Length != HeaderBytes + (long)TriangleBytes * count || count > Array.MaxLength / 3)
                throw new PreviewException($"{path} is not a complete binary STL file. Build the part again.");

            var corners = new Vector3[count * 3];
            Span<byte> triangle = stackalloc byte[TriangleBytes];
            for (var i = 0; i < corners.Length; i += 3)
            {
                file.ReadExactly(triangle);
                // The stored normal comes first. We work it out from the corners instead.
                for (var corner = 0; corner < 3; corner++)
                {
                    var bytes = triangle.Slice(12 + 12 * corner, 12);
                    var point = new Vector3(
                        BinaryPrimitives.ReadSingleLittleEndian(bytes),
                        BinaryPrimitives.ReadSingleLittleEndian(bytes[4..]),
                        BinaryPrimitives.ReadSingleLittleEndian(bytes[8..]));
                    if (!float.IsFinite(point.X + point.Y + point.Z))
                        throw new PreviewException($"{path} contains invalid positions. Build the part again.");
                    corners[i + corner] = point;
                }
            }
            return corners;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            throw new PreviewException($"{path} can't be read. Build the part first, then try again.", error);
        }
    }
}
