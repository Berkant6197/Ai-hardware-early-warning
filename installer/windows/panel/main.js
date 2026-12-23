const { app, BrowserWindow, session } = require('electron');

const port = Number(process.argv.find(arg => arg.startsWith('--monitor-port='))?.split('=')[1]);
if (!Number.isInteger(port) || port < 1 || port > 65535) app.exit(1);
const origin = 'http://127.0.0.1:' + port;
let panel;
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (panel?.isMinimized()) panel.restore();
    panel?.focus();
  });
  app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
    panel = new BrowserWindow({
      title: 'Donanım İzleyici', width: 1350, height: 870, backgroundColor: '#171819',
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
    });
    panel.removeMenu();
    panel.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    panel.webContents.on('will-navigate', (event, target) => {
      if (new URL(target).origin !== origin) event.preventDefault();
    });
    panel.loadURL(origin);
  });
  app.on('window-all-closed', () => app.quit());
}
