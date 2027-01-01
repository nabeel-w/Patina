using System.Collections.Concurrent;
using System.Text;
using System.Text.Json;
using Patina.Geometry;
using Patina.Protocol;

namespace Patina.Worker;

/// <summary>Reads one message per line and answers. Builds run side by side, so a cancel is seen while they work.</summary>
/// <param name="screen">Whether <see cref="ModelScreen"/> checks each model. Always true outside tests.</param>
public sealed class Server(TextReader input, TextWriter output, ISandbox sandbox, bool screen)
{
    private readonly ConcurrentDictionary<int, CancellationTokenSource> _running = new();
    private readonly Lock _writing = new();
    private bool _initialized;

    /// <summary>Answers messages on standard input and output until the core closes them.</summary>
    public static async Task Serve(ISandbox sandbox, bool screen)
    {
        // On Windows, Ctrl+C in a terminal goes to every program there. The command decides what it means, and tells this one.
        if (OperatingSystem.IsWindows())
            Console.CancelKeyPress += (_, key) => key.Cancel |= key.SpecialKey == ConsoleSpecialKey.ControlC;
        var utf8 = new UTF8Encoding(false);
        var input = new StreamReader(Console.OpenStandardInput(), utf8);
        var output = new StreamWriter(Console.OpenStandardOutput(), utf8) { NewLine = "\n" };
        // Standard output carries only messages. Anything else printed by accident goes to standard error.
        Console.SetOut(Console.Error);
        await new Server(input, output, sandbox, screen).Run();
    }

    /// <summary>Returns when the core closes our input, after stopping any build.</summary>
    public async Task Run()
    {
        var builds = new List<Task>();
        while (await input.ReadLineAsync() is { } line)
        {
            builds.RemoveAll(build => build.IsCompleted);
            if (!string.IsNullOrWhiteSpace(line) && Handle(line) is { } build)
                builds.Add(build);
        }
        foreach (var source in _running.Values)
            source.Cancel();
        await Task.WhenAll(builds);
    }

    /// <summary>Returns a task only for work that continues after this message.</summary>
    private Task? Handle(string line)
    {
        Request request;
        try
        {
            request = JsonSerializer.Deserialize<Request>(line, Wire.Options)!;
        }
        catch (JsonException)
        {
            Fail(null, ErrorCodes.ParseError, "The message is not a valid JSON-RPC request. Send one JSON object per line.");
            return null;
        }
        if (request is not { Jsonrpc: "2.0" })
        {
            Fail(request?.Id, ErrorCodes.InvalidRequest, "Only JSON-RPC 2.0 is supported.");
            return null;
        }

        try
        {
            if (request.Method == Methods.Initialize)
                Initialize(request);
            else if (!_initialized)
                Fail(request.Id, new BuildException(FailureKind.NotInitialized, "Send initialize before anything else.").ToError());
            else if (request.Method == Methods.Build)
                return StartBuild(request);
            else if (request.Method == Methods.Cancel)
                Cancel(Read<CancelParams>(request));
            else if (request.Method == Methods.Estimate)
                Reply(request.Id, Estimator.Estimate(Read<EstimateParams>(request)));
            else if (request.Method == Methods.Render)
                return StartRender(request);
            else if (request.Method == Methods.Annotate)
                return StartAnnotate(request);
            else if (request.Method == Methods.PrintEstimate)
                return StartPrintEstimate(request);
            else if (request.Method == Methods.CompareScan)
                return StartCompareScan(request);
            else
                Fail(request.Id, ErrorCodes.MethodNotFound, $"There is no method called \"{request.Method}\".");
        }
        catch (JsonException error)
        {
            Fail(request.Id, ErrorCodes.InvalidParams, $"The parameters of \"{request.Method}\" are not valid. {error.Message}");
        }
        catch (BuildException error)
        {
            Fail(request.Id, error.ToError());
        }
        catch (Exception error)
        {
            // A request answered here runs in the read loop, so a mistake in Patina mustn't end the worker.
            Console.Error.WriteLine(error);
            Fail(request.Id, ErrorCodes.InternalError, $"Patina could not answer \"{request.Method}\". {error.Message} Try again.");
        }
        return null;
    }

    private static T Read<T>(Request request) =>
        (request.Params ?? throw new JsonException("They are missing.")).Deserialize<T>(Wire.Options)!;

