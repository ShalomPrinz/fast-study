const assert = require('node:assert/strict');
const fs = require('node:fs');
const { afterEach, beforeEach, test } = require('node:test');

const stub = require('./stubElectron');
const store = require('../store');

beforeEach(() => stub.useTempUserData());
afterEach(() => stub.cleanup());

/** A refusal is returned, never thrown, in the error-code contract's shape. */
function assertRefused(result, message) {
  assert.deepEqual(Object.keys(result).sort(), ['code', 'message', 'params']);
  assert.match(result.message, message);
}

const full = {
  dataRoot: '/data/root',
  geminiModel: 'gemini-2.5-pro',
  gdriveRootFolder: 'FastStudy',
  autoRun: 'audio',
  autoRemove: 'video',
  autoRemoveAfter: 'drive',
  courseStructure: 'lectures_some',
  moodleSite: 'https://lemida.biu.ac.il',
  driveEnabled: true,
  geminiAutoFallback: true,
  geminiFallbackModels: ['a', 'b'],
  summaryFigures: true,
  autoRetry: true,
  autoRetryCount: 4,
  autoRetryMinutes: 15,
  errorReports: false,
  privacyConfirmed: true,
  heliumPrompted: true,
  aiProvider: 'gemini',
  geminiApiKey: 'gemini-secret',
  groqApiKey: 'groq-secret',
};

test('an unknown patch key is refused and nothing is written', () => {
  store.write({ dataRoot: '/data/root' });
  const before = fs.readFileSync(store.file());

  assertRefused(store.write({ lectureRoot: '/elsewhere' }), /unknown setting: lectureRoot/);
  assert.deepEqual(fs.readFileSync(store.file()), before);
});

test('an unknown key and a bad value each return their code and params', () => {
  assert.deepEqual(store.write({ bogus: true }), {
    code: 'unknown_setting',
    params: { field: 'bogus' },
    message: 'unknown setting: bogus',
  });
  assert.deepEqual(store.write({ driveEnabled: 'yes' }), {
    code: 'setting_must_be_boolean',
    params: { field: 'driveEnabled' },
    message: 'driveEnabled must be a boolean',
  });
  assert.deepEqual(store.write({ autoRetryCount: 3.5 }), {
    code: 'setting_must_be_integer',
    params: { field: 'autoRetryCount' },
    message: 'autoRetryCount must be an integer',
  });
  assert.deepEqual(store.write({ autoRetryCount: 11 }), {
    code: 'setting_out_of_range',
    params: { field: 'autoRetryCount', min: 1, max: 10 },
    message: 'autoRetryCount must be between 1 and 10',
  });
  assert.deepEqual(store.write({ dataRoot: 5 }), {
    code: 'setting_must_be_string',
    params: { field: 'dataRoot' },
    message: 'dataRoot must be a string',
  });
  assert.deepEqual(store.write({ autoRun: ' Weekly ' }), {
    code: 'setting_invalid_choice',
    params: { field: 'autoRun', value: 'Weekly' },
    message: 'autoRun must be one of off, audio, full',
  });
  assert.equal(fs.existsSync(store.file()), false);
});

test('an integer field stores each bound and reaches the env as a string', () => {
  store.write({ autoRetryCount: 1, autoRetryMinutes: 1 });
  assert.deepEqual(store.serviceEnv(), { AUTO_RETRY_COUNT: '1', AUTO_RETRY_MINUTES: '1' });
  const view = store.write({ autoRetryCount: 10, autoRetryMinutes: 120 });
  assert.equal(view.autoRetryCount, 10);
  assert.equal(view.autoRetryMinutes, 120);
  assert.deepEqual(store.serviceEnv(), { AUTO_RETRY_COUNT: '10', AUTO_RETRY_MINUTES: '120' });
  assertRefused(store.write({ autoRetryMinutes: 0 }), /autoRetryMinutes must be between 1 and 120/);
  assertRefused(store.write({ autoRetryMinutes: '10' }), /autoRetryMinutes must be an integer/);
});

test('autoRetry round-trips and reaches the backend env', () => {
  assert.equal(store.write({ autoRetry: false }).autoRetry, false);
  assert.deepEqual(store.serviceEnv(), { AUTO_RETRY: 'false' });
  assert.equal(store.write({ autoRetry: true }).autoRetry, true);
  assert.deepEqual(store.serviceEnv(), { AUTO_RETRY: 'true' });
  assertRefused(store.write({ autoRetry: 'false' }), /autoRetry must be a boolean/);
});

