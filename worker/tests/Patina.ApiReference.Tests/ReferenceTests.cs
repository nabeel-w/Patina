using System.Text.Json;
using Xunit;

namespace Patina.ApiReference.Tests;

public sealed class ReferenceTests
{
    private static readonly string Root = FindRoot();

    private static readonly Lazy<Reference> Built = new(() =>
        Generator.Build(Generator.PicoGK, Generator.DocumentationPathFor(Generator.PicoGK), Path.Combine(Root, Generator.ExamplesPath)));

    private static string FindRoot()
    {
        var folder = new DirectoryInfo(AppContext.BaseDirectory);
        while (folder is not null && !File.Exists(Path.Combine(folder.FullName, "global.json"))) folder = folder.Parent;
        return folder?.FullName ?? throw new DirectoryNotFoundException("Couldn't find the repository root above the test folder.");
    }

    private static MemberEntry? Member(string name)
    {
        var dot = name.LastIndexOf('.');
        var type = Built.Value.Types.FirstOrDefault(t => t.Name == name[..dot]);
        return type?.Members.FirstOrDefault(m => m.Name == name[(dot + 1)..]);
    }

    [Fact]
    public void Committed_reference_is_up_to_date()
    {
        var committed = File.ReadAllText(Path.Combine(Root, Generator.OutputPath));
        Assert.True(
            Generator.IsSame(Built.Value, committed),
            $"{Generator.OutputPath} is out of date. Run \"bun run --cwd packages/reference generate\" and commit the result.");
    }

    [Fact]
    public void A_changed_reference_is_detected()
    {
        var changed = Built.Value with { Version = "2.4.2" };
        var committed = File.ReadAllText(Path.Combine(Root, Generator.OutputPath));
        Assert.False(Generator.IsSame(changed, committed));
        Assert.False(Generator.IsSame(Built.Value, "not json"));
    }

    [Fact]
    public void Matches_the_pinned_PicoGK_version()
    {
        Assert.Equal("PicoGK", Built.Value.Package);
        Assert.Equal("2.4.1", Built.Value.Version);
    }

    [Fact]
    public void Includes_members_that_PicoGK_xml_leaves_out()
    {
        var voxels = Built.Value.Types.Single(t => t.FullName == "PicoGK.Voxels");
        Assert.False(voxels.Documented);
        var global = Member("Library.oLibrary");
        Assert.NotNull(global);
        Assert.False(global.Documented);
        Assert.True(Built.Value.Counts.Undocumented > 100);
    }

    [Fact]
    public void Describes_documented_members()
    {
        var boolAdd = Member("Voxels.BoolAdd");
        Assert.NotNull(boolAdd);
        Assert.True(boolAdd.Documented);
        Assert.Equal("void BoolAdd(in Voxels voxOperand)", boolAdd.Signature);
        Assert.StartsWith("Performs a boolean union", boolAdd.Summary, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("Voxels", "static Voxels voxSphere(Library libSet, Vector3 vecCenter, float fRadius)")]
    [InlineData("Voxels", "Voxels(Library libSet, in IImplicit xImplicit, in BBox3 oBounds)")]
    [InlineData("Voxels", "void CalculateProperties(out float fVolumeCubicMM, out BBox3 oBBox)")]
    [InlineData("Voxels", "static Voxels operator +(Voxels voxA, Voxels voxB)")]
    [InlineData("IImplicit", "float fSignedDistance(in Vector3 vec)")]
    [InlineData("BBox3", "Vector3 vecMin")]
    [InlineData("Mesh", "void SaveToStlFile(string strFilePath, Mesh.EStlUnit eUnit = Mesh.EStlUnit.AUTO, Vector3? vecOffsetMM = null, float fScale = 1f)")]
    public void Writes_signatures_as_CSharp(string type, string signature)
    {
        Assert.Contains(signature, Built.Value.Types.Single(t => t.Name == type).Members.Select(m => m.Signature));
    }

    [Fact]
    public void Every_documentation_entry_matches_a_member()
    {
        var unmatched = Generator.UnmatchedDocumentation(Generator.PicoGK, Generator.DocumentationPathFor(Generator.PicoGK));
        Assert.Empty(unmatched);
    }

    [Fact]
    public void Every_example_names_real_members()
    {
        Assert.NotEmpty(Built.Value.Examples);
        foreach (var example in Built.Value.Examples)
        {
            Assert.NotEmpty(example.Uses);
            foreach (var name in example.Uses)
            {
                Assert.True(Member(name) is not null, $"{example.Name} uses {name}, which isn't in PicoGK {Built.Value.Version}.");
            }
        }
    }

    [Fact]
    public void Writes_plain_json()
    {
        var json = Generator.ToJson(Built.Value);
        Assert.EndsWith("}\n", json, StringComparison.Ordinal);
        Assert.DoesNotContain("\r", json, StringComparison.Ordinal);
        using var parsed = JsonDocument.Parse(json);
        Assert.Equal(Built.Value.Types.Count, parsed.RootElement.GetProperty("types").GetArrayLength());
    }
}
