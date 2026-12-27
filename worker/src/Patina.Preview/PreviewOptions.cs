using System.Numerics;

namespace Patina.Preview;

/// <summary>What to draw. The whole part always fits, so images from the same angle line up.</summary>
public sealed record PreviewOptions
{
    public View View { get; init; } = View.Isometric;

    /// <summary>Cuts the part open, or null to show all of it.</summary>
    public Section? Section { get; init; }

    /// <summary>Failed areas to mark.</summary>
    public IReadOnlyList<Highlight> Highlights { get; init; } = [];

    public int WidthPx { get; init; } = 800;
    public int HeightPx { get; init; } = 600;
}

/// <summary>Where to look from. Z is up.</summary>
/// <param name="AzimuthDegrees">0 looks from the front (-Y) with X to the right. 90 looks from the right (+X).</param>
/// <param name="ElevationDegrees">0 is level, 90 looks straight down and -90 straight up.</param>
public sealed record View(double AzimuthDegrees, double ElevationDegrees)
{
    public static readonly View Front = new(0, 0);
    public static readonly View Right = new(90, 0);
    public static readonly View Back = new(180, 0);
    public static readonly View Left = new(270, 0);
    public static readonly View Top = new(0, 90);
    public static readonly View Bottom = new(0, -90);
    public static readonly View Isometric = new(45, 35.264);
}

public enum Axis { X, Y, Z }

/// <summary>A flat cut across an axis. The side nearer the viewer is removed.</summary>
public sealed record Section(Axis Axis, double PositionMm);

/// <summary>An area to mark as failed. A very small one is drawn at least two pixels in radius, so that it can be seen.</summary>
public sealed record Highlight(Vector3 CentreMm, double RadiusMm);

/// <param name="Png">The image file.</param>
/// <param name="MmPerPixel">Size of one pixel on the part. There is no perspective, so it is the same everywhere.</param>
/// <param name="HighlightsVisible">
/// For each highlight, whether any of it can be seen. The rest are hidden inside or behind the part, and need another
/// angle or a section.
/// </param>
public sealed record PreviewImage(byte[] Png, double MmPerPixel, IReadOnlyList<bool> HighlightsVisible);

/// <summary>The preview can't be drawn. The message is written for the user.</summary>
public sealed class PreviewException(string message, Exception? inner = null) : Exception(message, inner);
