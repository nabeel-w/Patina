// The real worker without a sandbox. It lets the tests run on Linux and Windows, which have none yet, and lets macOS
// tests prove that an attack works without the sandbox. It is a separate program so that the real one has no such option.
using Patina.Worker;

await Server.Serve(new NoSandbox());

internal sealed class NoSandbox : ISandbox
{
    public void EnsureAvailable()
    {
    }

    public (string Program, IReadOnlyList<string> Arguments) Wrap(
        string program, IReadOnlyList<string> arguments, IReadOnlyList<string> readable, string writable) => (program, arguments);
}
