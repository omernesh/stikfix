/**
 * The environment for powershell.exe. A program that was started from PowerShell 7 hands down that
 * version's module folders. Windows PowerShell then lacks commands such as Get-FileHash, and the
 * update in the tray menu stopped there. Without the variable it uses its own folders.
 */
export function powershellEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => name.toLowerCase() !== 'psmodulepath'));
}
