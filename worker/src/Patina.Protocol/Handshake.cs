namespace Patina.Protocol;

public static class Handshake
{
    /// <summary>
    /// The error to send when the core uses another protocol version, or null when the versions match.
    /// Takes only the number, because the rest of the message may differ between versions.
    /// </summary>
    public static RpcError? Check(int coreVersion) =>
        coreVersion == ProtocolVersion.Current
            ? null
            : new RpcError
            {
                Code = ErrorCodes.Failed,
                Message =
                    $"The core uses protocol version {coreVersion} but the geometry worker uses version " +
                    $"{ProtocolVersion.Current}. Run \"bun run setup\" and \"bun run build\" so both come from the " +
                    "same version of Patina.",
                Data = new Failure { Kind = FailureKind.VersionMismatch },
            };
}
