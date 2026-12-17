// Winget Expenses Desktop Shell (Electron — 100% Online & Offline Secure Context)
const { app, BrowserWindow, Menu, shell, session } = require('electron');
const http = require('http');
const fs = require('fs');
const path = require('path');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

let mainWin = null;
let localServer = null;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWin) {
      if (mainWin.isMinimized()) mainWin.restore();
      mainWin.focus();
    }
  });
}

function startLocalStaticServer(wwwDir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      try {
        const reqPath = (req.url || '/').split('?')[0];
        let rel = decodeURIComponent(reqPath === '/' ? '/index.html' : reqPath);
        rel = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
        const resolvedBase = path.resolve(wwwDir);
        const filePath = path.resolve(resolvedBase, rel.replace(/^[/\\]+/, ''));
        if (!(filePath === resolvedBase || filePath.startsWith(resolvedBase + path.sep)) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
          res.writeHead(404);
          return res.end('Not found');
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': 'no-cache'
        });
        fs.createReadStream(filePath).pipe(res);
      } catch (err) {
        res.writeHead(500);
        res.end('Internal Error');
      }
    });

    server.on('error', () => {
      server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
    });
    server.listen(45781, '127.0.0.1', () => resolve({ server, port: 45781 }));
  });
}

async function createMainWindow() {
  const wwwDir = path.join(__dirname, 'www');
  const started = await startLocalStaticServer(wwwDir);
  localServer = started.server;
  const appUrl = `http://127.0.0.1:${started.port}/index.html`;

  session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
    const url = wc ? wc.getURL() : '';
    const isOwn = url.startsWith('http://127.0.0.1:');
    const allowed = ['media', 'audioCapture', 'clipboard-read', 'clipboard-sanitized-write', 'notifications'];
    callback(isOwn && allowed.includes(permission));
  });

  Menu.setApplicationMenu(null);

  mainWin = new BrowserWindow({
    width: 1366,
    height: 860,
    minWidth: 920,
    minHeight: 620,
    title: 'Winget Expenses',
    icon: path.join(__dirname, 'icon.ico'),
    backgroundColor: '#0f1d4a',
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });

  mainWin.once('ready-to-show', () => {
    mainWin.maximize();
    mainWin.show();
  });

  mainWin.webContents.setWindowOpenHandler(({ url }) => {
    if (!url || url === 'about:blank') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 900, height: 700, autoHideMenuBar: true,
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
        }
      };
    }
    if (/^https?:\/\//i.test(url) && !url.startsWith('http://127.0.0.1:')) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  mainWin.webContents.on('will-navigate', (event, targetUrl) => {
    if (!targetUrl.startsWith(`http://127.0.0.1:${started.port}/`)) {
      event.preventDefault();
      if (/^https?:\/\//i.test(targetUrl)) shell.openExternal(targetUrl);
    }
  });

  mainWin.loadURL(appUrl);
  mainWin.on('closed', () => { mainWin = null; });
}

app.whenReady().then(createMainWindow);

app.on('window-all-closed', () => {
  if (localServer) { try { localServer.close(); } catch (e) {} }
  if (process.platform !== 'darwin') app.quit();
});
