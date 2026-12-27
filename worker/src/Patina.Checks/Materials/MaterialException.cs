namespace Patina.Checks.Materials;

/// <summary>A material file has a mistake. The message says where it is and how to fix it.</summary>
public sealed class MaterialException(string message, Exception? inner = null) : Exception(message, inner);
