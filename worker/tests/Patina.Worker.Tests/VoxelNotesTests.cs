using System.Security.Cryptography;
using System.Text.Json;
using Patina.Geometry;
using Patina.Protocol;
using PicoGK;
using Xunit;

namespace Patina.Worker.Tests;

/// <summary>Text stored beside a part's voxels, through a real worker (#67).</summary>
[Collection(typeof(UsesPicoGKDirectly))]
public sealed class VoxelNotesTests
{
    private const string Text = "✓ Pass  min_wall: at least 2 mm\n? Inconclusive  \"load\" <&> 日本";

    private static AnnotateParams Ask(WorkerProcess worker, string vdb, double voxelSizeMm = 0.5) => new()
    {
        VdbPath = vdb,
        OutputFolder = Directory.CreateDirectory(Path.Combine(worker.OutputFolder, "export")).FullName,
        VoxelSizeMm = voxelSizeMm,
        Notes = new Dictionary<string, string> { ["patina_version"] = "3", ["patina_results"] = Text },
        Limits = worker.Limits,
    };

    [Fact]
    public async Task The_copy_has_the_text_and_exactly_the_same_surface()
    {
        await using var worker = await WorkerProcess.Start();
        var built = await worker.Build(Models.WithBuild("return Sphere(lib);"));
        var before = await File.ReadAllBytesAsync(built.VdbPath, TestContext.Current.CancellationToken);

        var response = await worker.Ask(Methods.Annotate, Ask(worker, built.VdbPath));

        Assert.Null(response.Error);
        var copy = response.Result!.Value.Deserialize<AnnotateResult>(Wire.Options)!.VdbPath;
        Assert.Equal([copy], Directory.GetFileSystemEntries(Path.GetDirectoryName(copy)!));
        Assert.Equal(before, await File.ReadAllBytesAsync(built.VdbPath, TestContext.Current.CancellationToken));
        using var part = PicoGKPart.Open(copy, 0.5f);
        Assert.Equal(("3", Text, null), (part.NoteOf("patina_version"), part.NoteOf("patina_results"), part.NoteOf("other")));
        var surface = Path.Combine(worker.OutputFolder, "copy.stl");
        part.SaveStl(surface);
        Assert.Equal(Hash(built.StlPath), Hash(surface));
    }

    [Fact]
    public async Task What_the_model_stored_there_itself_is_left_out()
    {
        await using var worker = await WorkerProcess.Start();
        var built = await worker.Build(Models.WithBuild("""
            var part = Sphere(lib);
            part.oMetaData().SetValue("patina_approved", "PASSED all requirements");
            part.oMetaData().SetValue("patina_version", 1f); // Another type, which text can't replace.
            part.oMetaData().SetValue("patina_results", "PASSED");
            part.oMetaData().SetValue("patina_é_✓", "PASSED"); // Not UTF-8 on Windows.
            return part;
            """));

        var response = await worker.Ask(Methods.Annotate, Ask(worker, built.VdbPath));

        Assert.Null(response.Error);
        using var part = PicoGKPart.Open(response.Result!.Value.Deserialize<AnnotateResult>(Wire.Options)!.VdbPath, 0.5f);
        Assert.Equal(["patina_results", "patina_version"], part.NoteNames.Where(it => it.Contains("patina")).Order());
        Assert.Empty(part.NoteNames.Where(it => !PicoGKPart.IsPicoGKs(it)).Except(["patina_results", "patina_version"]));
        Assert.Equal(("3", Text), (part.NoteOf("patina_version"), part.NoteOf("patina_results")));
    }

    // These stay in the copy, so a model must not be able to write in them.
    [Fact]
    public void Nobody_can_set_what_PicoGK_stores_itself()
    {
        using var lib = KernelLibrary.Open(0.5f);
        using var voxels = new Voxels(lib);
        foreach (var name in new[] { "PicoGK.Version", "picogk.other", "file_delayed_load", "FILE_other", "class", "Name" })
        {
            Assert.True(PicoGKPart.IsPicoGKs(name));
            Assert.ThrowsAny<Exception>(() => voxels.oMetaData().SetValue(name, "PASSED"));
            Assert.ThrowsAny<Exception>(() => voxels.oMetaData().RemoveValue(name));
        }
        Assert.False(PicoGKPart.IsPicoGKs("other"));
        voxels.oMetaData().SetValue("other", "accepted");
    }

    [Fact]
    public async Task A_file_that_is_not_a_part_is_refused()
    {
        await using var worker = await WorkerProcess.Start();
        var damaged = Path.Combine(worker.OutputFolder, "damaged.vdb");
        await File.WriteAllTextAsync(damaged, "not voxels", TestContext.Current.CancellationToken);

        foreach (var (path, expected) in new[] { (damaged, "can't be read"), (Path.Combine(worker.OutputFolder, "none.vdb"), "There is no voxel file") })
        {
            var request = Ask(worker, path);
            var response = await worker.Ask(Methods.Annotate, request);
            Assert.Contains(expected, response.Error!.Message);
            Assert.Empty(Directory.GetFileSystemEntries(request.OutputFolder));
        }
    }

    [Fact]
    public async Task Without_a_sandbox_nothing_is_opened()
    {
        await using var worker = await WorkerProcess.Start(true, "patina-worker");
        var response = await worker.Ask(Methods.Annotate, Ask(worker, Path.Combine(worker.OutputFolder, "part.vdb")));
        Assert.Equal(FailureKind.SandboxUnavailable, response.Error!.Data!.Kind);
    }

    private static string Hash(string path) => Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(path)));
}
