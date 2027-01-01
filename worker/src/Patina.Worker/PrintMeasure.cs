using System.Numerics;
using System.Text.Json;
using Patina.Checks;
using Patina.Checks.Materials;
using Patina.Geometry;
using Patina.Protocol;
using Patina.Runner;
using PrinterSpeed = Patina.Checks.PrinterSpeed;
using PrintPrices = Patina.Checks.PrintPrices;

namespace Patina.Worker;

/// <summary>
/// Measures what printing a saved part depends on, in a second, short-lived copy of the worker, and estimates its time and cost (row 63 in
/// docs/decisions.md). As in <see cref="Measurement"/>, the file comes from generated code, so it is never opened in the worker itself.
/// </summary>
internal static class PrintMeasure
{
    public const string Command = "measure-print";

    private const string ReplyFile = "reply.json";
    private const int MostCopies = 10_000;

    private sealed record Job(string VdbPath, string Folder, float VoxelSizeMm, Point Up, double OverhangDegrees, double StripMm, double BridgeMm);

    private sealed record Reply(double VolumeMm3, double HeightMm, double SupportMm3, double SupportAreaMm2, int Places, string? Error = null);

    public static async Task<PrintEstimateResult> Estimate(ISandbox sandbox, PrintEstimateParams request, CancellationToken cancel)
    {
        sandbox.EnsureAvailable();
        if (!File.Exists(request.VdbPath))
            throw Wrong($"There is no voxel file at {request.VdbPath}. Build the part again.");
        // Checked before anything is measured, which can take a while.
        var up = request.BuildDirection ?? new Point { X = 0, Y = 0, Z = 1 };
        var length = new Vector3((float)up.X, (float)up.Y, (float)up.Z).Length();
        if (!float.IsFinite(length) || length == 0)
            throw Wrong("The build direction points nowhere. Write it as three numbers, such as [0, 0, 1].");
        if (!(request.OverhangDegrees is > 0 and <= 90) || !(request.StripMm is >= 0 and < 1e6) || !(request.BridgeMm is >= 0 and < 1e6))
            throw Wrong("The limits for overhangs can't be used. The angle must be over 0° and at most 90°, and the widths 0 mm or more.");
        if (request.Copies is < 1 or > MostCopies)
            throw Wrong($"There can be 1 to {MostCopies:N0} copies.");
        if (request.SupportDensity is not null and not (>= 0 and <= 1))
            throw Wrong("How dense the supports are must be from 0 to 1.");

        var measured = await Measure(sandbox, request, up, cancel);
        var density = request.Material is { } id ? MaterialList.Starter.Find(id)?.DensityKgPerMm3 : null;
        // Without any supports, how dense they are makes no difference.
        var supportMm3 = measured.SupportMm3 == 0 ? 0 : measured.SupportMm3 * request.SupportDensity;
        var melted = (measured.VolumeMm3 + supportMm3) * request.Copies * density;
        try
        {
            var time = request.Speed is { } speed && supportMm3 is { } solid
                ? PrintEstimate.Time(
                    new PrintJob(measured.VolumeMm3, solid, measured.HeightMm, request.Copies),
                    new PrinterSpeed(speed.LayerMm, speed.SecondsPerLayer, speed.ScanRateMm3PerS, speed.FixedSeconds))
                : null;
            var cost = time is not null && melted is { } kg && request.Prices is { } prices
                ? PrintEstimate.Cost(time.Total, kg, new PrintPrices(prices.PerHour, prices.PowderPerKg, prices.PowderLost, prices.Fixed))
                : null;
            return new PrintEstimateResult
            {
                VolumeMm3 = measured.VolumeMm3,
                HeightMm = measured.HeightMm,
                Supports = new() { VolumeMm3 = measured.SupportMm3, AreaMm2 = measured.SupportAreaMm2, Places = measured.Places },
                DensityKgPerMm3 = density,
                Time = time is null ? null : new()
                {
                    Layers = time.Layers,
                    FixedSeconds = time.Fixed,
                    BetweenLayersSeconds = time.BetweenLayers,
                    PartsSeconds = time.Parts,
                    SupportsSeconds = time.Supports,
                    TotalSeconds = time.Total,
                },
                MeltedKg = melted,
                Cost = cost is null ? null : new() { Machine = cost.Machine, Powder = cost.Powder, Fixed = cost.Fixed, Total = cost.Total },
            };
        }
        catch (ArgumentOutOfRangeException error)
        {
            throw Wrong($"{error.Message.Split(" (Parameter")[0]} Correct it and try again.");
        }
    }

    private static BuildException Wrong(string message) => new(FailureKind.InvalidParameter, message);

    private static async Task<Reply> Measure(ISandbox sandbox, PrintEstimateParams request, Point up, CancellationToken cancel)
    {
        var temporary = Directory.CreateDirectory(Path.Combine(request.OutputFolder, $".print-{Guid.NewGuid():N}")).FullName;
        try
        {
            var job = JsonSerializer.Serialize(
                new Job(request.VdbPath, temporary, (float)request.VoxelSizeMm, up, request.OverhangDegrees, request.StripMm, request.BridgeMm), Wire.Options);
            var result = await Builder.Within(request.Limits, "Measuring the part",
                deadline => new ChildProcess(sandbox, request.Limits.MemoryMb).Run("patina-worker", [Command], job, temporary, [request.VdbPath], deadline), cancel);
            if (result.OutOfMemory || result.ExitCode == RunnerExitCodes.OutOfMemory)
                throw new BuildException(FailureKind.OutOfMemory, $"Measuring the part needed more than {request.Limits.MemoryMb} MB of memory. Raise the project's memory limit and try again.");
            var replyPath = Path.Combine(temporary, ReplyFile);
            if (result.ExitCode != 0 || !File.Exists(replyPath)
                || JsonSerializer.Deserialize<Reply>(await File.ReadAllTextAsync(replyPath, cancel), Wire.Options) is not { } reply)
            {
                throw new BuildException(FailureKind.InvalidOutput, "The saved voxels can't be read. Run \"patina rebuild\" for this version, then try again.")
                { Log = result.Errors };
            }
            return reply.Error is null ? reply : throw new BuildException(FailureKind.InvalidOutput, reply.Error);
        }
        finally
        {
            Builder.Delete(temporary);
        }
    }

    /// <summary>What the second copy does.</summary>
    public static int Answer()
    {
        StartMarker.Print();
        if (JsonSerializer.Deserialize<Job>(Console.In.ReadLine() ?? "null", Wire.Options) is not { } job)
            return RunnerExitCodes.BadJob;
        Reply reply;
        try
        {
            using var part = PicoGKPart.Open(job.VdbPath, job.VoxelSizeMm);
            var up = new Vector3((float)job.Up.X, (float)job.Up.Y, (float)job.Up.Z);
            var space = part.FindSupportSpace(job.OverhangDegrees, up, job.StripMm, job.BridgeMm);
            reply = new Reply(part.Measure().VolumeMm3, part.HeightAlong(up), space.VolumeMm3, space.AreaMm2, space.Places);
        }
        catch (PartException error)
        {
            reply = new Reply(0, 0, 0, 0, 0, error.Message);
        }
        catch (Exception error) when (Measurement.IsOutOfMemory(error))
        {
            return RunnerExitCodes.OutOfMemory;
        }
        File.WriteAllText(Path.Combine(job.Folder, ReplyFile), JsonSerializer.Serialize(reply, Wire.Options));
        return 0;
    }
}
