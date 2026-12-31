using Patina.Checks.Materials;
using Xunit;

namespace Patina.Checks.Tests;

public class MaterialListTests
{
    [Theory]
    [InlineData("alsi10mg-lpbf-as-built")]
    [InlineData("316l-lpbf-as-built")]
    [InlineData("ti-6al-4v-lpbf-as-built")]
    [InlineData("pla-fdm")]
    [InlineData("petg-fdm")]
    [InlineData("pa12-sls")]
    public void Starter_list_covers_the_planned_materials(string id)
    {
        var material = MaterialList.Starter.Find(id);

        Assert.NotNull(material);
        Assert.NotNull(material.DensityKgPerMm3);
        Assert.NotNull(material.YoungsModulusMPa);
        Assert.NotNull(material.YieldStrengthMPa);
        Assert.NotNull(material.ThermalConductivityWPerMmK);
    }

    [Fact]
    public void Every_starter_value_has_a_source_a_link_and_a_condition()
    {
        foreach (var material in MaterialList.Starter.Materials)
        {
            SourcedValue?[] values =
            [
                material.Density, material.YoungsModulus, material.PoissonsRatio, material.YieldStrength,
                material.ThermalConductivity, material.ThermalExpansion,
            ];
            Assert.All(values.OfType<SourcedValue>(), value =>
            {
                Assert.NotEmpty(value.Source);
                Assert.NotEmpty(value.Condition);
                Assert.StartsWith("https://", value.Url);
            });
        }
    }

    [Fact]
    public void Properties_without_a_trustworthy_source_are_missing_not_guessed()
    {
        Assert.DoesNotContain(MaterialList.Starter.Materials, it => it.PoissonsRatio is null);
        // docs/simulation.md says what was found for these.
        Assert.Equal(["petg-fdm", "pa12-sls"], MaterialList.Starter.Materials.Where(it => it.ThermalExpansion is null).Select(it => it.Id));
    }

    [Theory]
    [InlineData("alsi10mg-lpbf-as-built", 20)]
    [InlineData("alsi10mg-lpbf-stress-relieved", 20)]
    [InlineData("316l-lpbf-as-built", 15.72)]
    [InlineData("ti-6al-4v-lpbf-as-built", 8.7)]
    [InlineData("ti-6al-4v-lpbf-heat-treated", 9.0)]
    [InlineData("pla-fdm", 96)]
    public void Thermal_expansions_are_the_measured_ones(string id, double perMillionK) =>
        Assert.Equal(perMillionK * 1e-6, MaterialList.Starter.Find(id)!.ThermalExpansionPerK!.Value, 1e-12);

    [Theory]
    [InlineData("alsi10mg-lpbf-as-built", 0.337)]
    [InlineData("alsi10mg-lpbf-stress-relieved", 0.340)]
    [InlineData("ti-6al-4v-lpbf-heat-treated", 0.30)]
    [InlineData("pla-fdm", 0.3289)]
    [InlineData("petg-fdm", 0.33)]
    public void Poissons_ratios_are_the_measured_ones(string id, double ratio) =>
        Assert.Equal(ratio, MaterialList.Starter.Find(id)!.PoissonsRatio!.Value);

    // The same source gives E and G, measured on the same pieces: E = 2G(1 + ν) for a material that is alike in all directions.
    [Theory]
    [InlineData("alsi10mg-lpbf-as-built", 67.7, 25.3)]
    [InlineData("alsi10mg-lpbf-stress-relieved", 71.1, 26.5)]
    public void The_aluminium_values_fit_the_sources_own_moduli(string id, double youngsGPa, double shearGPa) =>
        Assert.Equal(youngsGPa / (2 * shearGPa) - 1, MaterialList.Starter.Find(id)!.PoissonsRatio!.Value, 0.003);

    // 1 cm³ is 1000 mm³, so 2.7 g/cm³ is 2.7 kg per million mm³.
    [Theory]
    [InlineData("2.7", "g/cm3")]
    [InlineData("2700", "kg/m3")]
    public void Converts_density_to_kg_per_cubic_mm(string value, string unit)
    {
        Assert.Equal(2.7, AddWith("density", Value(value, unit)).DensityKgPerMm3!.Value * 1e6, 12);
    }

