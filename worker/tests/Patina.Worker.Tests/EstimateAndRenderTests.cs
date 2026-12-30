using System.Text.Json;
using Patina.Checks.Formulas;
using Patina.Protocol;
using Xunit;

namespace Patina.Worker.Tests;

public class EstimateAndRenderTests
{
    private static T Result<T>(Response response)
    {
        Assert.Null(response.Error);
        return response.Result!.Value.Deserialize<T>(Wire.Options)!;
    }

    private static EstimateParams Formula(string? name, params (string Name, double Value)[] inputs) =>
        new() { Formula = name, Inputs = inputs.ToDictionary(it => it.Name, it => it.Value) };

    [Fact]
    public async Task Lists_every_formula_whose_inputs_are_numbers()
    {
        await using var worker = await WorkerProcess.Start();

        var result = Result<EstimateResult>(await worker.Ask(Methods.Estimate, Formula(null)));

        Assert.Null(result.Formula);
        var ids = result.Formulas.Select(it => it.Id).ToList();
        Assert.Equal(
            ["AxialStress", "BendingStress", "BoltBearingStress", "CantileverDeflection", "ColumnBuckling", "PressureHoopStress"],
            ids.Take(6).Order());
        // Every heat formula takes only numbers.
        Assert.Equal(HeatFormulas.All.Select(it => it.Name).Order(), result.Formulas.Skip(6).Select(it => it.Name).Order());
        Assert.Contains("NusseltRound", ids);
        var axial = result.Formulas.Single(it => it.Id == "AxialStress");
        Assert.Equal(["forceN", "areaMm2", "widthMm", "distanceMm"], axial.Inputs);
        Assert.Equal(StructuralFormulas.AxialStressFormula.Source, axial.Source);
    }

    // σ = F / A = 1000 N / 80 mm² = 12.5 MPa. The same known answer as the formula's own test.
    [Fact]
    public async Task Runs_a_formula_and_gets_the_known_answer()
    {
        await using var worker = await WorkerProcess.Start();

        var result = Result<EstimateResult>(await worker.Ask(
            Methods.Estimate, Formula("axialstress", ("forceN", 1000), ("areaMm2", 80), ("widthMm", 10), ("distanceMm", 30))));

        Assert.Equal(12.5, result.Value!.Value, 9);
        Assert.Null(result.InconclusiveReason);
        Assert.Equal("AxialStress", result.Formula!.Id);
        Assert.Empty(result.Formulas);
    }

    [Fact]
    public async Task Says_why_outside_the_valid_range_and_gives_no_value()
    {
        await using var worker = await WorkerProcess.Start();

        // Too near the load: the distance is less than one width.
        var result = Result<EstimateResult>(await worker.Ask(
            Methods.Estimate, Formula("AxialStress", ("forceN", 1000), ("areaMm2", 80), ("widthMm", 10), ("distanceMm", 2))));

        Assert.Null(result.Value);
        Assert.False(string.IsNullOrWhiteSpace(result.InconclusiveReason));
        Assert.Null(result.OutsideRange);

        // Between laminar and turbulent there is a number to show, but still no value.
        var flow = Result<EstimateResult>(await worker.Ask(Methods.Estimate, Formula("FrictionFactorRound", ("reynoldsNumber", 5000))));
        Assert.Null(flow.Value);
        Assert.Contains("Between 2300 and 10000", flow.InconclusiveReason);
        Assert.Equal(Math.Pow(1.82 * Math.Log10(5000) - 1.64, -2), flow.OutsideRange!.Value, 12);
    }

    // Lienhard and Lienhard, A Heat Transfer Textbook, example 7.7. The same known answer as the formula's own test.
    [Fact]
    public async Task Runs_a_heat_formula_and_gets_the_known_answer()
    {
        await using var worker = await WorkerProcess.Start();

        var result = Result<EstimateResult>(await worker.Ask(Methods.Estimate, Formula(
            "NusseltRectangular", ("reynoldsNumber", 19_011), ("prandtlNumber", 0.713), ("lengthMm", 15_000), ("hydraulicDiameterMm", 300), ("aspectRatio", 1))));

        Assert.Equal(49.82, result.Value!.Value, 0.01);
    }

