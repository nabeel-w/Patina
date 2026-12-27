using System.Reflection;
using System.Text;

namespace Patina.ApiReference;

/// <summary>
/// Builds the ids that C# XML documentation uses for each member, such as "M:PicoGK.Voxels.BoolAdd(PicoGK.Voxels)",
/// so members found by reflection can be matched with PicoGK.xml.
/// </summary>
public static class DocumentationIds
{
    public static string For(Type type) => "T:" + TypeName(type);

    public static string For(MemberInfo member) => member switch
    {
        Type type => For(type),
        ConstructorInfo constructor => $"M:{TypeName(constructor.DeclaringType!)}.{(constructor.IsStatic ? "#cctor" : "#ctor")}{Parameters(constructor.GetParameters())}",
        MethodInfo method => MethodId(method),
        PropertyInfo property => $"P:{TypeName(property.DeclaringType!)}.{property.Name}{Parameters(property.GetIndexParameters())}",
        FieldInfo field => $"F:{TypeName(field.DeclaringType!)}.{field.Name}",
        EventInfo @event => $"E:{TypeName(@event.DeclaringType!)}.{@event.Name}",
        _ => throw new ArgumentException($"Unsupported member {member}."),
    };

    private static string MethodId(MethodInfo method)
    {
        var id = new StringBuilder($"M:{TypeName(method.DeclaringType!)}.{method.Name}");
        if (method.IsGenericMethodDefinition) id.Append("``").Append(method.GetGenericArguments().Length);
        id.Append(Parameters(method.GetParameters()));
        if (method.Name is "op_Implicit" or "op_Explicit") id.Append('~').Append(TypeName(method.ReturnType));
        return id.ToString();
    }

    private static string Parameters(ParameterInfo[] parameters) =>
        parameters.Length == 0 ? "" : "(" + string.Join(",", parameters.Select(p => TypeName(p.ParameterType))) + ")";

    private static string TypeName(Type type)
    {
        if (type.IsByRef) return TypeName(type.GetElementType()!) + "@";
        if (type.IsPointer) return TypeName(type.GetElementType()!) + "*";
        if (type.IsArray)
        {
            var rank = type.GetArrayRank();
            var dimensions = rank == 1 ? "[]" : "[" + string.Join(",", Enumerable.Repeat("0:", rank)) + "]";
            return TypeName(type.GetElementType()!) + dimensions;
        }
        if (type.IsGenericParameter)
        {
            return (type.DeclaringMethod is null ? "`" : "``") + type.GenericParameterPosition;
        }
        var name = type.IsNested ? TypeName(type.DeclaringType!) + "." + type.Name : (type.Namespace is null ? "" : type.Namespace + ".") + type.Name;
        if (type.IsGenericType && !type.IsGenericTypeDefinition)
        {
            var tick = name.LastIndexOf('`');
            if (tick >= 0) name = name[..tick];
            var arguments = type.GetGenericArguments();
            // Nested types inside generic types carry their parent's arguments too; only their own are written here.
            var own = type.IsNested && type.DeclaringType!.IsGenericType
                ? arguments.Skip(type.DeclaringType.GetGenericArguments().Length)
                : arguments;
            name += "{" + string.Join(",", own.Select(TypeName)) + "}";
        }
        return name;
    }
}
