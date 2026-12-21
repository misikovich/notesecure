/* NoteClean portable launcher (fast start).
 *
 * The stock electron-builder portable target re-extracts the whole app into
 * %TEMP% on EVERY launch (5-10 s each start). This launcher is a small .NET
 * stub with the app archive appended to the exe:
 *   [stub.exe][payload.zip][uint64 offset][uint64 size]
 * On first launch (or after an update, cache dir is build-specific) it extracts
 * the archive once into %LOCALAPPDATA%\NoteClean\portable\<BuildId>; later
 * launches just start NoteClean.exe from that cache. PORTABLE_EXECUTABLE_DIR
 * still points at the folder with the portable exe, so user data stays
 * portable (next to the exe, in data/).
 *
 * Build (see dist.js): placeholder __BUILD_ID__ is replaced with the payload
 * hash; compile with the .NET Framework csc.exe (/target:winexe), append the
 * zip payload and the 16-byte trailer.
 */
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

namespace NoteCleanPortable
{
    internal static class Launcher
    {
        private const string BuildId = "__BUILD_ID__";
        private const string PayloadSha256 = "__PAYLOAD_SHA256__";
        private const string AppExe = "NoteClean.exe";

        private static int Main(string[] args)
        {
            try
            {
                string exePath = Assembly.GetExecutingAssembly().Location;
                string exeDir = Path.GetDirectoryName(exePath);
                string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                string cacheRoot = Path.Combine(Path.Combine(local, "NoteClean"), "portable");
                string cacheDir = Path.Combine(cacheRoot, BuildId);
                string appExe = Path.Combine(cacheDir, AppExe);

                if (!File.Exists(appExe))
                {
                    EnsureExtracted(exePath, cacheRoot, cacheDir);
                }

                Environment.SetEnvironmentVariable("PORTABLE_EXECUTABLE_DIR", exeDir);
                Environment.SetEnvironmentVariable("PORTABLE_EXECUTABLE_FILE", exePath);
                Environment.SetEnvironmentVariable("PORTABLE_EXECUTABLE_APP_FILENAME", AppExe);

                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = appExe;
                psi.Arguments = JoinArgs(args);
                psi.WorkingDirectory = cacheDir;
                psi.UseShellExecute = false;

                Process p = Process.Start(psi);
                if (p == null) return 1;
                p.WaitForExit();
                return p.ExitCode;
            }
            catch (Exception e)
            {
                try { Console.Error.WriteLine("NoteClean portable launcher: " + e.Message); } catch { }
                return 1;
            }
        }

        private static void EnsureExtracted(string exePath, string cacheRoot, string cacheDir)
        {
            Directory.CreateDirectory(cacheRoot);
            bool created = false;
            using (Mutex mutex = new Mutex(false, "Local\\NoteCleanPortable_" + BuildId))
            {
                try
                {
                    try { mutex.WaitOne(); }
                    catch (AbandonedMutexException) { /* previous crash - lock is ours */ }
                    created = true;

                    string appExe = Path.Combine(cacheDir, AppExe);
                    if (File.Exists(appExe)) return;

                    string tmpDir = cacheDir + ".tmp-" + Process.GetCurrentProcess().Id;
                    if (Directory.Exists(tmpDir)) Directory.Delete(tmpDir, true);
                    Directory.CreateDirectory(tmpDir);

                    try
                    {
                        ExtractPayload(exePath, tmpDir);
                        if (Directory.Exists(cacheDir))
                        {
                            try { Directory.Delete(cacheDir, true); } catch { }
                        }
                        try
                        {
                            Directory.Move(tmpDir, cacheDir);
                        }
                        catch
                        {
                            if (!File.Exists(appExe)) throw;
                            try { Directory.Delete(tmpDir, true); } catch { }
                        }
                    }
                    catch
                    {
                        try { if (Directory.Exists(tmpDir)) Directory.Delete(tmpDir, true); } catch { }
                        throw;
                    }
                }
                finally
                {
                    if (created)
                    {
                        try { mutex.ReleaseMutex(); } catch { }
                    }
                }
            }
        }

