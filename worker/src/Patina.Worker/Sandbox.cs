using Patina.Protocol;

namespace Patina.Worker;

/// <summary>Turns "start this program" into "start it where it can do no harm".</summary>
public interface ISandbox
{
    /// <summary>Throws if programs can't be protected on this computer. Called before a build does anything.</summary>
    void EnsureAvailable();

    /// <summary>What to start instead of the program. It may read the given paths and write only to the folder.</summary>
    (string Program, IReadOnlyList<string> Arguments) Wrap(
        string program, IReadOnlyList<string> arguments, IReadOnlyList<string> readable, string writable);
}

/// <summary>
/// Starts programs through patina-sandbox. There is deliberately no setting that turns this off: when the sandbox can't
/// be used, the build is refused.
/// </summary>
public sealed class Sandbox(string? launcher) : ISandbox
{
    /// <summary>patina-sandbox ends with this when it did not start the program.</summary>
    public const int Refused = 90;

    public void EnsureAvailable()
    {
        if (OperatingSystem.IsLinux())
            throw Unavailable("There is no sandbox for Linux yet. Follow https://github.com/nabeel-w/Patina/issues/61, or build on macOS.");
        if (!OperatingSystem.IsMacOS())
            throw Unavailable("There is no sandbox for Windows yet. Follow https://github.com/nabeel-w/Patina/issues/62, or build on macOS.");
        if (!File.Exists(launcher))
            throw Unavailable("The sandbox launcher is missing. Run \"bun run build\", or replace the Patina folder if you didn't build it yourself. Then try again.");
    }

    public (string Program, IReadOnlyList<string> Arguments) Wrap(
        string program, IReadOnlyList<string> arguments, IReadOnlyList<string> readable, string writable)
    {
        EnsureAvailable();
        return (launcher!, [.. readable.SelectMany(path => new[] { "--read", path }), "--write", writable, "--", program, .. arguments]);
    }

    internal static BuildException Unavailable(string reason) => new(FailureKind.SandboxUnavailable,
        $"Patina only runs models inside a sandbox, so nothing was run. {reason}");
}
