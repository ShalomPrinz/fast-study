/**
 * Append a dotted part suffix to a base name, for a single source that yields two
 * recordings (a zoom share holding a before/after-break pair). A dotted name is a legal
 * lecture folder (only exactly '.'/'..' is rejected).
 *   splitName('Lecture 8', 1) -> 'Lecture 8.1'
 *   splitName('Lecture 8', 2) -> 'Lecture 8.2'
 * @param {string} baseName
 * @param {number} part
 * @returns {string}
 */
export function splitName(baseName, part) {
  return `${baseName}.${part}`;
}

/**
 * Invert splitName: '<base>.1'/'<base>.2' -> base; any other name is its own base.
 * @param {string} name
 * @returns {string}
 */
export function baseName(name) {
  const m = /^(.*)\.[12]$/.exec(name);
  return m ? m[1] : name;
}
