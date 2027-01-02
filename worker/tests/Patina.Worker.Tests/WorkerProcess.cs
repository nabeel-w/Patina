using System.Diagnostics;
using System.Text.Json;
using Patina.Protocol;

namespace Patina.Worker.Tests;

/// <summary>A real worker, spoken to the way the core does.</summary>
public sealed class WorkerProcess : IAsyncDisposable
{
    // Longer than the worker's own limit, so that the worker is the one to stop. Some tests send a limit that makes no sense.
    private TimeSpan Patience => TimeSpan.FromSeconds(Math.Clamp(Limits.TimeSeconds + 60, 120, 900));

    private readonly Process _process;
    private readonly string _folder = Directory.CreateTempSubdirectory("patina-test-").FullName;
    private int _lastId;

    private WorkerProcess(Process process)
    {
        _process = process;
        OutputFolder = Path.Combine(_folder, "version");
    }

    /// <summary>
    /// Sent with every build. It allows more time than Patina does, because CI's computers are slow and run other tests at the same time. A
    /// simulation that is late leaves out what is only for showing. A test about the time sets its own.
    /// </summary>
    public Limits Limits { get; set; } = new() { TimeSeconds = 600, MemoryMb = DefaultLimits.MemoryMb };

    /// <summary>Sent with every build, if set.</summary>
    public Requirements? Requirements { get; set; }

    /// <summary>Asks for each load's stress and movement in a file, as saving a version does.</summary>
    public bool KeepFields { get; set; }

    public bool AlwaysSimulate { get; set; }

    public double? LargestSimulationVoxelMm { get; set; }

    public string OutputFolder { get; set; }

    public int Id => _process.Id;

    /// <summary>Built by "bun run test" before these tests start.</summary>
    public static string Launcher { get; } = Path.Combine(Models.Repository, "sandbox/target/release", OperatingSystem.IsWindows() ? "patina-sandbox.exe" : "patina-sandbox");

    /// <summary>
    /// The real worker. Tests can ask for less protection: <paramref name="unscreened"/> keeps the sandbox, and
    /// <paramref name="unprotected"/> has neither.
    /// </summary>
    public static Task<WorkerProcess> Start(bool initialize = true, bool unscreened = false, bool unprotected = false) =>
        unprotected ? Start(initialize, "patina-unprotected-worker")
        : unscreened ? Start(initialize, "patina-unprotected-worker", Launcher)
        : Start(initialize, "patina-worker", "--sandbox", Launcher);

    public static async Task<WorkerProcess> Start(bool initialize, string name, params string[] arguments)
    {
        var file = Path.Combine(AppContext.BaseDirectory, OperatingSystem.IsWindows() ? $"{name}.exe" : name);
        var worker = new WorkerProcess(Process.Start(new ProcessStartInfo(file, arguments)
        {
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
        })!);
        Directory.CreateDirectory(worker.OutputFolder);
        if (initialize)
        {
            var response = await worker.Ask(
                Methods.Initialize, new InitializeParams { ProtocolVersion = ProtocolVersion.Current, ClientVersion = "test" });
            if (response.Error is not null)
                throw new InvalidOperationException(response.Error.Message);
        }
        return worker;
    }

    public async Task<int> Send(string method, object parameters)
    {
        var id = ++_lastId;
        await SendLine(JsonSerializer.Serialize(
            new Request { Id = id, Method = method, Params = JsonSerializer.SerializeToElement(parameters, Wire.Options) }, Wire.Options));
        return id;
    }

    public Task Cancel(int requestId) => SendLine(JsonSerializer.Serialize(
        new Request { Method = Methods.Cancel, Params = JsonSerializer.SerializeToElement(new CancelParams { RequestId = requestId }, Wire.Options) },
        Wire.Options));

    public async Task SendLine(string line)
    {
        await _process.StandardInput.WriteLineAsync(line);
        await _process.StandardInput.FlushAsync();
    }

    /// <summary>Reads until a response arrives, skipping progress messages.</summary>
    public async Task<Response> Receive()
    {
        while (await _process.StandardOutput.ReadLineAsync().WaitAsync(Patience) is { } line)
        {
            if (!JsonDocument.Parse(line).RootElement.TryGetProperty("method", out _))
                return JsonSerializer.Deserialize<Response>(line, Wire.Options)!;
        }
        throw new InvalidOperationException("The worker ended.");
    }

    /// <summary>Waits until a build reaches a stage.</summary>
    public async Task WaitFor(Stage stage)
    {
        while (await _process.StandardOutput.ReadLineAsync().WaitAsync(Patience) is { } line)
        {
            var request = JsonSerializer.Deserialize<Request>(line, Wire.Options)!;
            if (request.Params!.Value.Deserialize<ProgressParams>(Wire.Options)!.Stage == stage)
                return;
        }
        throw new InvalidOperationException("The worker ended.");
    }

    public async Task<Response> Ask(string method, object parameters)
    {
        await Send(method, parameters);
        return await Receive();
    }

    public BuildParams Request(string source, double voxelSizeMm = 0.5, params (string Name, double Value)[] parameters)
    {
        var path = Path.Combine(_folder, "Model.cs");
        File.WriteAllText(path, source);
        return new BuildParams
        {
            ModelPath = path,
            OutputFolder = OutputFolder,
            VoxelSizeMm = voxelSizeMm,
            Parameters = parameters.ToDictionary(it => it.Name, it => it.Value),
            Limits = Limits,
            Requirements = Requirements,
            KeepFields = KeepFields ? true : null,
            AlwaysSimulate = AlwaysSimulate ? true : null,
            LargestSimulationVoxelMm = LargestSimulationVoxelMm,
        };
    }

    public async Task<BuildResult> Build(string source, double voxelSizeMm = 0.5, params (string Name, double Value)[] parameters)
    {
        var response = await Ask(Methods.Build, Request(source, voxelSizeMm, parameters));
        if (response.Error is not null)
            throw new InvalidOperationException($"{response.Error.Message}\n{response.Error.Data}");
        return response.Result!.Value.Deserialize<BuildResult>(Wire.Options)!;
    }

    public async Task<RpcError> FailToBuild(string source, params (string Name, double Value)[] parameters)
    {
        var response = await Ask(Methods.Build, Request(source, 0.5, parameters));
        return response.Error ?? throw new InvalidOperationException("The build should have failed.");
    }

    /// <summary>Closes the worker's input, as the core does when it stops. Returns the exit code.</summary>
    public async Task<int> Close()
    {
        _process.StandardInput.Close();
        await _process.WaitForExitAsync().WaitAsync(Patience);
        return _process.ExitCode;
    }

    public async ValueTask DisposeAsync()
    {
        await Close();
        _process.Dispose();
        TemporaryFolder.Delete(_folder);
    }
}
