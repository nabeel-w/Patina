using System.Runtime.CompilerServices;

namespace Patina.Worker.Tests;

internal static class Models
{
    public static string Repository { get; } = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(ThisFile())!, "../../.."));

    public static string Bracket { get; } = File.ReadAllText(Path.Combine(Repository, "examples/bracket/model/Bracket.cs"));

    /// <summary>A model whose Build method contains the given code. A plain 10 mm sphere is available as Sphere(lib).</summary>
    public static string WithBuild(string body) => $$"""
        [MaxSize(40, 40, 40)]
        public sealed class Test : IDesign
        {
            [Param("Radius", Unit = "mm", Min = 1, Max = 20)] public float Radius = 10f;

            public Voxels Build(Library lib)
            {
                {{body}}
            }

            private Voxels Sphere(Library lib) => Voxels.voxSphere(lib, Vector3.Zero, Radius);
        }
        """;

    private static string ThisFile([CallerFilePath] string path = "") => path;
}
