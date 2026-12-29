// How the fake Gemini tells a summary request and which prompt it carried, apart from the server so the unit tests
// need no port.

// Recognised by the first line of the backend's own instructions file: a transcript's or a merge's, then materials alone.
export const summaryHeads = (instructionsDir, readFile) =>
  ['summarize', 'summarize_materials'].map((name) =>
    readFile(`${instructionsDir}/${name}.md`).split(/\r?\n/, 1)[0].trim(),
  );

/** The prompt of a summary request, its last text part, or null for any other call. */
export function summaryPrompt(parts, heads) {
  const text = parts.findLast((part) => typeof part.text === 'string')?.text;
  return heads.some((head) => head && text?.startsWith(head)) ? text : null;
}
