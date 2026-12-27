using System.Text;
using Patina.Geometry;
using Patina.Worker;

switch (args)
{
    case []:
        var utf8 = new UTF8Encoding(false);
        var input = new StreamReader(Console.OpenStandardInput(), utf8);
        var output = new StreamWriter(Console.OpenStandardOutput(), utf8) { NewLine = "\n" };
        // Standard output carries only messages. Anything else printed by accident goes to standard error.
        Console.SetOut(Console.Error);
        await new Server(input, output).Run();
        return 0;

    case [Measurement.Command]:
        return Measurement.Answer();

    case ["--version"]:
        Console.WriteLine($"patina-worker {Versions.Of(typeof(Server))} (.NET {Environment.Version}, PicoGK {PicoGKPart.KernelVersion})");
        return 0;

    default:
        Console.Error.WriteLine("Usage: patina-worker [--version]\n\nWith no arguments, it reads JSON-RPC messages from standard input.");
        return 2;
}