    [Fact]
    public void Converts_stiffness_strength_and_conductivity()
    {
        Assert.Equal(70_000, AddWith("youngs_modulus", Value("70", "GPa")).YoungsModulusMPa!.Value, 9);
        Assert.Equal(250, AddWith("yield_strength", Value("250", "MPa")).YieldStrengthMPa!.Value, 9);
        // 150 W/(m K) through a metre is 0.15 W/K for each millimetre.
        Assert.Equal(0.15, AddWith("thermal_conductivity", Value("150", "W/(m K)")).ThermalConductivityWPerMmK!.Value, 12);
        Assert.Null(AddWith("yield_strength", Value("250", "MPa")).DensityKgPerMm3);
        // A metre gets 16 µm longer for each kelvin.
        Assert.Equal(1.6e-5, AddWith("thermal_expansion", Value("16", "10^-6/K")).ThermalExpansionPerK!.Value, 1e-15);
    }

    [Fact]
    public void Users_can_add_materials_from_a_file()
    {
        var path = Path.GetTempFileName();
        try
        {
            File.WriteAllText(path, """
                materials:
                  - id: my-pla
                    name: My PLA
                    properties:
                      yield_strength:
                        value: 41
                        unit: MPa
                        condition: printed upright, 0.2 mm layers
                        source: own tensile test, 5 samples
                """);
            var list = MaterialList.Starter.WithFile(path);

            Assert.Equal(41, list.Find("my-pla")!.YieldStrengthMPa);
            Assert.NotNull(list.Find("pla-fdm"));
            Assert.Null(MaterialList.Starter.Find("my-pla"));
        }
        finally
        {
            File.Delete(path);
        }
    }

    [Theory]
    [InlineData("{ value: 41, unit: MPa, condition: c, source: ' ' }", "has no source")]
    [InlineData("{ value: 41, unit: MPa, condition: c }", "has no source")]
    [InlineData("{ value: 41, unit: MPa, source: s }", "has no condition")]
    [InlineData("{ value: 41, unit: psi, condition: c, source: s }", "Use \"MPa\" or \"GPa\"")]
    [InlineData("{ value: 41, condition: c, source: s }", "Use \"MPa\" or \"GPa\"")]
    [InlineData("{ unit: MPa, condition: c, source: s }", "above 0")]
    [InlineData("{ value: 0, unit: MPa, condition: c, source: s }", "above 0")]
    [InlineData("{ value: -5, unit: MPa, condition: c, source: s }", "above 0")]
    [InlineData("{ value: .nan, unit: MPa, condition: c, source: s }", "above 0")]
    [InlineData("{ value: .inf, unit: MPa, condition: c, source: s }", "above 0")]
    [InlineData("{ value: strong, unit: MPa, condition: c, source: s }", "line 1")]
    [InlineData("{ value: '1,5', unit: MPa, condition: c, source: s }", "line 1")]
    public void Refuses_values_that_cannot_be_trusted(string value, string expected)
    {
        var error = Assert.Throws<MaterialException>(() => AddWith("yield_strength", value));

        Assert.StartsWith("mine.yaml", error.Message);
        Assert.Contains(expected, error.Message);
    }

    [Theory]
    [InlineData("{ id: pla-fdm, name: Mine }", "already used")]
    [InlineData("{ name: Mine }", "no id")]
    [InlineData("{ id: x }", "no name")]
    [InlineData("{ id: x, name: X, properties: { yeild_strength: } }", "yeild_strength")]
    [InlineData("{ id: x, name: X, name: Y }", "name")]
    [InlineData("~", "empty entry")]
    public void Refuses_materials_that_would_be_misread(string material, string expected)
    {
        Assert.Contains(expected, Assert.Throws<MaterialException>(() => Add(material)).Message);
    }

    [Fact]
    public void Refuses_an_impossible_poissons_ratio()
    {
        var error = Assert.Throws<MaterialException>(() => AddWith("poissons_ratio", Value("0.5", "none")));

        Assert.Contains("below 0.5", error.Message);
    }

    [Fact]
    public void Explains_a_missing_or_broken_file()
    {
        var missing = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString(), "none.yaml");

        Assert.Contains(missing, Assert.Throws<MaterialException>(() => MaterialList.Starter.WithFile(missing)).Message);
        Assert.Throws<MaterialException>(() => MaterialList.Starter.With("materials: [", "mine.yaml"));
        Assert.Throws<MaterialException>(() => MaterialList.Starter.With("", "mine.yaml"));
        Assert.Throws<MaterialException>(() => MaterialList.Starter.With("{}", "mine.yaml"));
    }

    private static Material AddWith(string property, string value) =>
        Add($"{{ id: x, name: X, properties: {{ {property}: {value} }} }}");

    private static Material Add(string material) =>
        MaterialList.Starter.With($"materials: [{material}]", "mine.yaml").Find("x")!;

    private static string Value(string value, string unit) =>
        $"{{ value: {value}, unit: {unit}, condition: as printed, source: own test }}";
}
