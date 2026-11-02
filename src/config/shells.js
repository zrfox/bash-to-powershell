// src/config/shells.js
export const SHELLS = [
  { id: 'bash',       label: 'Bash',         enabled: true },
  // PowerShell here means PowerShell 7: `&&` and `||` do not exist in the 5.1
  // that ships with Windows, which is why languages.json carries a minVersion
  // note on those two separators. A 'powershell-5.1' entry is the next shell.
  { id: 'powershell', label: 'PowerShell 7', enabled: true },
  { id: 'cmd',        label: 'CMD',          enabled: true },
];

export const ENABLED_SHELLS = SHELLS.filter(s => s.enabled);