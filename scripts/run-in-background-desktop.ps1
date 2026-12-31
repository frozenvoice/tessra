<#
.SYNOPSIS
  명령을 화면에 보이지 않는 별도 Windows 데스크톱에서 실행한다.
.DESCRIPTION
  E2E가 띄우는 VS Code 창이 작업 중인 화면을 가리거나 키보드 포커스를 가져가지 않게 한다.
  자식 프로세스도 같은 데스크톱에서 열린다. 끝나면 데스크톱은 사라지고 명령의 종료 코드를 돌려준다.
  Ctrl+C로 멈추거나 이 스크립트가 종료되면 띄운 프로세스도 모두 끝난다.
.EXAMPLE
  pwsh -File scripts/run-in-background-desktop.ps1 "npm run test:e2e" tmp/e2e.log
#>
param(
  [Parameter(Mandatory)][string]$Command,
  [Parameter(Mandatory)][string]$LogFile
)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public sealed class BackgroundDesktop : IDisposable {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct StartupInfo {
    public int cb; public string reserved, desktop, title;
    public int x, y, width, height, columns, rows, fill, flags;
    public short show, reserved2; public IntPtr reserved3, input, output, error;
  }
  [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process, thread; public int processId, threadId; }
  // JOBOBJECT_EXTENDED_LIMIT_INFORMATION
  [StructLayout(LayoutKind.Sequential)]
  struct JobLimits {
    public long processTime, jobTime; public uint flags; public UIntPtr minWorkingSet, maxWorkingSet;
    public uint activeProcesses; public UIntPtr affinity; public uint priority, scheduling;
    public ulong readCount, writeCount, otherCount, readBytes, writeBytes, otherBytes;
    public UIntPtr processMemory, jobMemory, peakProcessMemory, peakJobMemory;
  }
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateDesktopW(string name, IntPtr device, IntPtr mode, int flags, uint access, IntPtr security);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateWindowStationW(string name, int flags, uint access, IntPtr security);
  [DllImport("user32.dll", SetLastError = true)] static extern bool SetProcessWindowStation(IntPtr station);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool GetUserObjectInformationW(IntPtr handle, int index, System.Text.StringBuilder value, int bytes, out int needed);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcessW(string app, System.Text.StringBuilder command, IntPtr processSecurity, IntPtr threadSecurity,
    bool inherit, uint flags, IntPtr environment, string directory, ref StartupInfo startup, out ProcessInfo process);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObjectW(IntPtr security, string name);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool SetInformationJobObject(IntPtr job, int kind, ref JobLimits limits, int bytes);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr process, out int code);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

  IntPtr desktop, job; ProcessInfo process;

  static string NameOf(IntPtr handle) {
    var name = new System.Text.StringBuilder(256); int needed; const int objectName = 2;
    if (!GetUserObjectInformationW(handle, objectName, name, name.Capacity * 2, out needed)) { throw new Win32Exception(); }
    return name.ToString();
  }

  public BackgroundDesktop(string command, string directory) {
    try { Start(command, directory); } catch { Dispose(); throw; }
  }

  void Start(string command, string directory) {
    string name = "tessra-e2e-" + System.Diagnostics.Process.GetCurrentProcess().Id;
    // 클립보드는 window station마다 따로 있다. 데스크톱만 나누면 테스트가 사용자의 클립보드를 덮어쓴다.
    // 이름을 직접 정하면 관리자 권한이 필요하므로 Windows가 붙인 이름을 읽어 쓴다.
    IntPtr station = CreateWindowStationW(null, 0, 0x10000000, IntPtr.Zero);
    if (station == IntPtr.Zero || !SetProcessWindowStation(station)) { throw new Win32Exception(); }
    desktop = CreateDesktopW(name, IntPtr.Zero, IntPtr.Zero, 0, 0x10000000, IntPtr.Zero);
    if (desktop == IntPtr.Zero) { throw new Win32Exception(); }
    // 창이 보이지 않아 사용자가 직접 닫을 수 없다. Job 핸들이 닫히면 Windows가 자식 프로세스까지 끝낸다.
    const uint killOnJobClose = 0x2000; const int extendedLimits = 9;
    job = CreateJobObjectW(IntPtr.Zero, null);
    var limits = new JobLimits { flags = killOnJobClose };
    if (job == IntPtr.Zero || !SetInformationJobObject(job, extendedLimits, ref limits, Marshal.SizeOf(limits))) { throw new Win32Exception(); }
    var startup = new StartupInfo { desktop = NameOf(station) + "\\" + name };
    startup.cb = Marshal.SizeOf(startup);
    const uint createNoWindow = 0x08000000, createSuspended = 0x4;
    if (!CreateProcessW(null, new System.Text.StringBuilder(command), IntPtr.Zero, IntPtr.Zero, false, createNoWindow | createSuspended,
      IntPtr.Zero, directory, ref startup, out process)) { throw new Win32Exception(); }
    if (!AssignProcessToJobObject(job, process.process)) {
      var error = new Win32Exception(); TerminateProcess(process.process, 1); throw error;
    }
    if (ResumeThread(process.thread) == 0xFFFFFFFF) { throw new Win32Exception(); }
  }

  public bool Wait(uint milliseconds) { return WaitForSingleObject(process.process, milliseconds) == 0; }
  public int ExitCode { get { int code; GetExitCodeProcess(process.process, out code); return code; } }

  public void Dispose() {
    if (job != IntPtr.Zero) { CloseHandle(job); job = IntPtr.Zero; }
    if (process.thread != IntPtr.Zero) { CloseHandle(process.thread); process.thread = IntPtr.Zero; }
    if (process.process != IntPtr.Zero) { CloseHandle(process.process); process.process = IntPtr.Zero; }
    if (desktop != IntPtr.Zero) { CloseDesktop(desktop); desktop = IntPtr.Zero; }
  }
}
'@
$log = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($LogFile)
New-Item -ItemType Directory -Force (Split-Path $log) | Out-Null
# 괄호가 없으면 "a && b"에서 b의 출력만 로그에 남는다.
$run = [BackgroundDesktop]::new("cmd.exe /d /s /c `"($Command) > `"$log`" 2>&1`"", (Get-Location).ProviderPath)
try {
  # 짧게 나눠 기다려야 PowerShell이 Ctrl+C를 처리한다.
  while (-not $run.Wait(200)) { }
  $code = $run.ExitCode
} finally { $run.Dispose() }
exit $code
