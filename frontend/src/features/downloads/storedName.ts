// The folder name the database stores for a typed one. `database/fs/paths.py::safe_name` is the authority:
// change one, change the other. Null where it raises (no legal character left).
const ILLEGAL = /[<>:"/\\|?*]/
const RESERVED = /^(CON|PRN|AUX|NUL|(COM|LPT)[1-9¹²³])$/
const MAX_NAME_LENGTH = 80
// Python's `str.strip()` whitespace, which differs from `trim()` on U+0085 and U+FEFF.
const EDGE_SPACE = /^(?:[^\S\uFEFF]|\x85)+|(?:[^\S\uFEFF]|\x85)+$/g

export function storedName(name: string): string | null {
  const legal = [...name]
    .filter((c) => !ILLEGAL.test(c) && c >= ' ')
    .join('')
    .replace(EDGE_SPACE, '')
  const capped = [...defuseReserved(legal)].slice(0, MAX_NAME_LENGTH).join('')
  return defuseReserved(capped.replace(/[. ]+$/, '')) || null
}

// The spelling a typed name is sent in. One holding a path separator, or with no legal character, goes as
// typed (trimmed), so the server refuses it instead of it merging into another name.
export function sentName(typed: string): string {
  return (/[/\\]/.test(typed) ? null : storedName(typed)) ?? typed.trim()
}

// `_` after a reserved device base, before the first dot (`com1.txt` -> `com1_.txt`).
function defuseReserved(name: string): string {
  const [head] = name.split('.', 1)
  return RESERVED.test(head.replace(/ +$/, '').toUpperCase())
    ? `${head}_${name.slice(head.length)}`
    : name
}
