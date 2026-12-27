namespace Patina.Runner;

/// <summary>What to build. The worker sends this as one line of JSON.</summary>
public sealed record Job(
    string AssemblyPath,
    string TypeName,
    string VdbPath,
    float VoxelSizeMm,
    IReadOnlyDictionary<string, double> Parameters);

public static class RunnerExitCodes
{
    /// <summary>The model threw an exception, which is described on standard error.</summary>
    public const int ModelError = 1;

    /// <summary>The runner was started incorrectly.</summary>
    public const int BadJob = 2;

    /// <summary>The worker went away, so nobody is waiting for the result.</summary>
    public const int Abandoned = 3;

    /// <summary>.NET's own memory reached the limit.</summary>
    public const int OutOfMemory = 4;
}
