using System.Reflection;
using PicoGK;
using Xunit;

namespace Patina.ApiReference.Tests;

// The expected ids are copied from PicoGK.xml in the PicoGK 2.4.1 package.
public sealed class DocumentationIdTests
{
    [Fact]
    public void Types_including_nested_ones()
    {
        Assert.Equal("T:PicoGK.Voxels", DocumentationIds.For(typeof(Voxels)));
        Assert.Equal("T:PicoGK.OpenVdbFile.EFieldType", DocumentationIds.For(typeof(OpenVdbFile.EFieldType)));
    }

    [Fact]
    public void Methods_with_by_reference_parameters()
    {
        var method = typeof(Voxels).GetMethod(nameof(Voxels.BoolAdd))!;
        Assert.Equal("M:PicoGK.Voxels.BoolAdd(PicoGK.Voxels@)", DocumentationIds.For(method));
        var properties = typeof(Voxels).GetMethod(nameof(Voxels.CalculateProperties))!;
        Assert.Equal("M:PicoGK.Voxels.CalculateProperties(System.Single@,PicoGK.BBox3@)", DocumentationIds.For(properties));
    }

    [Fact]
    public void Constructors_and_generic_parameters()
    {
        var constructor = typeof(Voxels).GetConstructor([typeof(Library)])!;
        Assert.Equal("M:PicoGK.Voxels.#ctor(PicoGK.Library)", DocumentationIds.For(constructor));
        var all = typeof(Voxels).GetMethod(nameof(Voxels.BoolAddAll))!;
        Assert.Equal(
            "M:PicoGK.Voxels.BoolAddAll(System.Collections.Generic.IEnumerable{PicoGK.Voxels}@)",
            DocumentationIds.For(all));
    }

    [Fact]
    public void Fields_and_properties()
    {
        Assert.Equal("F:PicoGK.BBox3.vecMin", DocumentationIds.For(typeof(BBox3).GetField(nameof(BBox3.vecMin))!));
        Assert.Equal(
            "P:PicoGK.IBoundedImplicit.oBounds",
            DocumentationIds.For(typeof(IBoundedImplicit).GetProperty(nameof(IBoundedImplicit.oBounds), BindingFlags.Public | BindingFlags.Instance)!));
    }
}
