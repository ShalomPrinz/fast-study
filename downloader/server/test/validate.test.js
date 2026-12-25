// `storedName` canonicalizes through a port of `database/fs/paths.py::safe_name`; these cases
// mirror `database/tests/test_paths.py` so a drift between the two shows up here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { storedName, storedTargetName } from '../src/validate.js';

test('drops windows-illegal characters', () => {
  assert.equal(storedName('שיעור 3: מבוא <א>'), 'שיעור 3 מבוא א');
});

test('strips trailing dots and spaces', () => {
  assert.equal(storedName('Intro. . '), 'Intro');
});

test('suffixes reserved device names, with an extension too', () => {
  assert.equal(storedName('CON'), 'CON_');
  assert.equal(storedName('com1.txt'), 'com1_.txt');
  assert.equal(storedName('con .x'), 'con _.x');
});

test('truncates to the max path budget', () => {
  assert.equal(storedName('א'.repeat(200)).length, 80);
});

test('is idempotent', () => {
  for (const name of ['שיעור 3: מבוא', 'CON', 'Intro. ', 'א'.repeat(200), 'Lecture 8.1']) {
    assert.equal(storedName(storedName(name)), storedName(name));
  }
});

test('a reserved name at the cap stays within it and is a fixed point', () => {
  for (const name of [
    `nul.${'x'.repeat(76)}`,
    'nul.',
    'com1.txt',
    'CON ',
    `aux${'.'.repeat(90)}`,
    `con${' '.repeat(77)}.x`,
    `con${' '.repeat(90)}.x`,
  ]) {
    const once = storedName(name);
    assert.ok([...once].length <= 80);
    assert.equal(storedName(once), once);
  }
});

test('a zoom split of a reserved name keeps its two parts apart', () => {
  assert.deepEqual(['CON.1', 'CON.2'].map(storedTargetName), ['CON_.1', 'CON_.2']);
  const long = `nul.${'x'.repeat(74)}`; // fits with its part, not with the `_` too
  assert.deepEqual(
    ['.1', '.2'].map((part) => storedTargetName(long + part)),
    ['.1', '.2'].map((part) => `nul_.${'x'.repeat(73)}${part}`),
  );
});

// Where the Python raises: the routes turn the null into a 400.
test('answers null for a name with nothing legal left', () => {
  assert.equal(storedName(' ?? '), null);
});

// The segment check must run BEFORE canonicalizing, which strips '/' as an illegal character —
// otherwise 'a/b' would quietly become 'ab' instead of being rejected.
test('answers null for anything that is not one path segment', () => {
  for (const name of ['a/b', 'a\\b', '..', '.', '', undefined, 42]) {
    assert.equal(storedName(name), null);
  }
});

test('a zoom split of a long name keeps its two parts apart', () => {
  const base = 'א'.repeat(80);
  const [one, two] = ['.1', '.2'].map((part) => storedTargetName(base + part));
  assert.equal(one, `${'א'.repeat(78)}.1`);
  assert.equal(two, `${'א'.repeat(78)}.2`);
  assert.equal(storedName(one), one); // what the database will store
  const dotted = `${'א'.repeat(77)}.1`; // a base with a part number of its own, still cut
  assert.equal(storedTargetName(`${dotted}.1`), `${'א'.repeat(77)}..1`);
});

test('a split whose cut base is a device name keeps its two parts apart', () => {
  for (const device of ['con', 'com1'])
    for (let spaces = 70; spaces < 80; spaces += 1) {
      const base = storedName(`${device}${' '.repeat(spaces)}x`);
      const [one, two] = ['.1', '.2'].map((part) => storedTargetName(base + part));
      assert.notEqual(one, two);
      assert.equal(storedName(one), one);
    }
});

test('any other target name is stored as storedName spells it', () => {
  const fits = ['Lecture 8.1', 'Lecture 8', 'Lecture .1', 'Week ...2', `${'א'.repeat(78)}.1`];
  for (const name of [...fits, 'א'.repeat(200), 'a/b', null, undefined])
    assert.equal(storedTargetName(name), storedName(name));
});
