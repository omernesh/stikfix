# Turns a folder into a cloud folder like OneDrive's, with all files only in the cloud and no
# program that can fetch them ("disconnect"), and back into a normal folder ("remove").
param([string] $Action, [string] $Folder)
$ErrorActionPreference = 'Stop'

Add-Type @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class CloudFolder {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Registration {
    public uint Size; public string Name; public string Version;
    public IntPtr RootIdentity; public uint RootIdentityLength;
    public IntPtr FileIdentity; public uint FileIdentityLength;
    public Guid Id;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct Policies {
    public uint Size; public ushort Hydration, HydrationModifier, Population, PopulationModifier;
    public uint InSync, HardLink, Management;
  }
  [DllImport("cldapi.dll", CharSet = CharSet.Unicode)]
  static extern int CfRegisterSyncRoot(string path, ref Registration registration, ref Policies policies, uint flags);
  [DllImport("cldapi.dll", CharSet = CharSet.Unicode)]
  static extern int CfUnregisterSyncRoot(string path);
  [DllImport("cldapi.dll")]
  static extern int CfConvertToPlaceholder(SafeFileHandle file, byte[] identity, uint length, uint flags, IntPtr usn, IntPtr overlapped);

  public static void Register(string path) {
    var registration = new Registration { Name = "stikfix test", Version = "1", Id = Guid.NewGuid() };
    registration.Size = (uint) Marshal.SizeOf(registration);
    var policies = new Policies { Hydration = 2, Population = 3 }; // full, always full
    policies.Size = (uint) Marshal.SizeOf(policies);
    Marshal.ThrowExceptionForHR(CfRegisterSyncRoot(path, ref registration, ref policies, 0));
  }
  public static void Unregister(string path) { Marshal.ThrowExceptionForHR(CfUnregisterSyncRoot(path)); }
  public static void Dehydrate(string path) {
    using (var file = new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
      Marshal.ThrowExceptionForHR(CfConvertToPlaceholder(file.SafeFileHandle, new byte[] { 1 }, 1, 3, IntPtr.Zero, IntPtr.Zero)); // in sync, dehydrate
  }
}
'@

if ($Action -eq 'disconnect') {
  [CloudFolder]::Register($Folder)
  Get-ChildItem $Folder -Recurse -File -Force | ForEach-Object { [CloudFolder]::Dehydrate($_.FullName) }
} else {
  [CloudFolder]::Unregister($Folder)
}
