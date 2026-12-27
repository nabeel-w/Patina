using Patina.Protocol;

namespace Patina.Worker;

/// <summary>A build failed for a reason the user should see. The message says what happened and what to do next.</summary>
public sealed class BuildException(FailureKind kind, string message) : Exception(message)
{
    public FailureKind Kind { get; } = kind;

    public IReadOnlyList<Diagnostic>? Diagnostics { get; init; }

    public string? Log { get; init; }

    public RpcError ToError() => new()
    {
        Code = ErrorCodes.Failed,
        Message = Message,
        Data = new Failure { Kind = Kind, Diagnostics = Diagnostics, Log = string.IsNullOrEmpty(Log) ? null : Log },
    };
}
