const path = require('node:path');
const { app, BrowserWindow, screen } = require('electron');
const { iconPath, setTaskbarIdentity } = require('./desktop-brand.cjs');

function createDesktopWindows({ title, petLocation, isQuitting }) {
  const area = screen.getPrimaryDisplay().workArea;
  const webPreferences = {
    preload: path.join(__dirname, 'preload.cjs'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
  };
  function create(page, options) {
    const window = new BrowserWindow({ ...options, icon: iconPath, show: false, webPreferences });
    if (!options.skipTaskbar) setTaskbarIdentity(window, app);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    window.on('close', (event) => {
      if (isQuitting()) return;
      event.preventDefault();
      window.hide();
    });
    void window.loadFile(path.join(__dirname, '../ui', page));
    return window;
  }
  const mainWindow = create('index.html', {
    title,
    width: Math.min(1100, area.width - 30),
    height: Math.min(770, area.height - 25),
    minWidth: 700,
    minHeight: 490,
    autoHideMenuBar: true,
    ...(process.platform === 'win32' && {
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#fffefa', symbolColor: '#21352d', height: 46 },
    }),
    backgroundColor: '#f8f7f2',
  });
  // Anchor the sprite and toolbar at the bottom. Older profiles stored the top
  // left of a 224px window, before the bubble had its own vertical space.
  const anchor = Array.isArray(petLocation)
    ? {x: petLocation[0], bottom: petLocation[1] + 224} : petLocation;
  const saved = Number.isFinite(anchor?.x) && Number.isFinite(anchor?.bottom);
  const workArea = saved ? screen.getDisplayNearestPoint({x:anchor.x, y:anchor.bottom - 1}).workArea : area;
  const width = 225, height = Math.min(328, workArea.height);
  const left = saved ? anchor.x : workArea.x + workArea.width - width - 25;
  const top = (saved ? anchor.bottom : workArea.y + workArea.height - 11) - height;
  const petWindow = create('pet.html', {
    width, height,
    x: Math.max(workArea.x, Math.min(left, workArea.x + workArea.width - width)),
    y: Math.max(workArea.y, Math.min(top, workArea.y + workArea.height - height)),
    transparent: true,
    frame: false,
    resizable: false,
    hasShadow: false,
    skipTaskbar: true,
    alwaysOnTop: true,
  });
  const quickWindow = create('quick.html', {
    width: 380,
    height: 470,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: '#f8f5ec',
  });
  return { mainWindow, petWindow, quickWindow };
}

module.exports = { createDesktopWindows };
