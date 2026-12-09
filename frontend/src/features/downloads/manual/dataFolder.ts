// Whether `path` is the data folder or lies inside it. A Windows path (drive letter or UNC) compares
// case-insensitively and across both separators; a POSIX path stays case-sensitive. Trailing
// separators don't matter, and a sibling that merely shares the prefix (`D:\Data2`) is not inside.
export function isInsideDataRoot(path: string, root: string | null | undefined): boolean {
  if (!path || !root) return false
  const windows = /^[a-zA-Z]:[\\/]|^\\\\/.test(root) || /^[a-zA-Z]:[\\/]|^\\\\/.test(path)
  const norm = (p: string) => {
    const s = windows ? p.replace(/\\/g, '/').toLowerCase() : p
    return s.replace(/\/+$/, '')
  }
  const base = norm(root)
  if (!base) return false
  const full = norm(path)
  return full === base || full.startsWith(`${base}/`)
}
