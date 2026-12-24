import fs from 'node:fs';
import path from 'node:path';
import { statePath } from '@faststudy/runtime';
import { baseName } from './naming.js';

// The store sits beside the Moodle token in the state root, plaintext.
// No per-link scraping / no encryption.
const STORE_PATH = statePath('auth', 'zoom-passcodes.json');

// A missing or corrupt store is not an error — treat it as "nothing saved yet" so a
// first-ever lookup returns null rather than throwing.
function read() {
  try {
    const data = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
    return {
      courses: data?.courses && typeof data.courses === 'object' ? data.courses : {},
      lectures: data?.lectures && typeof data.lectures === 'object' ? data.lectures : {},
    };
  } catch {
    return { courses: {}, lectures: {} };
  }
}

/**
 * Resolve the passcode for a zoom share. A per-lecture (`course/name`) override wins over the
 * per-course default, the first of `names` that has one deciding; null when nothing is stored.
 * @param {string} course
 * @param {string[]} names
 * @returns {string|null}
 */
export function lookup(course, names) {
  const store = read();
  const overrides = names.map((name) => store.lectures[`${course}/${name}`]);
  return overrides.find((passcode) => passcode != null) ?? store.courses[course] ?? null;
}

/**
 * Persist a passcode. `scope:'course'` sets the per-course default (keyed by course);
 * `scope:'lecture'` sets a per-lecture override (keyed by `course/name`). Read-modify-write.
 * A course save also becomes `name`'s own override when one stored under it or its base would shadow it.
 * @param {{ course: string, name?: string, passcode: string, scope: 'course'|'lecture' }} args
 */
export function save({ course, name, passcode, scope }) {
  const store = read();
  const overridden = (lecture) => store.lectures[`${course}/${lecture}`] != null;
  if (scope === 'course') store.courses[course] = passcode;
  if (scope === 'lecture' || (name && (overridden(name) || overridden(baseName(name)))))
    store.lectures[`${course}/${name}`] = passcode;
  fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true });
  fs.writeFileSync(STORE_PATH, JSON.stringify(store));
}
