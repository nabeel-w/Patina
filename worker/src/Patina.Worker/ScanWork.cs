using System.Buffers.Binary;
using System.Numerics;
using Patina.Protocol;
using Patina.Scan;

namespace Patina.Worker;

/// <summary>Compares a scan with a part, in a second copy of the worker, because a scan is a file from outside (row 64 in docs/decisions.md).</summary>
internal static class ScanWork
{
    public const string Command = "compare-scan";

    /// <summary>The differences, beside the reply. Always this name, whatever the scan is called.</summary>
    private const string FieldFile = "scan.bin";

    private sealed record Job(string StlPath, string ScanPath);

    private sealed record Found(CompareScanResult Result);

    public static async Task<CompareScanResult> Compare(ISandbox sandbox, CompareScanParams request, CancellationToken cancel)
    {
        sandbox.EnsureAvailable();
        if (!File.Exists(request.StlPath))
            throw new BuildException(FailureKind.InvalidParameter, $"There is no part at {request.StlPath}. Build it first.");
        if (!File.Exists(request.ScanPath))
            throw new BuildException(FailureKind.InvalidParameter, $"There is no scan at {request.ScanPath}.");
        var target = Path.Combine(request.OutputFolder, FieldFile);
        return await SecondCopy.Run<Job, Found, CompareScanResult>(
            sandbox, Command, request.OutputFolder, new(request.StlPath, request.ScanPath), [request.StlPath, request.ScanPath], request.Limits,
            "Comparing the scan", "The scan couldn't be compared. Export it again as STL, with fewer triangles, and try again.",
            (found, folder) =>
            {
                File.Move(Path.Combine(folder, FieldFile), target, overwrite: true);
                return found.Result with { FieldPath = target };
            }, cancel);
    }

    /// <summary>What the second copy does.</summary>
    public static int Answer() => SecondCopy.Do<Job, Found>((job, folder) =>
    {
        var it = ScanComparison.Compare(ScanFile.Read(job.StlPath, "The part"), ScanFile.Read(job.ScanPath, "The scan"));
        File.WriteAllBytes(Path.Combine(folder, FieldFile), ToBytes(it.Field));
        return new(new CompareScanResult
        {
            ScanTriangles = it.ScanTriangles,
            Within = [.. Comparison.LimitsMm.Select((limit, i) => new ScanShare { LimitMm = limit, Share = it.Within[i] })],
            MeanMm = it.MeanMm,
            Covered = it.Covered,
            Outwards = [.. it.Outwards.Select(Place)],
            Inwards = [.. it.Inwards.Select(Place)],
            Doubts = it.Doubts,
            FieldPath = "",
            Triangles = it.Field.Length,
        });
    }, error => error is ScanException ? error.Message : null);

    private static ScanDifference Place(Difference it) =>
        new() { At = new Point { X = it.AtMm.X, Y = it.AtMm.Y, Z = it.AtMm.Z }, DifferenceMm = it.DifferenceMm };

    /// <summary>Laid out as a stress is, so that the window reads both in the same way.</summary>
    private static byte[] ToBytes(float[] field)
    {
        var bytes = new byte[field.Length * 5L];
        for (var i = 0; i < field.Length; i++)
        {
            BinaryPrimitives.WriteSingleLittleEndian(bytes.AsSpan(i * 4), field[i]);
            bytes[field.Length * 4L + i] = float.IsNaN(field[i]) ? (byte)1 : (byte)0;
        }
        return bytes;
    }
}
