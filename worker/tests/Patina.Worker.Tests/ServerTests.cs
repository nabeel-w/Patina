using Patina.Protocol;
using Xunit;

namespace Patina.Worker.Tests;

public class ServerTests
{
    private const string Endless = "while (true) { }";

    [Fact]
    public async Task Refuses_another_protocol_version_and_everything_before_initialize()
    {
        await using var worker = await WorkerProcess.Start(initialize: false);

        var early = await worker.Ask(Methods.Build, worker.Request(Models.Bracket));
        var mismatch = await worker.Ask(Methods.Initialize, new { protocolVersion = 99, somethingNew = true });
        var stillClosed = await worker.Ask(Methods.Build, worker.Request(Models.Bracket));

        Assert.Equal(FailureKind.NotInitialized, early.Error!.Data!.Kind);
        Assert.Equal(FailureKind.VersionMismatch, mismatch.Error!.Data!.Kind);
        Assert.Contains("99", mismatch.Error.Message);
        Assert.Equal(FailureKind.NotInitialized, stillClosed.Error!.Data!.Kind);
    }

    [Theory]
    [InlineData("""{"protocolVersion":"1"}""")]
    [InlineData("""{"protocolVersion":null}""")]
    [InlineData("""{}""")]
    [InlineData("""[]""")]
    public async Task An_unreadable_version_is_an_error_and_not_a_crash(string parameters)
    {
        await using var worker = await WorkerProcess.Start(initialize: false);

        await worker.SendLine($$"""{"jsonrpc":"2.0","id":1,"method":"initialize","params":{{parameters}}}""");

        Assert.Equal(ErrorCodes.InvalidParams, (await worker.Receive()).Error!.Code);
        Assert.Equal(0, await worker.Close());
    }

    [Theory]
    [InlineData("not json", ErrorCodes.ParseError)]
    [InlineData("[]", ErrorCodes.ParseError)]
    [InlineData("null", ErrorCodes.InvalidRequest)]
    [InlineData("""{"jsonrpc":"1.0","id":7,"method":"build"}""", ErrorCodes.InvalidRequest)]
    [InlineData("""{"jsonrpc":"2.0","id":7,"method":"fly"}""", ErrorCodes.MethodNotFound)]
    [InlineData("""{"jsonrpc":"2.0","id":7,"method":"build"}""", ErrorCodes.InvalidParams)]
    [InlineData("""{"jsonrpc":"2.0","id":7,"method":"build","params":{"modelPath":"/x"}}""", ErrorCodes.InvalidParams)]
    public async Task Bad_messages_get_an_error_and_the_worker_carries_on(string line, int code)
    {
        await using var worker = await WorkerProcess.Start();

        await worker.SendLine(line);
        var response = await worker.Receive();

        Assert.Equal(code, response.Error!.Code);
        Assert.True((await worker.Build(Models.WithBuild("return Sphere(lib);"))).VolumeMm3 > 0);
    }

    [Fact]
    public async Task A_missing_model_is_explained()
    {
        await using var worker = await WorkerProcess.Start();

        var response = await worker.Ask(Methods.Build, worker.Request("") with { ModelPath = "/nowhere/Bracket.cs" });

        Assert.Equal(FailureKind.ModelNotFound, response.Error!.Data!.Kind);
    }

    [Fact]
    public async Task Cancelling_stops_the_model_and_the_next_build_works()
    {
        await using var worker = await WorkerProcess.Start();

        var id = await worker.Send(Methods.Build, worker.Request(Models.WithBuild(Endless)));
        await worker.WaitFor(Stage.Build);
        await worker.Cancel(id);
        var response = await worker.Receive();

        Assert.Equal((id, FailureKind.Cancelled), (response.Id, response.Error!.Data!.Kind));
        Assert.True((await worker.Build(Models.WithBuild("return Sphere(lib);"))).VolumeMm3 > 0);
    }

    [Fact]
    public async Task Closing_the_input_stops_a_running_build()
    {
        await using var worker = await WorkerProcess.Start();

        await worker.Send(Methods.Build, worker.Request(Models.WithBuild(Endless)));
        await worker.WaitFor(Stage.Build);

        Assert.Equal(0, await worker.Close());
    }
}