test('geminiAutoFallback round-trips and reaches the backend env', () => {
  assert.equal(store.write({ geminiAutoFallback: true }).geminiAutoFallback, true);
  assert.deepEqual(store.serviceEnv(), { GEMINI_AUTO_FALLBACK: 'true' });
  assert.equal(store.write({ geminiAutoFallback: false }).geminiAutoFallback, false);
  assert.deepEqual(store.serviceEnv(), { GEMINI_AUTO_FALLBACK: 'false' });
  assertRefused(
    store.write({ geminiAutoFallback: 'true' }),
    /geminiAutoFallback must be a boolean/,
  );
});

test('geminiFallbackModels round-trips and reaches the backend env', () => {
  assert.equal(store.read().geminiFallbackModels, null);
  assert.equal('GEMINI_FALLBACK_MODELS' in store.serviceEnv(), false);
  assert.deepEqual(store.write({ geminiFallbackModels: ['a', 'b'] }).geminiFallbackModels, [
    'a',
    'b',
  ]);
  assert.deepEqual(store.serviceEnv(), { GEMINI_FALLBACK_MODELS: 'a,b' });
  assert.deepEqual(store.write({ geminiFallbackModels: [] }).geminiFallbackModels, []);
  assert.deepEqual(store.serviceEnv(), { GEMINI_FALLBACK_MODELS: 'none' });
  // null leaves the stored list alone, like every field
  assert.deepEqual(store.write({ geminiFallbackModels: null }).geminiFallbackModels, []);
  for (const bad of ['a,b', [1], [''], ['a', '  '], ['a,b'], ["a'b"], ['a\nb'], ['a\rb'], {}]) {
    const refused = store.write({ geminiFallbackModels: bad });
    assert.equal(refused.code, 'setting_must_be_string_list');
    assert.deepEqual(refused.params, { field: 'geminiFallbackModels' });
  }
  assert.deepEqual(store.read().geminiFallbackModels, []);
});

test('summaryFigures round-trips and reaches the backend env', () => {
  assert.equal(store.write({ summaryFigures: true }).summaryFigures, true);
  assert.deepEqual(store.serviceEnv(), { SUMMARY_FIGURES: 'true' });
  assert.equal(store.write({ summaryFigures: false }).summaryFigures, false);
  assert.deepEqual(store.serviceEnv(), { SUMMARY_FIGURES: 'false' });
  assertRefused(store.write({ summaryFigures: 'true' }), /summaryFigures must be a boolean/);
});

test('an out-of-range integer in the file stays out of the env', () => {
  fs.writeFileSync(store.file(), JSON.stringify({ auto_retry_count: 30, auto_retry_minutes: 2.5 }));
  assert.equal(store.read().autoRetryCount, null);
  assert.equal(store.read().autoRetryMinutes, null);
  assert.deepEqual(store.serviceEnv(), {});
});

test('a stored key the store no longer knows is inert on read, env and write', () => {
  fs.writeFileSync(store.file(), JSON.stringify({ retired_flag: true, retired_hour: 22 }));

  assert.deepEqual(store.read(), unset);
  assert.deepEqual(store.serviceEnv(), {});
  assert.equal(store.write({ dataRoot: '/data/root' }).dataRoot, '/data/root');
  assert.deepEqual(store.serviceEnv(), { DATA_ROOT: '/data/root' });
});

test('a patch is all-or-nothing even when the valid field comes first', () => {
  assertRefused(
    store.write({ dataRoot: '/data/root', driveEnabled: 'false' }),
    /driveEnabled must be a boolean/,
  );
  assert.equal(fs.existsSync(store.file()), false);
  assert.equal(store.read().dataRoot, null);
});

test('an unknown autoRun mode is refused and nothing is written', () => {
  store.write({ autoRun: 'off' });
  const before = fs.readFileSync(store.file());

  assertRefused(
    store.write({ dataRoot: '/data/root', autoRun: 'weekly' }),
    /autoRun must be one of off, audio, full/,
  );
  assert.deepEqual(fs.readFileSync(store.file()), before);
});

