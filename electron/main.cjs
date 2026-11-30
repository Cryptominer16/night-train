const { app, BrowserWindow } = require('electron');
const path = require('path');

const distIndex = path.join(__dirname, '..', 'dist', 'index.html');
const iconPath = path.join(__dirname, '..', 'public', 'icon.ico');

function approvedDevServerUrl() {
  const candidate = process.env.ELECTRON_RENDERER_URL || process.env.VITE_DEV_SERVER_URL;
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
    if (!['http:', 'https:'].includes(url.protocol) || !localHosts.has(url.hostname)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

async function createWindow() {
  const window = new BrowserWindow({
    width: 1280,
    height: 720,
    minWidth: 720,
    minHeight: 480,
    backgroundColor: '#000000',
    title: 'Night Train',
    icon: iconPath,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (url !== window.webContents.getURL()) event.preventDefault();
  });
  window.once('ready-to-show', () => window.show());

  const devServer = approvedDevServerUrl();
  if (devServer) {
    await window.loadURL(devServer);
  } else {
    await window.loadFile(distIndex);
  }
}

app.whenReady().then(async () => {
  if (process.platform === 'win32') app.setAppUserModelId('com.local.nighttrain');
  await createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
