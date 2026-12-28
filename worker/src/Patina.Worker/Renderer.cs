using Patina.Preview;
using Patina.Protocol;

namespace Patina.Worker;

/// <summary>Draws images of a part from an STL file the worker wrote. It runs no model code.</summary>
internal static class Renderer
{
    public const int MaxViews = 6;

    public static RenderResult Render(RenderParams parameters, CancellationToken cancel)
    {
        if (parameters.Views.Count is < 1 or > MaxViews)
            throw Invalid($"Ask for 1 to {MaxViews} views, not {parameters.Views.Count}.");
        if (!File.Exists(parameters.StlPath))
            throw Invalid($"There is no part at {parameters.StlPath}. Build it first.");
        if (!Path.IsPathFullyQualified(parameters.OutputFolder))
            throw Invalid("The output folder must be an absolute path.");
        Directory.CreateDirectory(parameters.OutputFolder);

        var section = parameters.Section is { } cut
            ? new Section(cut.Axis switch { Protocol.Axis.X => Preview.Axis.X, Protocol.Axis.Y => Preview.Axis.Y, _ => Preview.Axis.Z }, cut.PositionMm)
            : null;
        var images = new List<RenderImage>();
        foreach (var (view, index) in parameters.Views.Select((view, index) => (view, index)))
        {
            cancel.ThrowIfCancellationRequested();
            var options = new PreviewOptions
            {
                View = new View(view.AzimuthDeg, view.ElevationDeg),
                Section = section,
                WidthPx = parameters.WidthPx,
                HeightPx = parameters.HeightPx,
            };
            PreviewImage image;
            try
            {
                image = PreviewRenderer.Render(parameters.StlPath, options);
            }
            catch (PreviewException error)
            {
                throw Invalid(error.Message);
            }
            var path = Path.Combine(parameters.OutputFolder, $"view-{index + 1}.png");
            File.WriteAllBytes(path, image.Png);
            images.Add(new RenderImage { Path = path, View = view, MmPerPixel = image.MmPerPixel });
        }
        return new RenderResult { Images = images };
    }

    private static BuildException Invalid(string message) => new(FailureKind.InvalidParameter, message);
}