test('autoRun is trimmed and lowercased before it is stored', () => {
  assert.equal(store.write({ autoRun: '  Audio ' }).autoRun, 'audio');
  assert.equal(store.serviceEnv().AUTO_RUN, 'audio');
});

test('an unknown autoRemove or autoRemoveAfter is refused and nothing is written', () => {
  store.write({ autoRemove: 'off' });
  const before = fs.readFileSync(store.file());

  assertRefused(
    store.write({ dataRoot: '/data/root', autoRemove: 'pdf' }),
    /autoRemove must be one of off, video, audio/,
  );
  assertRefused(
    store.write({ dataRoot: '/data/root', autoRemoveAfter: 'never' }),
    /autoRemoveAfter must be one of pdf, drive/,
  );
  assertRefused(store.write({ autoRemove: true }), /autoRemove must be a string/);
  assert.deepEqual(fs.readFileSync(store.file()), before);
});

test('autoRemove and autoRemoveAfter are trimmed and lowercased before they are stored', () => {
  const view = store.write({ autoRemove: ' Audio ', autoRemoveAfter: 'PDF ' });

  assert.equal(view.autoRemove, 'audio');
  assert.equal(view.autoRemoveAfter, 'pdf');
  assert.deepEqual(store.serviceEnv(), { AUTO_REMOVE: 'audio', AUTO_REMOVE_AFTER: 'pdf' });
});

test('a hand-edited auto-remove value reads normalized, or unset when invalid', () => {
  fs.writeFileSync(
    store.file(),
    JSON.stringify({ auto_remove: 'everything', auto_remove_after: ' Drive ' }),
  );

  assert.equal(store.read().autoRemove, null);
  assert.equal(store.read().autoRemoveAfter, 'drive');
  assert.deepEqual(store.serviceEnv(), { AUTO_REMOVE_AFTER: 'drive' });
});

test('courseStructure is lowercased, stored, and reaches the child env as COURSE_STRUCTURE', () => {
  const view = store.write({ courseStructure: ' Lectures_All ' });

  assert.equal(view.courseStructure, 'lectures_all');
  assert.deepEqual(store.serviceEnv(), { COURSE_STRUCTURE: 'lectures_all' });
});

test('an unknown courseStructure is refused and nothing is written', () => {
  store.write({ courseStructure: 'split' });
  const before = fs.readFileSync(store.file());

  assertRefused(
    store.write({ dataRoot: '/data/root', courseStructure: 'flat' }),
    /courseStructure must be one of split, lectures_all, lectures_some/,
  );
  assert.deepEqual(fs.readFileSync(store.file()), before);
});

test('a hand-edited courseStructure outside the list reads null and stays out of the env', () => {
  fs.writeFileSync(store.file(), JSON.stringify({ course_structure: 'nested' }));

  assert.equal(store.read().courseStructure, null);
  assert.deepEqual(store.serviceEnv(), {});
});

test('moodleSite round-trips trimmed and reaches the child env as MOODLE_SITE', () => {
  const view = store.write({ moodleSite: '  https://x.ac.il/moodle  ' });

  assert.equal(view.moodleSite, 'https://x.ac.il/moodle');
  assert.equal(store.read().moodleSite, 'https://x.ac.il/moodle');
  assert.deepEqual(store.serviceEnv(), { MOODLE_SITE: 'https://x.ac.il/moodle' });
});

test('the string "false" cannot store true', () => {
  store.write({ driveEnabled: true });
  assertRefused(store.write({ driveEnabled: 'false' }), /must be a boolean/);
  assert.equal(store.read().driveEnabled, true);
});

test('null and undefined leave a stored field alone', () => {
  store.write({ dataRoot: '/data/root', geminiModel: 'gemini-2.5-pro' });
  const written = store.write({ dataRoot: null, geminiModel: undefined, autoRun: 'audio' });

  assert.equal(written.dataRoot, '/data/root');
  assert.equal(written.geminiModel, 'gemini-2.5-pro');
  assert.equal(written.autoRun, 'audio');
});

