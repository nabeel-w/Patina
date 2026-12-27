using System.Globalization;
using System.Reflection;
using System.Runtime.CompilerServices;

namespace Patina.ApiReference;

/// <summary>Writes members the way they would be declared in C#, so an agent can read the reference like code.</summary>
public static class Signatures
{
    private static readonly Dictionary<Type, string> Keywords = new()
    {
        [typeof(void)] = "void",
        [typeof(bool)] = "bool",
        [typeof(byte)] = "byte",
        [typeof(sbyte)] = "sbyte",
        [typeof(char)] = "char",
        [typeof(short)] = "short",
        [typeof(ushort)] = "ushort",
        [typeof(int)] = "int",
        [typeof(uint)] = "uint",
        [typeof(long)] = "long",
        [typeof(ulong)] = "ulong",
        [typeof(float)] = "float",
        [typeof(double)] = "double",
        [typeof(decimal)] = "decimal",
        [typeof(string)] = "string",
        [typeof(object)] = "object",
        [typeof(nint)] = "nint",
        [typeof(nuint)] = "nuint",
    };

    private static readonly Dictionary<string, string> Operators = new(StringComparer.Ordinal)
    {
        ["op_Addition"] = "+",
        ["op_Subtraction"] = "-",
        ["op_Multiply"] = "*",
        ["op_Division"] = "/",
        ["op_UnaryNegation"] = "-",
        ["op_BitwiseAnd"] = "&",
        ["op_BitwiseOr"] = "|",
        ["op_ExclusiveOr"] = "^",
        ["op_Modulus"] = "%",
        ["op_UnaryPlus"] = "+",
        ["op_LogicalNot"] = "!",
        ["op_Equality"] = "==",
        ["op_Inequality"] = "!=",
        ["op_LessThan"] = "<",
        ["op_GreaterThan"] = ">",
        ["op_LessThanOrEqual"] = "<=",
        ["op_GreaterThanOrEqual"] = ">=",
    };

    /// <summary>A type's name as written in code: keywords for built-in types, and Outer.Inner for nested types.</summary>
    public static string TypeName(Type type)
    {
        if (type.IsByRef) return TypeName(type.GetElementType()!);
        if (type.IsPointer) return TypeName(type.GetElementType()!) + "*";
        if (type.IsArray) return TypeName(type.GetElementType()!) + "[" + new string(',', type.GetArrayRank() - 1) + "]";
        if (Keywords.TryGetValue(type, out var keyword)) return keyword;
        if (Nullable.GetUnderlyingType(type) is { } underlying) return TypeName(underlying) + "?";
        if (type.IsGenericParameter) return type.Name;
        var name = type.Name;
        var tick = name.IndexOf('`', StringComparison.Ordinal);
        if (tick >= 0) name = name[..tick];
        if (type.IsNested && !type.IsGenericParameter) name = TypeName(type.DeclaringType!) + "." + name;
        if (type.IsGenericType)
        {
            var arguments = type.GetGenericArguments();
            var own = type.IsNested && type.DeclaringType!.IsGenericType
                ? arguments.Skip(type.DeclaringType.GetGenericArguments().Length).ToArray()
                : arguments;
            if (own.Length > 0) name += "<" + string.Join(", ", own.Select(TypeName)) + ">";
        }
        return name;
    }

    public static string Kind(Type type) =>
        type.IsEnum ? "enum"
        : type.IsInterface ? "interface"
        : type.IsValueType ? "struct"
        : typeof(Delegate).IsAssignableFrom(type) ? "delegate"
        : type.IsAbstract && type.IsSealed ? "static class"
        : type.IsAbstract ? "abstract class"
        : "class";

    public static string Kind(MemberInfo member) => member switch
    {
        ConstructorInfo => "constructor",
        MethodInfo method when method.Name.StartsWith("op_", StringComparison.Ordinal) => "operator",
        MethodInfo method when method.IsDefined(typeof(ExtensionAttribute)) => "extension method",
        MethodInfo => "method",
        PropertyInfo => "property",
        FieldInfo field when field.DeclaringType!.IsEnum => "enum value",
        FieldInfo field when field.IsLiteral => "constant",
        FieldInfo => "field",
        EventInfo => "event",
        _ => "member",
    };

    public static bool IsStatic(MemberInfo member) => member switch
    {
        MethodBase method => method.IsStatic,
        FieldInfo field => field.IsStatic,
        PropertyInfo property => (property.GetMethod ?? property.SetMethod)?.IsStatic ?? false,
        EventInfo @event => @event.AddMethod?.IsStatic ?? false,
        _ => false,
    };

    public static string Of(Type type)
    {
        var kind = Kind(type);
        if (kind == "delegate")
        {
            var invoke = type.GetMethod("Invoke")!;
            return $"public delegate {TypeName(invoke.ReturnType)} {TypeName(type)}({Parameters(invoke)})";
        }
        var bases = new List<string>();
        if (type.BaseType is { } baseType && baseType != typeof(object) && baseType != typeof(ValueType) && baseType != typeof(Enum))
        {
            bases.Add(TypeName(baseType));
        }
        bases.AddRange(type.GetInterfaces()
            .Where(i => i.IsPublic || i.IsNestedPublic)
            .Where(i => type.BaseType?.GetInterfaces().Contains(i) != true)
            .Select(TypeName)
            .Order(StringComparer.Ordinal));
        return $"public {kind} {TypeName(type)}" + (bases.Count > 0 ? " : " + string.Join(", ", bases) : "");
    }

