namespace Patina.Worker.Tests;

internal static class TemporaryFolder
{
    /// <summary>
    /// Deletes a test's folder. Windows refuses for a moment while a virus scanner reads new files, so this tries again for
    /// 5 seconds. A file that Patina itself left open still fails the test.
    /// </summary>
    public static void Delete(string folder)
    {
        for (var attempt = 1; ; attempt++)
        {
            try
            {
                Directory.Delete(folder, recursive: true);
                return;
            }
            catch (Exception error) when (attempt < 50 && error is (IOException or UnauthorizedAccessException) and not DirectoryNotFoundException)
            {
                Thread.Sleep(100);
            }
        }
    }
}
