using System.Reflection;

namespace Patina.Geometry;

public static class Versions
{
    // Drops the commit hash that follows "+".
    public static string Of(Type type) =>
        type.Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()!.InformationalVersion.Split('+')[0];
}
