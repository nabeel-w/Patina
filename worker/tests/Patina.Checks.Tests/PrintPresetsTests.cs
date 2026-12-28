using Patina.Checks.Printing;
using Xunit;

namespace Patina.Checks.Tests;

public class PrintPresetsTests
{
    // Copied from the Protolabs design guide named in printing.yaml.
    [Theory]
    [InlineData("metal-powder-bed", 45)]
    [InlineData("metal-powder-bed-316l", 55)]
    public void Starter_presets_match_their_source(string id, double angle)
    {
        var preset = PrintPresets.Starter.Find(id)!;

        Assert.Equal(angle, preset.OverhangAngle.Value);
        Assert.Equal(0.5, preset.OverhangWidth.Value);
        Assert.Equal(2, preset.BridgeWidth.Value);
        Assert.Equal(1, preset.MinWall.Value);
        Assert.All([preset.OverhangAngle, preset.OverhangWidth, preset.BridgeWidth, preset.MinWall], value =>
        {
            Assert.NotEmpty(value.Source);
            Assert.StartsWith("https://", value.Url);
        });
    }

    [Fact]
    public void A_user_can_add_a_preset_but_not_replace_one()
    {
        var presets = PrintPresets.Starter.With(Preset("ours", width: "0"), "ours.yaml");

        Assert.Equal(0, presets.Find("ours")!.OverhangWidth.Value);
        Assert.NotNull(presets.Find("metal-powder-bed"));
        var error = Assert.Throws<PrintPresetException>(() => presets.With(Preset("metal-powder-bed"), "ours.yaml"));
        Assert.Contains("already used", error.Message);
    }

    [Theory]
    [InlineData("0", "0.5", "deg", "test", "overhang_angle needs a value over 0 and at most 90")]
    [InlineData("91", "0.5", "deg", "test", "overhang_angle needs a value over 0 and at most 90")]
    [InlineData(".nan", "0.5", "deg", "test", "overhang_angle needs a value")]
    [InlineData("45", "-1", "deg", "test", "overhang_width needs a value of 0 or more")]
    [InlineData("45", "0.5", "rad", "test", "Use \"deg\"")]
    [InlineData("45", "0.5", "deg", "", "has no source")]
    public void Refuses_a_limit_that_could_be_misread(string angle, string width, string unit, string source, string expected)
    {
        var error = Assert.Throws<PrintPresetException>(
            () => PrintPresets.Starter.With(Preset("ours", angle, width, unit, source), "ours.yaml"));

        Assert.StartsWith("ours.yaml", error.Message);
        Assert.Contains(expected, error.Message);
    }

    [Fact]
    public void Refuses_a_misspelt_limit() =>
        Assert.Throws<PrintPresetException>(
            () => PrintPresets.Starter.With(Preset("ours").Replace("min_wall", "minwall"), "ours.yaml"));

    private static string Preset(string id, string angle = "45", string width = "0.5", string unit = "deg", string source = "test") => $$"""
        presets:
          - id: {{id}}
            name: Ours
            overhang_angle: { value: {{angle}}, unit: {{unit}}, condition: test, source: "{{source}}" }
            overhang_width: { value: {{width}}, unit: mm, condition: test, source: test }
            bridge_width: { value: 2, unit: mm, condition: test, source: test }
            min_wall: { value: 0.8, unit: mm, condition: test, source: test }
        """;
}