    private void Initialize(Request request)
    {
        // Read on its own, because the other parameters may differ in another version.
        if (request.Params is not { ValueKind: JsonValueKind.Object } parameters
            || !parameters.TryGetProperty("protocolVersion", out var version)
            || version.ValueKind != JsonValueKind.Number || !version.TryGetInt32(out var coreVersion))
        {
            throw new JsonException("protocolVersion must be a whole number.");
        }
        if (Handshake.Check(coreVersion) is { } mismatch)
        {
            Fail(request.Id, mismatch);
            return;
        }
        _initialized = true;
        Reply(request.Id, new InitializeResult
        {
            ProtocolVersion = ProtocolVersion.Current,
            WorkerVersion = Versions.Of(typeof(Server)),
            DotnetVersion = Environment.Version.ToString(),
            PicogkVersion = PicoGKPart.KernelVersion,
        });
    }

    private Task? StartBuild(Request request)
    {
        var parameters = Read<BuildParams>(request);
        return StartAside(request, "A build", "The build was cancelled.", "finish the build", "build again",
            (id, cancel) => Builder.Build(sandbox, screen, parameters, stage => Progress(id, stage), cancel));
    }

    /// <summary>Drawing takes a moment for a large part.</summary>
    private Task? StartRender(Request request)
    {
        var parameters = Read<RenderParams>(request);
        return StartAside(request, "A render", "Drawing the images was cancelled.", "draw the images", "try again",
            (_, cancel) => Task.FromResult(Renderer.Render(parameters, cancel)));
    }

    private Task? StartAnnotate(Request request)
    {
        var parameters = Read<AnnotateParams>(request);
        return StartAside(request, "An annotate", "Writing the voxels was cancelled.", "write the voxels", "try again",
            (_, cancel) => VoxelNotes.Write(sandbox, parameters, cancel));
    }

    private Task? StartPrintEstimate(Request request)
    {
        var parameters = Read<PrintEstimateParams>(request);
        return StartAside(request, "A print estimate", "The print estimate was cancelled.", "estimate the print", "try again",
            (_, cancel) => PrintMeasure.Estimate(sandbox, parameters, cancel));
    }

    private Task? StartCompareScan(Request request)
    {
        var parameters = Read<CompareScanParams>(request);
        return StartAside(request, "A scan comparison", "Comparing the scan was cancelled.", "compare the scan", "try again",
            (_, cancel) => ScanWork.Compare(sandbox, parameters, cancel));
    }

    /// <summary>Runs work that takes a while beside the read loop, so that it can be cancelled.</summary>
    private Task? StartAside<T>(Request request, string what, string cancelled, string goal, string next, Func<int, CancellationToken, Task<T>> work)
    {
        var source = new CancellationTokenSource();
        if (request.Id is not { } id || !_running.TryAdd(id, source))
        {
            Fail(request.Id, ErrorCodes.InvalidRequest, $"{what} needs an id that no other running request uses.");
            return null;
        }
        return Task.Run(async () =>
        {
            Action answer;
            try
            {
                var result = await work(id, source.Token);
                answer = () => Reply(id, result);
            }
            catch (OperationCanceledException)
            {
                answer = () => Fail(id, new BuildException(FailureKind.Cancelled, cancelled).ToError());
            }
            catch (BuildException error)
            {
                answer = () => Fail(id, error.ToError());
            }
            catch (Exception error)
            {
                Console.Error.WriteLine(error);
                answer = () => Fail(id, ErrorCodes.InternalError, $"Patina could not {goal}. {error.Message} Check that the output folder can be written to, then {next}.");
            }
            _running.TryRemove(id, out _); // Before answering, so the core can use the id again.
            answer();
        });
    }

    private void Cancel(CancelParams parameters)
    {
        if (_running.TryGetValue(parameters.RequestId, out var source))
            source.Cancel();
    }

    private void Progress(int id, Stage stage) => Write(new Request
    {
        Method = Methods.Progress,
        Params = JsonSerializer.SerializeToElement(new ProgressParams { RequestId = id, Stage = stage }, Wire.Options),
    });

    private void Reply<T>(int? id, T result) =>
        Write(new Response { Id = id, Result = JsonSerializer.SerializeToElement(result, Wire.Options) });

    private void Fail(int? id, int code, string message) => Fail(id, new RpcError { Code = code, Message = message });

    private void Fail(int? id, RpcError error) => Write(new Response { Id = id, Error = error });

    private void Write<T>(T message)
    {
        var line = JsonSerializer.Serialize(message, Wire.Options);
        lock (_writing)
        {
            output.WriteLine(line);
            output.Flush();
        }
    }
}