    [Theory]
    [InlineData("Teleport", "There is no formula called \"Teleport\"")]
    [InlineData("LatticeStiffness", "There is no formula called \"LatticeStiffness\"")]
    public async Task Refuses_a_formula_it_does_not_offer(string name, string message)
    {
        await using var worker = await WorkerProcess.Start();

        var response = await worker.Ask(Methods.Estimate, Formula(name));

        Assert.Equal(FailureKind.InvalidParameter, response.Error!.Data!.Kind);
        Assert.Contains(message, response.Error.Message);
        Assert.Contains("AxialStress", response.Error.Message);
    }

    [Fact]
    public async Task Names_missing_and_unknown_inputs_and_carries_on()
    {
        await using var worker = await WorkerProcess.Start();

        var missing = await worker.Ask(Methods.Estimate, Formula("BoltBearingStress", ("forceN", 100)));
        var extra = await worker.Ask(
            Methods.Estimate, Formula("BoltBearingStress", ("forceN", 100), ("diameterMm", 6), ("thicknessMm", 3), ("colour", 1)));
        var fine = await worker.Ask(
            Methods.Estimate, Formula("BoltBearingStress", ("forceN", 600), ("diameterMm", 6), ("thicknessMm", 4)));

        Assert.Contains("needs diameterMm, thicknessMm", missing.Error!.Message);
        Assert.Contains("no input called colour", extra.Error!.Message);
        Assert.Equal(600.0 / (6 * 4), Result<EstimateResult>(fine).Value!.Value, 9); // σ = F / (d t)
    }

    [Fact]
    public async Task Draws_a_built_part_from_each_view_with_a_section()
    {
        await using var worker = await WorkerProcess.Start();
        var built = await worker.Build(Models.WithBuild("return Sphere(lib);"));
        var folder = Path.Combine(worker.OutputFolder, "images");

        var result = Result<RenderResult>(await worker.Ask(Methods.Render, new RenderParams
        {
            StlPath = built.StlPath,
            OutputFolder = folder,
            Views = [new() { AzimuthDeg = 0, ElevationDeg = 0 }, new() { AzimuthDeg = 45, ElevationDeg = 35.264 }],
            Section = new RenderSection { Axis = Axis.Y, PositionMm = 0 },
            WidthPx = 320,
            HeightPx = 240,
        }));

        Assert.Equal(2, result.Images.Count);
        foreach (var image in result.Images)
        {
            var bytes = File.ReadAllBytes(image.Path);
            Assert.Equal([0x89, (byte)'P', (byte)'N', (byte)'G'], bytes[..4]);
            Assert.True(image.MmPerPixel > 0);
            Assert.StartsWith(folder, image.Path);
        }
        Assert.Equal(45, result.Images[1].View.AzimuthDeg);
    }

    [Fact]
    public async Task Refuses_a_render_it_cannot_do_and_carries_on()
    {
        await using var worker = await WorkerProcess.Start();
        var view = new RenderView { AzimuthDeg = 0, ElevationDeg = 0 };
        RenderParams Params(string stl, int views = 1, int width = 320) => new()
        {
            StlPath = stl,
            OutputFolder = Path.Combine(worker.OutputFolder, "images"),
            Views = [.. Enumerable.Repeat(view, views)],
            WidthPx = width,
            HeightPx = 240,
        };
        var built = await worker.Build(Models.WithBuild("return Sphere(lib);"));

        var missing = await worker.Ask(Methods.Render, Params("/nowhere/part.stl"));
        var none = await worker.Ask(Methods.Render, Params(built.StlPath, views: 0));
        var many = await worker.Ask(Methods.Render, Params(built.StlPath, views: 7));
        var huge = await worker.Ask(Methods.Render, Params(built.StlPath, width: 100_000));
        var edgeOn = await worker.Ask(Methods.Render, Params(built.StlPath) with
        {
            Section = new RenderSection { Axis = Axis.X, PositionMm = 0 },
        });

        Assert.Contains("Build it first", missing.Error!.Message);
        Assert.Contains("1 to 6 views", none.Error!.Message);
        Assert.Contains("1 to 6 views", many.Error!.Message);
        Assert.Equal(FailureKind.InvalidParameter, huge.Error!.Data!.Kind);
        Assert.Contains("edge-on", edgeOn.Error!.Message);
        Assert.Single(Result<RenderResult>(await worker.Ask(Methods.Render, Params(built.StlPath))).Images);
    }
}
