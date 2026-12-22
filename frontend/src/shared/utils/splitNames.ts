// The database's folder-name budget (`database/fs/paths.py`), which the downloader server fits a split into.
const MAX_NAME_LENGTH = 80

// The two lecture names a zoom share recorded in two parts lands under; a long base is shortened so the
// part number fits, as `downloader/server/src/validate.js::storedTargetName` does.
export function splitNames(name: string): [string, string] {
  const base = [...name].slice(0, MAX_NAME_LENGTH - 2).join('')
  return [`${base}.1`, `${base}.2`]
}
