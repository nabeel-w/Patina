namespace Patina.Worker;

/// <summary>
/// How much memory the files in a build's folder use. Many Linux systems keep temporary files in memory, and those don't
/// count as any program's own.
/// </summary>
internal sealed class FilesInMemory
{
    private readonly DriveInfo? _disk;
    private readonly long _before;

    public FilesInMemory(string folder)
    {
        var disk = new DriveInfo(folder);
        if (disk.DriveFormat is not ("tmpfs" or "ramfs"))
            return;
        _disk = disk;
        _before = disk.TotalFreeSpace;
    }

    /// <summary>
    /// In bytes. This is what the whole disk in memory has grown by, not a sum of the files, because a program can go on using
    /// one that it has deleted. So other programs that fill it at the same moment count too.
    /// </summary>
    public long Used() => _disk is null ? 0 : Math.Max(0, _before - _disk.TotalFreeSpace);
}