test('echoing a read back blanks nothing', () => {
  const written = store.write({ dataRoot: '/data/root' });
  // The read view minus its two write-only flags is exactly what the renderer sends back.
  const echo = {
    dataRoot: written.dataRoot,
    geminiModel: written.geminiModel,
    driveEnabled: written.driveEnabled,
    geminiAutoFallback: written.geminiAutoFallback,
    geminiFallbackModels: written.geminiFallbackModels,
    summaryFigures: written.summaryFigures,
    autoRetry: written.autoRetry,
    autoRetryCount: written.autoRetryCount,
    autoRetryMinutes: written.autoRetryMinutes,
    gdriveRootFolder: written.gdriveRootFolder,
    autoRun: written.autoRun,
    autoRemove: written.autoRemove,
    autoRemoveAfter: written.autoRemoveAfter,
    courseStructure: written.courseStructure,
    moodleSite: written.moodleSite,
    errorReports: written.errorReports,
    privacyConfirmed: written.privacyConfirmed,
    heliumPrompted: written.heliumPrompted,
    aiProvider: written.aiProvider,
  };

  assert.deepEqual(store.write(echo), written);
});

test('a secret is stored encrypted and read back only as a flag', () => {
  const view = store.write({ geminiApiKey: 'gemini-secret' });

  assert.equal(fs.readFileSync(store.file(), 'utf8').includes('gemini-secret'), false);
  assert.equal(view.geminiApiKeySet, true);
  assert.equal(view.groqApiKeySet, false);
  assert.equal('geminiApiKey' in view, false);
});

test('the read view trims, and a blank string reads as unset', () => {
  const view = store.write({ dataRoot: '  /data/root  ', geminiModel: '   ' });

  assert.equal(view.dataRoot, '/data/root');
  assert.equal(view.geminiModel, null);
});

test('an unset store reads as all-null, bar privacyConfirmed, which reads false', () => {
  assert.deepEqual(store.read(), unset);
});

const unset = {
  dataRoot: null,
  geminiApiKeySet: false,
  groqApiKeySet: false,
  geminiModel: null,
  driveEnabled: null,
  geminiAutoFallback: null,
  geminiFallbackModels: null,
  summaryFigures: null,
  autoRetry: null,
  autoRetryCount: null,
  autoRetryMinutes: null,
  gdriveRootFolder: null,
  autoRun: null,
  autoRemove: null,
  autoRemoveAfter: null,
  courseStructure: null,
  moodleSite: null,
  errorReports: null,
  privacyConfirmed: false,
  heliumPrompted: false,
  aiProvider: null,
};

test('errorReports round-trips as a boolean and never reaches a child env', () => {
  assert.equal(store.write({ errorReports: false }).errorReports, false);
  assert.equal(store.read().errorReports, false);
  assert.deepEqual(store.serviceEnv(), {});
  assert.equal(store.write({ errorReports: true }).errorReports, true);
});

test('privacyConfirmed round-trips as a boolean and never reaches a child env', () => {
  assert.equal(store.write({ privacyConfirmed: true }).privacyConfirmed, true);
  assert.equal(store.read().privacyConfirmed, true);
  assert.deepEqual(store.serviceEnv(), {});
  assert.equal(store.write({ privacyConfirmed: false }).privacyConfirmed, false);
  assertRefused(store.write({ privacyConfirmed: 'true' }), /privacyConfirmed must be a boolean/);
  assert.equal(store.read().privacyConfirmed, false);
});

test('heliumPrompted round-trips as a boolean and never reaches a child env', () => {
  assert.equal(store.write({ heliumPrompted: true }).heliumPrompted, true);
  assert.equal(store.read().heliumPrompted, true);
  assert.deepEqual(store.serviceEnv(), {});
  assertRefused(store.write({ heliumPrompted: 'true' }), /heliumPrompted must be a boolean/);
  assert.equal(store.read().heliumPrompted, true);
});

test('an old hydrogen_prompted key does not answer the Helium prompt', () => {
  fs.writeFileSync(store.file(), JSON.stringify({ hydrogen_prompted: true }));
  assert.equal(store.read().heliumPrompted, false);
  assert.equal(store.write({ heliumPrompted: true }).heliumPrompted, true);
});

test('aiProvider round-trips one of three providers and never reaches a child env', () => {
  assert.equal(store.write({ aiProvider: ' ChatGPT ' }).aiProvider, 'chatgpt');
  assert.equal(store.read().aiProvider, 'chatgpt');
  assert.deepEqual(store.serviceEnv(), {});
  assertRefused(
    store.write({ aiProvider: 'copilot' }),
    /aiProvider must be one of claude, chatgpt, gemini/,
  );
  assertRefused(store.write({ aiProvider: true }), /aiProvider must be a string/);
  assert.equal(store.read().aiProvider, 'chatgpt');
});

