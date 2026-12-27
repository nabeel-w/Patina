using System.Text.Json;
using System.Text.Json.Nodes;
using Xunit;

namespace Patina.Protocol.Tests;

public class MessageTests
{
    private static readonly string Folder = Path.Combine(AppContext.BaseDirectory, "samples");

    public static TheoryData<string> Files => [.. Directory.GetFiles(Folder).Select(path => Path.GetFileName(path))];

    private static JsonNode Read(string file) => JsonNode.Parse(File.ReadAllText(Path.Combine(Folder, file)))!;

    [Theory]
    [MemberData(nameof(Files))]
    public void Reads_each_sample_without_losing_anything(string file)
    {
        var sample = Read(file);
        var message = sample["message"]!;
        var envelope = (string)sample["envelope"]!;
        AssertUnchanged(envelope, message);
        if ((string?)sample["body"] is { } body)
            AssertUnchanged(body, message[envelope == "Request" ? "params" : "result"]!);
    }

    private static void AssertUnchanged(string typeName, JsonNode json)
    {
        var type = typeof(Request).Assembly.GetType($"Patina.Protocol.{typeName}", throwOnError: true)!;
        var written = JsonSerializer.SerializeToNode(json.Deserialize(type, Wire.Options), type, Wire.Options);
        Assert.True(JsonNode.DeepEquals(json, written), $"Expected {json.ToJsonString()}\nbut got {written?.ToJsonString()}");
    }

    [Fact]
    public void Compile_errors_keep_their_position_and_code()
    {
        var response = Read("build-compile-error.json")["message"].Deserialize<Response>(Wire.Options)!;

        Assert.Equal(FailureKind.Compile, response.Error!.Data!.Kind);
        var error = Assert.Single(response.Error.Data.Diagnostics!);
        Assert.Equal((14, 22, "CS1061"), (error.Line, error.Column, error.Code));
        Assert.Contains("BoolUnion", error.Message);
    }

    [Theory]
    [InlineData("""{"line":1,"column":1,"code":"CS1"}""")]
    [InlineData("""{"line":1,"column":1,"code":"CS1","message":null}""")]
    public void A_missing_or_empty_field_is_rejected(string json)
    {
        Assert.Throws<JsonException>(() => JsonSerializer.Deserialize<Diagnostic>(json, Wire.Options));
    }

    [Fact]
    public void Matching_versions_are_accepted()
    {
        Assert.Null(Handshake.Check(ProtocolVersion.Current));
    }

    [Fact]
    public void A_version_mismatch_names_both_versions_and_what_to_do()
    {
        var expected = Read("initialize-version-mismatch.json")["message"]!["error"];

        Assert.True(JsonNode.DeepEquals(expected, JsonSerializer.SerializeToNode(Handshake.Check(99), Wire.Options)));
    }
}
