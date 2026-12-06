const path = require('node:path');
const fs = require('node:fs');

// Explorer can keep the old Electron thumbnail for a taskbar group even after
// the matching Start-menu shortcut changes. Keep this product identity stable.
const appId = 'cn.kanshan.Deskside';
const legacyAppId = 'cn.kanshan.desk';
const productName = '桌边有山';
const iconPath = path.join(__dirname, '../ui', process.platform === 'win32' ? 'mountain.ico' : 'mountain.png');

function launchTarget(app) {
  if (process.defaultApp || !app.isPackaged) return { executable: process.execPath, args: [app.getAppPath()] };
  // A read-only installation can run from Temp. Pin the original launcher in
  // that case so startup and taskbar shortcuts survive temporary-file cleanup.
  const entry = app.commandLine.getSwitchValue('kanshan-release-launcher');
  const executable = path.isAbsolute(entry) && path.basename(entry) === productName + '.exe' ? entry : process.execPath;
  return { executable, args: [] };
}

function setTaskbarIdentity(window, app) {
  if (process.platform !== 'win32') return;
  const { executable, args } = launchTarget(app);
  window.setAppDetails({
    appId, appIconPath: executable,
    appIconIndex: 0, relaunchDisplayName: productName,
    relaunchCommand: [executable, ...args].map(value => '"' + value + '"').join(' '),
  });
}

function registerStartMenu(app, shell, programs, localData) {
  const shortcut = path.join(programs, productName + '.lnk');
  const legacy = path.join(programs, 'Electron.lnk');
  let previous;
  if (fs.existsSync(legacy)) {
    try { previous = shell.readShortcutLink(legacy); }
    catch { /* A broken or unrelated generic shortcut must not block ours. */ }
  }
  // Only migrate the generic link Electron created for this application's own runtime.
  const relative = previous?.target && path.relative(path.join(localData, 'KanshanDesk'), previous.target);
  const migrate = [legacyAppId,appId].includes(previous?.appUserModelId) && !previous.args &&
    /^(?:runtime[\\/](?:electron-|desktop-)[^\\/]+[\\/]electron\.exe|releases[\\/][^\\/]+[\\/]KanshanDesk\.exe)$/i.test(relative);
  const current = fs.existsSync(shortcut) ? shell.readShortcutLink(shortcut) : null;
  if (current && ![legacyAppId,appId].includes(current.appUserModelId)) return;
  const clsid = current?.toastActivatorClsid || (migrate && previous.toastActivatorClsid) || app.toastActivatorCLSID;
  app.setToastActivatorCLSID(clsid);
  const { executable, args } = launchTarget(app);
  const details = {
    target: executable, args: args.map(arg => '"' + arg + '"').join(' '),
    // Explorer can suppress icons loaded by a shortcut from an untrusted project
    // directory even though the raw ICO opens correctly. Both launchers embed it.
    cwd: path.dirname(process.execPath), icon: executable,
    iconIndex: 0, appUserModelId: appId, description: productName, toastActivatorClsid: clsid,
  };
  if (!current || Object.keys(details).some(key => current[key] !== details[key])) {
    fs.mkdirSync(programs, { recursive: true });
    if (!shell.writeShortcutLink(shortcut, current ? 'update' : 'create', details))
      throw new Error('未能登记 Windows 开始菜单图标。');
  }
  if (migrate) fs.unlinkSync(legacy);
}

module.exports = { appId, iconPath, launchTarget, setTaskbarIdentity, registerStartMenu };