test('an unknown aiProvider in the file reads as unset', () => {
  fs.writeFileSync(store.file(), JSON.stringify({ ai_provider: 'copilot' }));
  assert.equal(store.read().aiProvider, null);
});

test('the string "false" cannot store errorReports', () => {
  assertRefused(store.write({ errorReports: 'false' }), /errorReports must be a boolean/);
  assert.equal(fs.existsSync(store.file()), false);
});

test('serviceEnv maps every field onto its service env var', () => {
  store.write(full);

  assert.deepEqual(store.serviceEnv(), {
    DATA_ROOT: '/data/root',
    GEMINI_MODEL: 'gemini-2.5-pro',
    GDRIVE_ROOT_FOLDER: 'FastStudy',
    AUTO_RUN: 'audio',
    MOODLE_SITE: 'https://lemida.biu.ac.il',
    AUTO_REMOVE: 'video',
    AUTO_REMOVE_AFTER: 'drive',
    COURSE_STRUCTURE: 'lectures_some',
    DRIVE_ENABLED: 'true',
    GEMINI_AUTO_FALLBACK: 'true',
    GEMINI_FALLBACK_MODELS: 'a,b',
    SUMMARY_FIGURES: 'true',
    AUTO_RETRY: 'true',
    AUTO_RETRY_COUNT: '4',
    AUTO_RETRY_MINUTES: '15',
    GEMINI_API_KEY: 'gemini-secret',
    GROQ_API_KEY: 'groq-secret',
  });
});

test('serviceEnv spells a false boolean as the string "false"', () => {
  store.write({ driveEnabled: false });
  assert.deepEqual(store.serviceEnv(), { DRIVE_ENABLED: 'false' });
});

test('serviceEnv omits every unset field', () => {
  assert.deepEqual(store.serviceEnv(), {});
});

test('a secret that cannot be decrypted is absent from the environment', () => {
  store.write(full);
  stub.safeStorage.decryptString = () => {
    throw new Error('no key for this profile');
  };

  const env = store.serviceEnv();
  assert.equal('GEMINI_API_KEY' in env, false);
  assert.equal('GROQ_API_KEY' in env, false);
  assert.equal(env.DATA_ROOT, '/data/root');
});

test('a machine with no key store refuses the write', () => {
  stub.safeStorage.isEncryptionAvailable = () => false;

  assert.throws(() => store.write({ groqApiKey: 'groq-secret' }), /secure storage is unavailable/);
  assert.equal(fs.existsSync(store.file()), false);
});

test('the token key is generated once, 32 bytes of base64, and reused', () => {
  const first = store.tokenKey();
  assert.equal(Buffer.from(first.key, 'base64').length, 32);
  assert.equal(first.regenerated, false);
  assert.deepEqual(store.tokenKey(), first);
});

test('the token key is stored encrypted, survives a settings write and never reaches read()', () => {
  const { key } = store.tokenKey();
  store.write({ dataRoot: '/data/root' });
  assert.equal(fs.readFileSync(store.file(), 'utf8').includes(key), false);
  assert.equal(store.tokenKey().key, key);
  assert.equal(JSON.stringify(store.read()).includes(key), false);
});

test('an undecryptable token key is regenerated', () => {
  const { key } = store.tokenKey();
  const stored = JSON.parse(fs.readFileSync(store.file(), 'utf8'));
  stored.token_key = Buffer.from('garbage').toString('base64');
  fs.writeFileSync(store.file(), JSON.stringify(stored));

  const next = store.tokenKey();
  assert.notEqual(next.key, key);
  assert.equal(next.regenerated, true);
  assert.deepEqual(store.tokenKey(), { key: next.key, regenerated: false });
});

test('with no key store there is no token key and nothing is written', () => {
  stub.safeStorage.isEncryptionAvailable = () => false;
  assert.deepEqual(store.tokenKey(), { key: null, regenerated: false });
  assert.equal(fs.existsSync(store.file()), false);
});

test('the token key is not a settings env var', () => {
  store.tokenKey();
  assert.equal('FASTSTUDY_TOKEN_KEY' in store.serviceEnv(), false);
});

