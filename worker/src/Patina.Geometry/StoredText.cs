using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using PicoGK;

namespace Patina.Geometry;

/// <summary>
/// The text stored beside voxels. PicoGK's own way of reading it ends the process on Windows without a word, because its
/// buffer is one character too small (PicoGKRuntime #32), and there it also stores "✓" as "?". So this calls the same
/// native functions with a larger buffer and UTF-8. Names stay bytes, because a model can store some that aren't UTF-8.
/// </summary>
internal sealed partial class StoredText
{
    private const string Native = "picogk.26";

    private readonly FieldMetadata _metadata; // Belongs to the voxels, which dispose of it. Kept so that it isn't collected.
    private readonly nint _library;
    private readonly nint _table;

    public StoredText(Voxels voxels)
    {
        _metadata = voxels.oMetaData();
        _library = HandleOf(_metadata.lib);
        _table = HandleOf(_metadata);
    }

    /// <summary>Every name, each ending in a zero as the native functions want it.</summary>
    public IEnumerable<byte[]> Names()
    {
        for (var i = 0; i < Count(_library, _table); i++)
        {
            var name = new byte[NameLengthAt(_library, _table, i) + 2];
            if (GetNameAt(_library, _table, i, name, name.Length))
                yield return name[..^1];
        }
    }

    public static string Read(byte[] text) => Encoding.UTF8.GetString(text).TrimEnd('\0');

    public string? Get(string name)
    {
        var text = new byte[StringLengthAt(_library, _table, name) + 2];
        return GetStringAt(_library, _table, name, text, text.Length) ? Read(text) : null;
    }

    public void Set(string name, string text) => SetStringValue(_library, _table, name, text);

    public void Remove(byte[] name) => RemoveValue(_library, _table, name);

    // PicoGK keeps its handles to itself, each a struct around one number. Its version is fixed, and tests cover this.
    private static nint HandleOf(object owner)
    {
        const BindingFlags any = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;
        var handle = owner.GetType().GetField("hThis", any)!.GetValue(owner)!;
        return handle.GetType().GetFields(any).Single().GetValue(handle) switch
        {
            nint it => it,
            ulong it => (nint)it,
            long it => (nint)it,
            var other => throw new NotSupportedException($"PicoGK's handles are now of type {other?.GetType()}."),
        };
    }

    [LibraryImport(Native, EntryPoint = "Metadata_nCount")]
    private static partial int Count(nint library, nint table);

    [LibraryImport(Native, EntryPoint = "Metadata_nNameLengthAt")]
    private static partial int NameLengthAt(nint library, nint table, int index);

    [LibraryImport(Native, EntryPoint = "Metadata_bGetNameAt")]
    [return: MarshalAs(UnmanagedType.I1)]
    private static partial bool GetNameAt(nint library, nint table, int index, [Out] byte[] name, int size);

    [LibraryImport(Native, EntryPoint = "Metadata_nStringLengthAt", StringMarshalling = StringMarshalling.Utf8)]
    private static partial int StringLengthAt(nint library, nint table, string name);

    [LibraryImport(Native, EntryPoint = "Metadata_bGetStringAt", StringMarshalling = StringMarshalling.Utf8)]
    [return: MarshalAs(UnmanagedType.I1)]
    private static partial bool GetStringAt(nint library, nint table, string name, [Out] byte[] text, int size);

    [LibraryImport(Native, EntryPoint = "Metadata_SetStringValue", StringMarshalling = StringMarshalling.Utf8)]
    private static partial void SetStringValue(nint library, nint table, string name, string text);

    [LibraryImport(Native, EntryPoint = "MetaData_RemoveValue")]
    private static partial void RemoveValue(nint library, nint table, byte[] name);
}
