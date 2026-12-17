using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace CatCake
{
    public static class WindowsJob
    {
        private const uint Synchronize = 0x00100000;
        private const uint QueryLimitedInformation = 0x1000;
        private const uint KillOnJobClose = 0x2000;
        private const uint ExtendedStartupInfoPresent = 0x00080000;
        private const uint CreateNoWindow = 0x08000000;
        private const uint UseStandardHandles = 0x100;
        private const uint WaitTimeout = 258;
        private const int BasicAccountingInformation = 1;
        private const int ExtendedLimitInformation = 9;
        private static readonly IntPtr JobListAttribute = new IntPtr(0x0002000D);

        [StructLayout(LayoutKind.Sequential)]
        private struct BasicLimits
        {
            public long ProcessTimeLimit, JobTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass, SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct ExtendedLimits
        {
            public BasicLimits Basic;
            public ulong ReadOperations, WriteOperations, OtherOperations;
            public ulong ReadBytes, WriteBytes, OtherBytes;
            public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemory, PeakJobMemory;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct AccountingInformation
        {
            public long TotalUserTime, TotalKernelTime, PeriodUserTime, PeriodKernelTime;
            public uint PageFaultCount, TotalProcesses, ActiveProcesses, TerminatedProcesses;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct StartupInfo
        {
            public uint Size;
            public IntPtr Reserved, Desktop, Title;
            public uint PositionX, PositionY, SizeX, SizeY, CharactersX, CharactersY, FillAttribute, Flags;
            public ushort ShowWindow, ReservedByteCount;
            public IntPtr ReservedBytes, StandardInput, StandardOutput, StandardError;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct ExtendedStartupInfo
        {
            public StartupInfo Startup;
            public IntPtr AttributeList;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct ProcessInformation
        {
            public IntPtr Process, Thread;
            public uint ProcessId, ThreadId;
        }

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr OpenProcess(uint access, bool inheritHandle, int processId);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetProcessTimes(IntPtr process, out long creationTime, out long exitTime,
            out long kernelTime, out long userTime);
        [DllImport("kernel32.dll")]
        private static extern IntPtr GetCurrentProcess();
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern IntPtr CreateJobObject(IntPtr attributes, string name);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetInformationJobObject(IntPtr job, int informationClass, ref ExtendedLimits limits, uint length);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool QueryInformationJobObject(IntPtr job, int informationClass, out AccountingInformation information,
            uint length, IntPtr returnLength);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool TerminateJobObject(IntPtr job, uint exitCode);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool InitializeProcThreadAttributeList(IntPtr attributes, int count, uint flags, ref IntPtr size);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool UpdateProcThreadAttribute(IntPtr attributes, uint flags, IntPtr attribute, IntPtr value,
            IntPtr size, IntPtr oldValue, IntPtr oldSize);
        [DllImport("kernel32.dll")]
        private static extern void DeleteProcThreadAttributeList(IntPtr attributes);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr GetStdHandle(int standardHandle);
        [DllImport("kernel32.dll", EntryPoint = "GetStartupInfoW")]
        private static extern void GetStartupInfo(out StartupInfo startupInfo);
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern bool CreateProcess(string application, StringBuilder commandLine, IntPtr processAttributes,
            IntPtr threadAttributes, bool inheritHandles, uint flags, IntPtr environment, string workingDirectory,
            ref ExtendedStartupInfo startupInfo, out ProcessInformation process);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern uint WaitForMultipleObjects(uint count, IntPtr[] handles, bool waitAll, uint milliseconds);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);
        [DllImport("kernel32.dll")]
        private static extern bool CloseHandle(IntPtr handle);

        private static void Check(bool success, string operation)
        {
            if (!success)
            {
                int errorCode = Marshal.GetLastWin32Error();
                throw new Win32Exception(errorCode, operation + ": " + new Win32Exception(errorCode).Message);
            }
        }

        private static long GetCreationTime(IntPtr process)
        {
            long created, exited, kernelTime, userTime;
            Check(GetProcessTimes(process, out created, out exited, out kernelTime, out userTime), "Read process creation time");
            return created;
        }

        private static ProcessInformation LaunchInJob(IntPtr job, string commandLine)
        {
            IntPtr listSize = IntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref listSize);
            Check(listSize != IntPtr.Zero, "Size job attribute list");
            IntPtr attributes = Marshal.AllocHGlobal(listSize);
            IntPtr jobPointer = IntPtr.Zero;
            bool initialized = false;
            try
            {
                Check(InitializeProcThreadAttributeList(attributes, 1, 0, ref listSize), "Initialize job attribute list");
                initialized = true;
                jobPointer = Marshal.AllocHGlobal(IntPtr.Size);
                Marshal.WriteIntPtr(jobPointer, job);
                // Assign the job at process creation, so there is no untracked child even during a crash.
                Check(UpdateProcThreadAttribute(attributes, 0, JobListAttribute, jobPointer, new IntPtr(IntPtr.Size),
                    IntPtr.Zero, IntPtr.Zero), "Set child job");
                ExtendedStartupInfo startup = new ExtendedStartupInfo();
                startup.Startup.Size = (uint)Marshal.SizeOf(typeof(ExtendedStartupInfo));
                startup.Startup.Flags = UseStandardHandles;
                startup.Startup.StandardInput = GetStdHandle(-10);
                startup.Startup.StandardOutput = GetStdHandle(-11);
                startup.Startup.StandardError = GetStdHandle(-12);
                // libuv passes a child_process IPC pipe in the CRT descriptor table.
                // Preserve it across the supervisor without changing job ownership.
                if (Environment.GetEnvironmentVariable("NODE_CHANNEL_FD") == "3")
                {
                    StartupInfo supervisor;
                    GetStartupInfo(out supervisor);
                    startup.Startup.ReservedByteCount = supervisor.ReservedByteCount;
                    startup.Startup.ReservedBytes = supervisor.ReservedBytes;
                }
                startup.AttributeList = attributes;
                ProcessInformation child;
                Check(CreateProcess(null, new StringBuilder(commandLine), IntPtr.Zero, IntPtr.Zero, true,
                    ExtendedStartupInfoPresent | CreateNoWindow, IntPtr.Zero, null, ref startup, out child), "Launch child in job");
                return child;
            }
            finally
            {
                if (initialized) DeleteProcThreadAttributeList(attributes);
                Marshal.FreeHGlobal(jobPointer);
                Marshal.FreeHGlobal(attributes);
            }
        }

        private static void DrainJob(IntPtr job)
        {
            Check(TerminateJobObject(job, 1), "Terminate job");
            var timeout = Stopwatch.StartNew();
            while (true)
            {
                AccountingInformation information;
                Check(QueryInformationJobObject(job, BasicAccountingInformation, out information,
                    (uint)Marshal.SizeOf(typeof(AccountingInformation)), IntPtr.Zero), "Check for remaining job processes");
                if (information.ActiveProcesses == 0) return;
                if (timeout.ElapsedMilliseconds >= 10000) throw new TimeoutException("Managed job did not drain.");
                Thread.Sleep(20);
            }
        }

        public static int Run(int ownerProcessId, string commandLine)
        {
            IntPtr owner = OpenProcess(Synchronize | QueryLimitedInformation, false, ownerProcessId);
            Check(owner != IntPtr.Zero, "Open desktop process");
            IntPtr job = IntPtr.Zero;
            ProcessInformation child = new ProcessInformation();
            try
            {
                // Reject a PID reused after the desktop died; the opened handle then pins the owner identity.
                if (GetCreationTime(owner) > GetCreationTime(GetCurrentProcess()) || WaitForSingleObject(owner, 0) != WaitTimeout)
                    return 1;
                job = CreateJobObject(IntPtr.Zero, null);
                Check(job != IntPtr.Zero, "Create managed job");
                ExtendedLimits limits = new ExtendedLimits();
                limits.Basic.LimitFlags = KillOnJobClose;
                Check(SetInformationJobObject(job, ExtendedLimitInformation, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimits))),
                    "Enable kill-on-close");

                child = LaunchInJob(job, commandLine);
                uint result = WaitForMultipleObjects(2, new IntPtr[] { owner, child.Process }, false, uint.MaxValue);
                Check(result == 0 || result == 1, "Wait for desktop or managed child");
                uint childExitCode = 1;
                if (result == 1) Check(GetExitCodeProcess(child.Process, out childExitCode), "Read child exit code");
                DrainJob(job);
                return unchecked((int)childExitCode);
            }
            finally
            {
                if (job != IntPtr.Zero) CloseHandle(job);
                if (child.Thread != IntPtr.Zero) CloseHandle(child.Thread);
                if (child.Process != IntPtr.Zero) CloseHandle(child.Process);
                CloseHandle(owner);
            }
        }
    }
}
