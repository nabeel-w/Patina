using System.Diagnostics;
using System.Globalization;
using System.Text;
using Patina.Solver;

namespace Patina.CrossCheck;

/// <summary>What CalculiX found at each node.</summary>
/// <param name="Inside">The average stress inside each tetrahedron, which is more exact than at its nodes.</param>
/// <param name="ReactionN">What the supports push back with. It has to balance the load.</param>
internal sealed record CalculiXAnswer(Vector3d[] MovedMm, double[] VonMisesMPa, double[][] Inside, Vector3d ReactionN, double Seconds);

/// <summary>Runs CalculiX (GPL-2.0), which is a separate program, on a mesh of tetrahedra.</summary>
internal static class CalculiX
{
    public static CalculiXAnswer Solve(string program, string folder, TetMesh mesh, ElasticMaterial material, List<int> held, SortedDictionary<int, Vector3d> forces, bool isLarge, bool keep)
    {
        var (input, before, status) = (Path.Combine(folder, "part.inp"), Path.Combine(folder, "before.inp"), Path.Combine(folder, "part.sta"));
        if (File.Exists(input))
            File.Move(input, before, overwrite: true);
        using (var file = new StreamWriter(input, false, new UTF8Encoding(false)))
        {
            file.WriteLine("*NODE, NSET=ALL");
            for (var i = 0; i < mesh.Nodes.Count; i++)
                file.WriteLine($"{i + 1},{Text(mesh.Nodes[i].X)},{Text(mesh.Nodes[i].Y)},{Text(mesh.Nodes[i].Z)}");
            file.WriteLine("*ELEMENT, TYPE=C3D10, ELSET=PART");
            for (var i = 0; i < mesh.Elements.Count; i++)
                file.WriteLine($"{i + 1},{string.Join(',', mesh.Elements[i].Select(it => it + 1))}");
            file.WriteLine("*NSET, NSET=HELD");
            foreach (var node in held)
                file.WriteLine($"{node + 1},");
            file.WriteLine($"*MATERIAL, NAME=IT\n*ELASTIC\n{Text(material.YoungsModulusMPa)},{Text(material.PoissonsRatio)}\n*SOLID SECTION, ELSET=PART, MATERIAL=IT");
            file.WriteLine($"*BOUNDARY\nHELD,1,3\n*STEP\n*STATIC, SOLVER={(isLarge ? "ITERATIVE CHOLESKY" : "PASTIX")}\n*CLOAD");
            foreach (var (node, force) in forces)
            {
                file.WriteLine($"{node + 1},1,{Text(force.X)}");
                file.WriteLine($"{node + 1},2,{Text(force.Y)}");
                file.WriteLine($"{node + 1},3,{Text(force.Z)}");
            }
            file.WriteLine("*NODE FILE\nU\n*EL FILE\nS\n*NODE PRINT, NSET=HELD, TOTALS=ONLY\nRF\n*EL PRINT, ELSET=PART\nS\n*END STEP");
        }

        var clock = Stopwatch.StartNew();
        // An earlier answer counts only for exactly the same input, and only if CalculiX got to the end.
        var isDone = keep && File.Exists(before) && File.ReadLines(before).SequenceEqual(File.ReadLines(input))
            && File.Exists(status) && File.ReadLines(status).Any(it => it.TrimStart().StartsWith('1'));
        File.Delete(before);
        if (!isDone)
            Programs.Run(program, ["part"], folder, ("OMP_NUM_THREADS", $"{Math.Max(1, Environment.ProcessorCount / 2)}"));
        var seconds = clock.Elapsed.TotalSeconds;

        var moved = Read(Path.Combine(folder, "part.frd"), "DISP", 3, mesh.Nodes.Count);
        var stress = Read(Path.Combine(folder, "part.frd"), "STRESS", 6, mesh.Nodes.Count);
        // The total has three numbers. After it, each tetrahedron has four lines: its number, the point and six stresses.
        var (total, inside) = (default(double[]), new double[mesh.Elements.Count][]);
        foreach (var line in File.ReadLines(Path.Combine(folder, "part.dat")))
        {
            var words = line.Split(' ', StringSplitOptions.RemoveEmptyEntries);
            if (words.Length is not (3 or 8) || !double.TryParse(words[0], CultureInfo.InvariantCulture, out _))
                continue;
            var numbers = Array.ConvertAll(words, it => double.Parse(it, CultureInfo.InvariantCulture));
            if (words.Length == 3)
                total = numbers;
            else
                for (var (i, sums) = (0, inside[(int)numbers[0] - 1] ??= new double[6]); i < 6; i++)
                    sums[i] += numbers[i + 2] / 4;
        }
        if (total is null || inside.Any(it => it is null))
            throw new InvalidDataException($"CalculiX gave no forces or no stresses. See {folder}.");
        return new(
            [.. moved.Select(it => new Vector3d(it[0], it[1], it[2]))],
            [.. stress.Select(it => new Stress(it[0], it[1], it[2], it[3], it[4], it[5]).VonMises)],
            inside, new(total[0], total[1], total[2]), seconds);
    }

    /// <summary>One block of the results file, which has numbers in columns of fixed width.</summary>
    private static double[][] Read(string path, string block, int values, int nodes)
    {
        var found = new double[nodes][];
        var isIn = false;
        foreach (var line in File.ReadLines(path))
        {
            if (line.StartsWith(" -4"))
                isIn = line[5..].StartsWith(block);
            else if (isIn && line.StartsWith(" -1"))
                found[int.Parse(line.AsSpan(3, 10), CultureInfo.InvariantCulture) - 1] =
                    [.. Enumerable.Range(0, values).Select(i => double.Parse(line.AsSpan(13 + (12 * i), 12), CultureInfo.InvariantCulture))];
            else if (isIn && line.StartsWith(" -3"))
                break;
        }
        return Array.TrueForAll(found, it => it is not null) ? found : throw new InvalidDataException($"CalculiX gave no {block} for some nodes. See {path}.");
    }

    // CalculiX reads at most 20 characters of a number.
    private static string Text(double value) => value.ToString("0.############E+0", CultureInfo.InvariantCulture);
}

internal static class Programs
{
    public static void Run(string program, string[] arguments, string folder, params (string Name, string Value)[] settings)
    {
        var start = new ProcessStartInfo(program, arguments) { WorkingDirectory = folder, RedirectStandardOutput = true, RedirectStandardError = true };
        foreach (var (name, value) in settings)
            start.Environment[name] = value;
        using var process = Process.Start(start)!;
        var errors = process.StandardError.ReadToEndAsync();
        var output = process.StandardOutput.ReadToEnd();
        process.WaitForExit();
        File.WriteAllText(Path.Combine(folder, Path.GetFileNameWithoutExtension(program) + ".log"), output + errors.Result);
        if (process.ExitCode != 0 || output.Contains("*ERROR"))
            throw new InvalidOperationException($"{program} failed. Its messages are in {folder}.\n{output[Math.Max(0, output.Length - 1000)..]}{errors.Result}");
    }
}
