const path = require('node:path');
const {
  app,
  BrowserWindow,
  Menu,
  dialog,
  ipcMain,
  powerMonitor,
  screen,
  shell,
} = require('electron');
const sentryPolicy = require('@faststudy/sentry');
const { reportsOn, writeSettings } = require('./reports');
const store = require('./store');
const { updateState, updateVersion, onUpdateState, restartToUpdate } = require('./updater');
const windowState = require('./windowState');
const { dataFilePath, openDataFileWith, revealDataFile, revealPath } = require('./dataFiles');

/** The app's one window and the IPC behind `window.faststudy`. `urls`, `gateway`, `stealFocus` and
 *  `bootState` read the current value of state other modules own. Creating it opens nothing;
 *  `open(checks)` does, once the app is ready. */
function createMainWindow({
  log,
  secret,
  defaultDataRoot,
  extensionDir,
  urls,
  gateway,
  stealFocus,
  bootState,
  stoppedServices,
  stopChildren,
  runBoot,
  restartServices,
}) {
  let mainWindow = null;
  // The window's latest normal size and maximized flag, kept current so the `exit` path can save it
  // without touching a window that may already be going away.
  let lastWindowState = null;

  /** Open one DATA_ROOT file in the user's own app: `undefined` or `{error, code?}`; `database/` resolves the
   *  path (docs/RENDERER.md). */
  async function openDataFile(target) {
    const { path: file, ...lookup } = await dataFilePath(target, {
      url: urls().database,
      secret,
    });
    if (lookup.error !== undefined) return lookup;
    // openPath answers the empty string on success and the OS's reason otherwise — it never throws.
    const failure = await shell.openPath(file);
    if (failure) return { error: failure };
  }

  /** Open a link in the user's browser: `undefined` or `{error}`. http(s) only: `openExternal`
   *  launches whatever handler a scheme is registered to, so an unchecked one can start a program. */
  async function openExternalUrl(target) {
    let parsed;
    try {
      parsed = new URL(target);
    } catch {
      return { error: `not a URL: ${target}` };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { error: `refused scheme: ${parsed.protocol}` };
    }
    try {
      await shell.openExternal(parsed.href);
    } catch (error) {
      return { error: error.message };
    }
  }

  /** Open a phone pairing for Settings: `{ qr, expiresAt }`, or `{ error, code }` — never a throw. */
  async function pairPhone() {
    try {
      if (!gateway()) throw new Error('the phone gateway is not running');
      const { qr, expiresAt } = await gateway().openPairing();
      return { qr, expiresAt };
    } catch (error) {
      log('gateway', `pairing failed: ${error.message}`);
      return { error: error.message, code: 'gateway_pair_failed' };
    }
  }

  /** The OS folder dialog for any folder the frontend asks for: the chosen absolute path, or `null` if
   *  canceled. Creates and validates nothing — the caller and its owning service guard the path. */
  async function pickFolder(sender, defaultPath) {
    const options = { properties: ['openDirectory', 'createDirectory'] };
    if (typeof defaultPath === 'string' && defaultPath !== '') options.defaultPath = defaultPath;
    const win = BrowserWindow.fromWebContents(sender);
    // A pick the extension triggers finds the window behind Chrome or minimized, and its modal dialog with it.
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      // Windows' focus-stealing rule turns a background focus() into a taskbar flash; topmost bypasses it.
      win.setAlwaysOnTop(true);
      win.focus();
      win.setAlwaysOnTop(false);
    }
    const { canceled, filePaths } = await dialog.showOpenDialog(win, options);
    return canceled || filePaths.length === 0 ? null : filePaths[0];
  }

  /** The one window of the app: it opens on the launch screen and later navigates to the frontend.
   *  Created before anything is spawned, so the four process starts have something on screen. */
  function createWindow(checks) {
    // Drops the default File/Edit/View bar, and with it its Ctrl+R / Ctrl+Shift+I / zoom accelerators.
    Menu.setApplicationMenu(null);
    // Fitted to the primary display, which is where the window opens: centred, never at a saved position.
    const size = windowState.restoredSize(windowState.load(), screen.getPrimaryDisplay().workArea);
    mainWindow = new BrowserWindow({
      width: size.width,
      height: size.height,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    const minimum = windowState.minimumSize(
      screen.getDisplayMatching(mainWindow.getBounds()).workArea,
    );
    mainWindow.setMinimumSize(minimum.width, minimum.height);
    // Normal bounds, so a launch restored maximized un-maximizes back to the last normal size.
    // Skipped while minimized, where Windows reports a window maximized before it as not maximized.
    const captureState = () => {
      if (mainWindow.isMinimized()) return;
      const { width, height } = mainWindow.getNormalBounds();
      lastWindowState = { width, height, maximized: mainWindow.isMaximized() };
    };
    for (const event of ['resize', 'maximize', 'unmaximize']) mainWindow.on(event, captureState);
    mainWindow.on('close', () => {
      captureState();
      if (lastWindowState) windowState.save(lastWindowState);
    });
    // The OS preference, not app.getLocale(): the latter resolves against the shipped packs and would report en-US for French.
    const osLocale = () => app.getPreferredSystemLanguages()[0] || app.getLocale();
    // The app's bridge; the URLs are filled in by the time the window navigates to the frontend.
    ipcMain.on('faststudy:config', (event) => {
      event.returnValue = {
        urls: urls(),
        secret,
        checks,
        version: app.getVersion(),
        locale: osLocale(),
        defaultDataRoot,
        errorReports: reportsOn(),
        packaged: app.isPackaged,
        extensionPath: extensionDir,
        platform: process.platform,
      };
    });
    // Resolves either way: a folder that cannot open is logged, and the guide shows the path anyway.
    ipcMain.handle('faststudy:extension-reveal', async () => {
      const failure = await shell.openPath(extensionDir);
      if (failure) log('main', `could not open ${extensionDir}: ${failure}`);
    });
    ipcMain.handle('faststudy:open-file', (event, target) => openDataFile(target));
    ipcMain.handle('faststudy:open-file-with', (event, target) =>
      openDataFileWith(target, { url: urls().database, secret }),
    );
    ipcMain.handle('faststudy:open-reveal', (event, target) =>
      revealDataFile(target, { url: urls().database, secret }, shell.showItemInFolder),
    );
    ipcMain.handle('faststudy:open-reveal-path', (event, path) =>
      revealPath(path, shell.showItemInFolder),
    );
    ipcMain.handle('faststudy:open-external', (event, url) => openExternalUrl(url));
    ipcMain.handle('faststudy:pick-folder', (event, defaultPath) =>
      pickFolder(event.sender, defaultPath),
    );
    ipcMain.handle('faststudy:settings-read', () => store.read());
    ipcMain.handle('faststudy:settings-write', (event, patch) =>
      writeSettings(patch, {
        urls: urls(),
        secret,
        setReporting: sentryPolicy.setReporting,
        log,
      }),
    );
    ipcMain.handle('faststudy:boot-state', () => bootState());
    // The app's update row; a snapshot first, since a push can land before the frontend subscribes.
    onUpdateState((state) => mainWindow?.webContents.send('faststudy:update', state));
    ipcMain.handle('faststudy:update-state', () => updateState());
    ipcMain.handle('faststudy:update-version', () => updateVersion());
    // The same for a dead service: a page that loads after the push reads what it missed here.
    ipcMain.handle('faststudy:services-stopped', () => stoppedServices());
    // A failed install has already stopped the services: back to the launch screen and boot them again.
    ipcMain.handle('faststudy:update-restart', () =>
      restartToUpdate(
        stopChildren,
        () => {
          mainWindow?.loadFile(path.join(__dirname, 'boot.html'));
          runBoot();
        },
        log,
      ),
    );
    // Chromium fails in-flight requests across sleep; the frontend holds back its service banner on these.
    for (const event of ['suspend', 'resume']) {
      powerMonitor.on(event, () => mainWindow?.webContents.send('faststudy:power', event));
    }
    // Remote access page (docs/GATEWAY.md): the same action shape as `open`, never a throw.
    ipcMain.handle('faststudy:phones-list', () => gateway()?.devices() ?? []);
    ipcMain.handle('faststudy:phones-pair', () => pairPhone());
    ipcMain.handle('faststudy:phones-cancel', () => {
      gateway()?.cancelPairing();
    });
    ipcMain.handle('faststudy:phones-revoke', (event, id) => {
      if (typeof id !== 'string') return { error: 'invalid device id' };
      gateway()?.revoke(id); // an unknown id is already gone, not a failure
    });
    ipcMain.on('faststudy:phones-language', (event, lang) => gateway()?.setLanguage(lang));
    ipcMain.on('faststudy:boot-retry', () => runBoot());
    ipcMain.on('faststudy:services-restart', () => restartServices());
    ipcMain.on('faststudy:boot-quit', () => app.quit());
    // Denied, or the child would inherit the preload and so the secret (docs/RENDERER.md). The log
    // line is how a `target="_blank"` link that skipped `open.ts` shows up at all.
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      log('main', `denied window.open: ${url} — UI links must go through open.external`);
      return { action: 'deny' };
    });
    // `maximize()` itself shows a hidden window, so calling it before `show()` never paints the normal size first.
    mainWindow.once('ready-to-show', () => {
      if (size.maximized) mainWindow.maximize();
      mainWindow.show();
      if (stealFocus()) app.focus({ steal: true });
      captureState();
    });
    // Nulled so every `mainWindow?.` guard holds: a boot that fails after a close, as quitting
    // mid-boot does, must not send to a destroyed webContents.
    mainWindow.on('closed', () => {
      mainWindow = null;
    });
    mainWindow.loadFile(path.join(__dirname, 'boot.html'));
  }

  return {
    open: createWindow,
    send: (channel, ...args) => mainWindow?.webContents.send(channel, ...args),
    /** A second launch's focus handoff; nothing to focus once the window is gone. */
    focus() {
      if (!mainWindow) return;
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    },
    /** Navigate to the frontend. `?.` short-circuits the whole chain: a window closed during boot
     *  leaves nothing to navigate. */
    loadApp(appUrl) {
      mainWindow
        ?.loadURL(appUrl)
        .then(() => log('main', `app loaded ${appUrl}`))
        .catch((error) => log('main', `app load failed ${appUrl}: ${error.message}`));
    },
    loadLaunchScreen() {
      mainWindow
        ?.loadFile(path.join(__dirname, 'boot.html'))
        .catch((error) => log('main', `launch screen load failed: ${error.message}`));
    },
    /** Save the last size snapshot, for the exit paths that skip `close`. */
    saveLastState: () => lastWindowState && windowState.save(lastWindowState),
  };
}

module.exports = { createMainWindow };
