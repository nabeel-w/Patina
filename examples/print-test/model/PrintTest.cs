using System.Numerics;
using Patina.Sdk;
using PicoGK;

/// <summary>
/// Small pieces in steps, to find out what a printer can do: slopes, ledges, bridges, walls and gaps, on both sides of Patina's default
/// limits. Each row has the sizes in the order of the lists below, from the side with the corner that is cut off.
/// </summary>
[MaxSize(100, 40, 25)]
public sealed class PrintTest : IDesign
{
    public static readonly float[] Slopes = [20, 25, 30, 35, 40, 45, 50, 55, 60];    // degrees to the build plate
    public static readonly float[] Bridges = [1, 1.5f, 2, 2.5f, 3, 4, 6];            // mm between two posts
    public static readonly float[] Ledges = [0.3f, 0.5f, 0.7f, 1, 1.5f, 2];          // mm that stick out
    public static readonly float[] Walls = [0.3f, 0.5f, 0.8f, 1, 1.2f, 1.5f];        // mm thick
    public static readonly float[] Gaps = [0.2f, 0.3f, 0.5f, 0.8f, 1, 1.5f];         // mm wide

    private const float Base = 3, Post = 3, Depth = 6, Root = 1;

    public Voxels Build(Library lib)
    {
        var part = new Plate(new(0, 0, 0), new(92, 34, Base)).Build(lib);
        part.BoolSubtract(new Plate(new(-1, -1, -1), new(3, 3, Base + 1)).Build(lib));

        var x = 4f;
        foreach (var degrees in Slopes)
        {
            part.BoolAdd(Slope(lib, new(x, 2, Base), degrees));
            x += 9.5f;
        }
        x = 4;
        foreach (var span in Bridges)
        {
            part.BoolAdd(Bridge(lib, new(x, 12, Base), span));
            x += 2 * Post + span + 3;
        }
        x = 4;
        foreach (var reach in Ledges)
        {
            part.BoolAdd(Ledge(lib, new(x, 24, Base), reach));
            x += 7;
        }
        foreach (var thick in Walls)
        {
            part.BoolAdd(Wall(lib, new(x, 24, Base), thick));
            x += thick + 2.5f;
        }
        part.BoolAdd(Fins(lib, new(x, 24, Base), Gaps));
        return part;
    }

    /// <summary>An underside that rises from a post at this angle, 4 mm out.</summary>
    public static Voxels Slope(Library lib, Vector3 foot, float degrees)
    {
        const float top = 12, reach = 4;
        var piece = new Plate(foot - Vector3.UnitZ * Root, foot + new Vector3(Post, Depth, top + 2)).Build(lib);
        piece.BoolAdd(new Plate(foot + new Vector3(0, 0, top), foot + new Vector3(Post + reach, Depth, top + 2)).Build(lib));
        var corner = foot + new Vector3(Post, Depth / 2, top);
        piece.BoolAdd(new Rib(corner, new(0, 0, -reach * MathF.Tan(degrees * MathF.PI / 180)), new(reach, 0, 0), Depth).Build(lib));
        return piece;
    }

    /// <summary>A level underside between two posts.</summary>
    public static Voxels Bridge(Library lib, Vector3 foot, float span)
    {
        var piece = Upright(lib, foot, Post, 8);
        piece.BoolAdd(Upright(lib, foot + new Vector3(Post + span, 0, 0), Post, 8));
        piece.BoolAdd(new Plate(foot + new Vector3(0, 0, 5), foot + new Vector3(2 * Post + span, Depth, 8)).Build(lib));
        return piece;
    }

    /// <summary>A level underside that sticks out from a post, with nothing at its other end.</summary>
    public static Voxels Ledge(Library lib, Vector3 foot, float reach)
    {
        var piece = Upright(lib, foot, Post, 8);
        piece.BoolAdd(new Plate(foot + new Vector3(0, 0, 5), foot + new Vector3(Post + reach, Depth, 8)).Build(lib));
        return piece;
    }

    /// <summary>A wall that stands on its own.</summary>
    public static Voxels Wall(Library lib, Vector3 foot, float thick) => Upright(lib, foot, thick, 8);

    /// <summary>Fins of 2 mm with these gaps between them.</summary>
    public static Voxels Fins(Library lib, Vector3 foot, params float[] gaps)
    {
        var fins = Upright(lib, foot, 2, 8);
        foreach (var gap in gaps)
        {
            foot.X += 2 + gap;
            fins.BoolAdd(Upright(lib, foot, 2, 8));
        }
        return fins;
    }

    private static Voxels Upright(Library lib, Vector3 foot, float thick, float height) =>
        new Plate(foot - Vector3.UnitZ * Root, foot + new Vector3(thick, Depth, height)).Build(lib);
}