        private static void ExtractPayload(string exePath, string destDir)
        {
            using (FileStream fs = new FileStream(exePath, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                if (fs.Length < 16) throw new InvalidDataException("portable payload is missing");
                fs.Seek(-16, SeekOrigin.End);
                byte[] tr = new byte[16];
                ReadExact(fs, tr, 16);
                long offset = BitConverter.ToInt64(tr, 0);
                long size = BitConverter.ToInt64(tr, 8);
                if (offset < 0 || size <= 0 || offset + size + 16 > fs.Length)
                    throw new InvalidDataException("portable payload is corrupt");
                /* целостность: SHA-256 payload сверяется с зашитым в stub
                 * значением ДО распаковки (подмена архива → отказ запуска) */
                string actualSha = Sha256Range(fs, offset, size);
                if (!string.Equals(actualSha, PayloadSha256, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("portable payload checksum mismatch");
                fs.Seek(offset, SeekOrigin.Begin);
                using (SliceStream slice = new SliceStream(fs, size))
                using (ZipArchive zip = new ZipArchive(slice, ZipArchiveMode.Read, true))
                {
                    zip.ExtractToDirectory(destDir);
                }
            }
        }

        private static string Sha256Range(FileStream fs, long offset, long size)
        {
            fs.Seek(offset, SeekOrigin.Begin);
            using (SHA256 sha = SHA256.Create())
            {
                byte[] buf = new byte[1024 * 1024];
                long left = size;
                while (left > 0)
                {
                    int want = (int)Math.Min((long)buf.Length, left);
                    int n = fs.Read(buf, 0, want);
                    if (n <= 0) throw new EndOfStreamException();
                    sha.TransformBlock(buf, 0, n, null, 0);
                    left -= n;
                }
                sha.TransformFinalBlock(new byte[0], 0, 0);
                return BitConverter.ToString(sha.Hash).Replace("-", "").ToLowerInvariant();
            }
        }

        private static void ReadExact(Stream s, byte[] buf, int count)
        {
            int got = 0;
            while (got < count)
            {
                int n = s.Read(buf, got, count - got);
                if (n <= 0) throw new EndOfStreamException();
                got += n;
            }
        }

        private static string JoinArgs(string[] args)
        {
            if (args == null || args.Length == 0) return "";
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < args.Length; i++)
            {
                if (i > 0) sb.Append(' ');
                sb.Append(QuoteArg(args[i] == null ? "" : args[i]));
            }
            return sb.ToString();
        }

        private static string QuoteArg(string a)
        {
            if (a.Length == 0) return "\"\"";
            bool need = false;
            foreach (char c in a)
            {
                if (c == ' ' || c == '\t' || c == '"') { need = true; break; }
            }
            if (!need) return a;
            StringBuilder sb = new StringBuilder();
            sb.Append('"');
            int bs = 0;
            foreach (char c in a)
            {
                if (c == '\\') { bs++; }
                else if (c == '"')
                {
                    sb.Append('\\', bs * 2 + 1);
                    sb.Append('"');
                    bs = 0;
                }
                else
                {
                    if (bs > 0) { sb.Append('\\', bs); bs = 0; }
                    sb.Append(c);
                }
            }
            if (bs > 0) sb.Append('\\', bs * 2);
            sb.Append('"');
            return sb.ToString();
        }
    }

    /* Read-only seekable window [0, length) over a FileStream positioned at
     * the start of the payload. ZipArchive needs a stream whose origin is the
     * zip start; the archive is appended after the PE stub. */
    internal sealed class SliceStream : Stream
    {
        private readonly Stream inner;
        private readonly long start;
        private readonly long length;
        private long pos;

        public SliceStream(Stream inner, long length)
        {
            this.inner = inner;
            this.start = inner.Position;
            this.length = length;
            this.pos = 0;
        }

        public override bool CanRead { get { return true; } }
        public override bool CanSeek { get { return true; } }
        public override bool CanWrite { get { return false; } }
        public override long Length { get { return length; } }
        public override long Position
        {
            get { return pos; }
            set
            {
                if (value < 0) throw new IOException("negative position");
                pos = value;
            }
        }

        public override int Read(byte[] buffer, int offset, int count)
        {
            if (pos >= length || count <= 0) return 0;
            long left = length - pos;
            if (count > left) count = (int)left;
            inner.Position = start + pos;
            int n = inner.Read(buffer, offset, count);
            if (n > 0) pos += n;
            return n;
        }

        public override long Seek(long offset, SeekOrigin origin)
        {
            long np;
            if (origin == SeekOrigin.Begin) np = offset;
            else if (origin == SeekOrigin.Current) np = pos + offset;
            else if (origin == SeekOrigin.End) np = length + offset;
            else throw new ArgumentException("origin");
            if (np < 0) throw new IOException("negative seek");
            pos = np;
            return pos;
        }

        public override void Flush() { }
        public override void SetLength(long value) { throw new NotSupportedException(); }
        public override void Write(byte[] buffer, int offset, int count) { throw new NotSupportedException(); }
    }
}
