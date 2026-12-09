import { readFileSync } from 'node:fs';

/** Extension (no dot, lowercase) → mime, from the one materials.json every service shares. */
export const MATERIAL_MIME = Object.freeze(
  JSON.parse(readFileSync(new URL('./materials.json', import.meta.url), 'utf8')),
);

/** The supported extensions, no dot, in file order. */
export const MATERIAL_EXTS = Object.freeze(Object.keys(MATERIAL_MIME));

/** The same map keyed by `.ext`, the shape `path.extname()` yields. */
export const MATERIAL_MIME_DOTTED = Object.freeze(
  Object.fromEntries(Object.entries(MATERIAL_MIME).map(([ext, mime]) => [`.${ext}`, mime])),
);
