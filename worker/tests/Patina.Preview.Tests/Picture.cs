using System.Buffers.Binary;
using System.IO.Compression;
using System.Text;

namespace Patina.Preview.Tests;

/// <summary>Reads our PNG files back, so that tests look at the image a user would get.</summary>
internal sealed class Picture
{
    public static readonly (int R, int G, int B) Background = (0x12, 0x10, 0x0E);
    public static readonly (int R, int G, int B) Cut = (0xC9, 0x8A, 0x5B);
    public static readonly (int R, int G, int B) Failed = (0xEF, 0x5B, 0x5B);

    private readonly byte[] _rows;

    public Picture(byte[] png)
    {
        Xunit.Assert.Equal([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A], png[..8]);
        using var packed = new MemoryStream();
        for (var at = 8; at < png.Length;)
        {
            var length = BinaryPrimitives.ReadInt32BigEndian(png.AsSpan(at));
            var body = png.AsSpan(at + 8, length);
            switch (Encoding.ASCII.GetString(png, at + 4, 4))
            {
                case "IHDR":
                    Width = BinaryPrimitives.ReadInt32BigEndian(body);
                    Height = BinaryPrimitives.ReadInt32BigEndian(body[4..]);
                    break;
                case "IDAT":
                    packed.Write(body);
                    break;
            }
            at += length + 12;
        }
        packed.Position = 0;
        using var rows = new MemoryStream();
        using (var zlib = new ZLibStream(packed, CompressionMode.Decompress))
            zlib.CopyTo(rows);
        _rows = rows.ToArray();
        Xunit.Assert.Equal((Width * 3 + 1) * Height, _rows.Length);
    }

    public int Width { get; }
    public int Height { get; }

    public (int R, int G, int B) this[int x, int y]
    {
        get
        {
            var at = y * (Width * 3 + 1) + 1 + x * 3;
            return (_rows[at], _rows[at + 1], _rows[at + 2]);
        }
    }

    public (int R, int G, int B) Centre => this[Width / 2, Height / 2];

    public int Count(Func<(int R, int G, int B), bool> test) =>
        Enumerable.Range(0, Width * Height).Count(i => test(this[i % Width, i / Width]));
}