test('the gateway key is stored encrypted, read back, and never reaches read() or the env', () => {
  assert.equal(store.gatewayKey(), null);
  store.saveGatewayKey('-----BEGIN PRIVATE KEY-----\nabc\n');
  store.write({ dataRoot: '/data/root' });
  assert.equal(store.gatewayKey(), '-----BEGIN PRIVATE KEY-----\nabc\n');
  const file = fs.readFileSync(store.file(), 'utf8');
  assert.equal(file.includes('PRIVATE KEY'), false);
  assert.equal(JSON.stringify(store.read()).includes('PRIVATE KEY'), false);
  assert.equal(JSON.stringify(store.serviceEnv()).includes('PRIVATE KEY'), false);
});

test('a gateway key that will not decrypt reads as null', () => {
  store.saveGatewayKey('pem');
  stub.safeStorage.decryptString = () => {
    throw new Error('denied');
  };
  assert.equal(store.gatewayKey(), null);
});

test('with no key store the gateway key reads null and its save throws, writing nothing', () => {
  stub.safeStorage.isEncryptionAvailable = () => false;
  assert.equal(store.gatewayKey(), null);
  assert.throws(() => store.saveGatewayKey('pem'), /phone gateway key cannot be saved/);
  assert.equal(fs.existsSync(store.file()), false);
});

test('secrets() answers every stored key in plaintext, and adopt() re-encrypts them under a new key store', () => {
  store.write({ geminiApiKey: 'gemini-secret', groqApiKey: 'groq-secret', dataRoot: '/data/root' });
  const { key } = store.tokenKey();
  store.saveGatewayKey('gateway-pem');
  const plain = store.secrets();
  assert.deepEqual(plain, {
    gemini_api_key: 'gemini-secret',
    groq_api_key: 'groq-secret',
    token_key: key,
    gateway_key: 'gateway-pem',
  });

  // The new build's key store: it cannot read what the old one wrote.
  stub.safeStorage.encryptString = (value) => Buffer.from('new:' + value, 'utf8');
  stub.safeStorage.decryptString = (buffer) => {
    const text = buffer.toString('utf8');
    if (!text.startsWith('new:')) throw new Error('cannot decrypt');
    return text.slice(4);
  };
  assert.throws(() => store.secrets(), /will not decrypt/);
  assert.deepEqual(store.adopt(plain), [
    'gemini_api_key',
    'groq_api_key',
    'token_key',
    'gateway_key',
  ]);
  assert.deepEqual(store.secrets(), plain);
  assert.deepEqual(store.tokenKey(), { key, regenerated: false });
  assert.equal(store.gatewayKey(), 'gateway-pem');
  assert.equal(store.read().dataRoot, '/data/root');
  assert.equal(fs.readFileSync(store.file(), 'utf8').includes('gemini-secret'), false);
});

test('adopt() removes a ciphertext field the handoff does not carry', () => {
  store.write({ geminiApiKey: 'gemini-secret', groqApiKey: 'groq-secret' });
  assert.deepEqual(store.adopt({ groq_api_key: 'groq-secret' }), ['groq_api_key']);
  const view = store.read();
  assert.equal(view.geminiApiKeySet, false);
  assert.equal(view.groqApiKeySet, true);
});

test('secrets() is empty with nothing stored, and throws for a stored field that will not decrypt', () => {
  assert.deepEqual(store.secrets(), {});
  store.write({ geminiApiKey: 'gemini-secret' });
  stub.safeStorage.decryptString = () => {
    throw new Error('denied');
  };
  assert.throws(() => store.secrets(), /gemini_api_key will not decrypt/);
});

test('checkAdoptable() passes on no file and a good one, and throws on a corrupt one', () => {
  store.checkAdoptable();
  store.write({ geminiApiKey: 'gemini-secret' });
  store.checkAdoptable();
  fs.writeFileSync(store.file(), '{ not json');
  assert.throws(() => store.checkAdoptable(), /unreadable/);
});

test('adopt() with no key store throws before the file changes', () => {
  store.write({ geminiApiKey: 'gemini-secret' });
  const before = fs.readFileSync(store.file(), 'utf8');
  stub.safeStorage.isEncryptionAvailable = () => false;
  assert.throws(() => store.adopt({ gemini_api_key: 'gemini-secret' }), /secure storage/);
  assert.equal(fs.readFileSync(store.file(), 'utf8'), before);
});
