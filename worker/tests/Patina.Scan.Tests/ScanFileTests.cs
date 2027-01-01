using System.Buffers.Binary;
using System.Numerics;
using System.Text;
using Xunit;

namespace Patina.Scan.Tests;

/// <summary>A scan is a file from outside, so nothing in it is trusted.</summary>
public sealed class ScanFileTests : IDisposable
{
    private readonly string _path = Path.GetTempFileName();

    public void Dispose() => File.Delete(_path);

    internal static byte[] Binary(Vector3[] corners, uint? count = null, string header = "")
    {
        var bytes = new byte[84 + corners.Length / 3 * 50];
        Encoding.ASCII.GetBytes(header, bytes);
        BinaryPrimitives.WriteUInt32LittleEndian(bytes.AsSpan(80), count ?? (uint)corners.Length / 3);
        for (var i = 0; i < corners.Length; i++)
        {
            for (var axis = 0; axis < 3; axis++)
                BinaryPrimitives.WriteSingleLittleEndian(bytes.AsSpan(84 + i / 3 * 50 + 12 + i % 3 * 12 + axis * 4), corners[i][axis]);
        }
        return bytes;
    }

    private Vector3[] Read(byte[] bytes)
    {
        File.WriteAllBytes(_path, bytes);
        return ScanFile.Read(_path, "The scan");
    }

    [Theory]
    [InlineData("")]
    [InlineData("solid made by a scanner")]
    public void Reads_a_binary_file(string header) => Assert.Equal(Shapes.Box(3, 2, 1), Read(Binary(Shapes.Box(3, 2, 1), header: header)));

    [Fact]
    public void Reads_a_file_in_text()
    {
        const string text = "  solid a b\r\nfacet normal 0 0 1\n outer loop\n vertex 0 0 0\n\tvertex 1e0 0 -0.5\r\n vertex 0 2.25 0\n endloop\nendfacet\nendsolid";

        Assert.Equal([Vector3.Zero, new(1, 0, -0.5f), new(0, 2.25f, 0)], Read(Encoding.UTF8.GetBytes(text)));
    }

    public static TheoryData<string, byte[], string> Wrong => new()
    {
        { "empty", [], "isn't a complete STL" },
        { "short", new byte[40], "isn't a complete STL" },
        { "no triangles", Binary([]), "no triangles" },
        { "cut off", Binary(Shapes.Box(1, 1, 1))[..^7], "isn't a complete STL" },
        { "a count that is far too large", Binary(Shapes.Box(1, 1, 1), uint.MaxValue), "isn't a complete STL" },
        { "not a number", Binary([new(float.NaN, 0, 0), Vector3.UnitX, Vector3.UnitY]), "impossible place" },
        { "infinite", Binary([new(0, float.PositiveInfinity, 0), Vector3.UnitX, Vector3.UnitY]), "impossible place" },
        { "very far", Binary([new(0, 0, -1e30f), Vector3.UnitX, Vector3.UnitY]), "impossible place" },
        { "another kind", "PK\u0003\u0004 a 3MF file that is long enough to have a header of eighty-four bytes, and some more after it"u8.ToArray(), "isn't a complete STL" },
        { "only points", "solid\nendsolid"u8.ToArray(), "no triangles" },
        { "half a triangle", "solid\nvertex 0 0 0\nvertex 1 0 0\nendsolid"u8.ToArray(), "partway" },
        { "words", "solid\nvertex 0 zero 0\n"u8.ToArray(), "three numbers" },
        { "two numbers", "solid\nvertex 0 0\n"u8.ToArray(), "three numbers" },
        { "not a number in text", "solid\nvertex 0 NaN 0\n"u8.ToArray(), "impossible place" },
    };

    [Theory]
    [MemberData(nameof(Wrong))]
    public void Refuses_what_is_not_a_scan(string what, byte[] bytes, string expected)
    {
        var error = Assert.Throws<ScanException>(() => Read(bytes));
        Assert.True(error.Message.Contains(expected), $"{what}: {error.Message}");
        Assert.StartsWith("The scan", error.Message);
    }

    [Fact]
    public void Refuses_a_file_that_is_not_there() => Assert.Contains("can't be read", Assert.Throws<ScanException>(() => ScanFile.Read(_path + "x", "The scan")).Message);

    // The file is only as long as it says, without anything in it, so the count is what stops it.
    [Fact]
    public void Refuses_more_triangles_than_it_compares()
    {
        const uint count = ScanFile.MostTriangles + 1;
        using (var file = new FileStream(_path, FileMode.Create))
        {
            file.SetLength(84 + 50L * count);
            file.Position = 80;
            file.Write(BitConverter.GetBytes(count));
        }

        Assert.Contains("more than 10 million triangles", Assert.Throws<ScanException>(() => ScanFile.Read(_path, "The scan")).Message);
    }
}
