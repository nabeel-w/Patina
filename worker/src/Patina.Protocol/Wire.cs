using System.Text.Json;

namespace Patina.Protocol;

public static class Wire
{
    /// <summary>Use these for every message, so that a null where a value is required is an error.</summary>
    public static readonly JsonSerializerOptions Options = new() { RespectNullableAnnotations = true };
}