    public static string Of(MemberInfo member) => member switch
    {
        ConstructorInfo constructor => $"{TypeName(constructor.DeclaringType!)}({Parameters(constructor)})",
        MethodInfo method => Method(method),
        PropertyInfo property => Property(property),
        FieldInfo field => Field(field),
        EventInfo @event => $"{(IsStatic(@event) ? "static " : "")}event {TypeName(@event.EventHandlerType!)} {@event.Name}",
        _ => member.Name,
    };

    private static string Method(MethodInfo method)
    {
        var modifiers = method.IsStatic ? "static " : "";
        var returns = TypeName(method.ReturnType);
        if (Operators.TryGetValue(method.Name, out var symbol)) return $"{modifiers}{returns} operator {symbol}({Parameters(method)})";
        if (method.Name is "op_Implicit" or "op_Explicit")
        {
            return $"{modifiers}{(method.Name == "op_Implicit" ? "implicit" : "explicit")} operator {returns}({Parameters(method)})";
        }
        var generic = method.IsGenericMethodDefinition ? "<" + string.Join(", ", method.GetGenericArguments().Select(TypeName)) + ">" : "";
        return $"{modifiers}{returns} {method.Name}{generic}({Parameters(method)})";
    }

    private static string Property(PropertyInfo property)
    {
        var accessors = new List<string>();
        if (property.GetMethod?.IsPublic == true) accessors.Add("get;");
        if (property.SetMethod?.IsPublic == true)
        {
            var initOnly = property.SetMethod.ReturnParameter.GetRequiredCustomModifiers().Any(m => m.FullName == "System.Runtime.CompilerServices.IsExternalInit");
            accessors.Add(initOnly ? "init;" : "set;");
        }
        var indexer = property.GetIndexParameters();
        var name = indexer.Length > 0 ? $"this[{string.Join(", ", indexer.Select(Parameter))}]" : property.Name;
        return $"{(IsStatic(property) ? "static " : "")}{TypeName(property.PropertyType)} {name} {{ {string.Join(" ", accessors)} }}";
    }

    private static string Field(FieldInfo field)
    {
        if (field.DeclaringType!.IsEnum)
        {
            return $"{field.Name} = {Convert.ToInt64(field.GetRawConstantValue(), CultureInfo.InvariantCulture)}";
        }
        if (field.IsLiteral) return $"const {TypeName(field.FieldType)} {field.Name} = {Literal(field.GetRawConstantValue())}";
        var modifiers = (field.IsStatic ? "static " : "") + (field.IsInitOnly ? "readonly " : "");
        return $"{modifiers}{TypeName(field.FieldType)} {field.Name}";
    }

    private static string Parameters(MethodBase method)
    {
        var parameters = method.GetParameters().Select(Parameter);
        var text = string.Join(", ", parameters);
        return method.IsDefined(typeof(ExtensionAttribute)) && text.Length > 0 ? "this " + text : text;
    }

    private static string Parameter(ParameterInfo parameter)
    {
        var prefix = "";
        if (parameter.ParameterType.IsByRef)
        {
            prefix = parameter.IsOut ? "out " : parameter.IsIn ? "in " : "ref ";
        }
        else if (parameter.IsDefined(typeof(ParamArrayAttribute)))
        {
            prefix = "params ";
        }
        var text = $"{prefix}{TypeName(parameter.ParameterType)} {parameter.Name}";
        if (parameter.HasDefaultValue) text += " = " + Literal(parameter.RawDefaultValue, parameter.ParameterType);
        return text;
    }

    private static string Literal(object? value, Type? type = null) => value switch
    {
        null => type is { IsValueType: true } && Nullable.GetUnderlyingType(type) is null ? "default" : "null",
        string text => "\"" + text.Replace("\\", "\\\\", StringComparison.Ordinal).Replace("\"", "\\\"", StringComparison.Ordinal) + "\"",
        bool flag => flag ? "true" : "false",
        float number when float.IsNaN(number) => "float.NaN",
        float number when float.IsPositiveInfinity(number) => "float.PositiveInfinity",
        float number when float.IsNegativeInfinity(number) => "float.NegativeInfinity",
        float number => number.ToString("R", CultureInfo.InvariantCulture) + "f",
        double number when double.IsNaN(number) => "double.NaN",
        double number when double.IsInfinity(number) => number > 0 ? "double.PositiveInfinity" : "double.NegativeInfinity",
        double number => number.ToString("R", CultureInfo.InvariantCulture),
        char character => $"'{character}'",
        _ when type is { IsEnum: true } => $"{TypeName(type)}.{Enum.GetName(type, value) ?? Convert.ToString(value, CultureInfo.InvariantCulture)}",
        IFormattable number => number.ToString(null, CultureInfo.InvariantCulture),
        _ => value.ToString() ?? "",
    };
}
