// The real worker without screening, and without a sandbox unless it is given a launcher. Tests need code that screening
// refuses, to show that the sandbox and the limits hold on their own. Running without a sandbox lets the tests run on Linux and Windows, which have none yet, and lets macOS
// tests prove that an attack works without the sandbox. It is a separate program so that the real one has no such option.
using Patina.Worker;

await Server.Serve(args is [var launcher] ? new Sandbox(launcher) : new NoSandbox(), screen: false);

internal sealed class NoSandbox : ISandbox
{
    public void EnsureAvailable()
    {
    }

    public (string Program, IReadOnlyList<string> Arguments) Wrap(
        string program, IReadOnlyList<string> arguments, IReadOnlyList<string> readable, string writable) => (program, arguments);
}
