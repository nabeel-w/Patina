using Patina.Checks.Fluids;
using Xunit;

namespace Patina.Checks.Tests;

/// <summary>Compared with table 8 of IAPWS SR6-08(2011), which is there for checking a program.</summary>
public class LiquidWaterTests
{
    [Theory]
    [InlineData(260, 997.068360, 4300.17472, 3058.36075, 0.51562801)]
    [InlineData(298.15, 997.047013, 4181.44618, 889.996774, 0.60650231)]
    [InlineData(375, 957.009710, 4217.74697, 276.207245, 0.67791379)]
    public void Matches_the_check_values_of_the_release(double kelvin, double density, double heatCapacity, double viscosityMicroPaS, double conductivity)
    {
        var water = LiquidWater.AtKelvin(kelvin);
        Assert.Equal(density, water.DensityKgPerM3, 6);
        Assert.Equal(heatCapacity, water.HeatCapacityJPerKgK, 5);
        Assert.Equal(viscosityMicroPaS, water.ViscosityPaS * 1e6, 1e-5);
        Assert.Equal(conductivity, water.ConductivityWPerMK, 8);
    }

    [Fact]
    public void Takes_Celsius_and_only_where_water_is_liquid()
    {
        Assert.Equal(LiquidWater.AtKelvin(298.15), LiquidWater.At(25));
        Assert.True(LiquidWater.At(0).IsUsable && LiquidWater.At(100).IsUsable);
        // Mixing up °C and K, or a fluid that boils.
        foreach (var celsius in new[] { -0.1, 100.1, 298.15, double.NaN })
        {
            Assert.Throws<ArgumentOutOfRangeException>(() => LiquidWater.At(celsius));
            Assert.Throws<ArgumentOutOfRangeException>(() => WorkingFluid.Water.At(celsius));
            Assert.False(WorkingFluid.Water.Covers(celsius));
        }
    }

    [Fact]
    public void A_volume_flow_becomes_a_mass_flow_with_the_density_at_the_inlet()
    {
        // 2 l/min at 25 °C.
        Assert.Equal(2e-3 / 60 * 997.047013, WorkingFluid.Water.MassFlowKgPerS(2e-3 / 60, 25), 9);
        var oil = WorkingFluid.Own(new(870, 2000, 0.03, 0.13), "a data sheet");
        Assert.Equal(0.87, oil.MassFlowKgPerS(1e-3, 80), 12);
        Assert.Contains("a data sheet", oil.Description);
        Assert.Equal(0.03 * 2000 / 0.13, oil.At(-40).Prandtl, 9);
        Assert.Throws<ArgumentException>(() => WorkingFluid.Own(new(870, 0, 0.03, 0.13), "a data sheet"));
    }
}
