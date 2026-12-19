// Winget Expenses Desktop Shell v55 LTS (Electron — 100% Online/Offline + Optional SHA-256 OTA Live Update)
const { app, BrowserWindow, Menu, shell, session } = require('electron');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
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

// Portable USB / Folder Mode: If a `WingetData` folder sits next to the Portable EXE, store all encrypted data inside it!
// Otherwise uses standard user %APPDATA% (works on restricted PCs with ZERO Admin rights!).
if (process.env.PORTABLE_EXECUTABLE_DIR) {
  try {
    const portableDataDir = path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'WingetData');
    if (fs.existsSync(portableDataDir)) {
      app.setPath('userData', portableDataDir);
    }
  } catch (e) {}
}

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

function getBundledMajorVer() {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
    return Number(String(p.version || '55').split('.')[0]) || 55;
  } catch (e) { return 50; }
}

function getOtaPaths() {
  const root = path.join(app.getPath('userData'), 'winget_ota');
  return {
    root,
    liveHtml: path.join(root, 'index.live.html'),
    prevHtml: path.join(root, 'index.prev.html'),
    metaFile: path.join(root, 'ota_meta.json')
  };
}

function readOtaMeta() {
  const p = getOtaPaths();
  try {
    if (!fs.existsSync(p.liveHtml) || !fs.existsSync(p.metaFile)) return { activeOtaVersion: 0, hasBackup: fs.existsSync(p.prevHtml) };
    const m = JSON.parse(fs.readFileSync(p.metaFile, 'utf8'));
    const bundledVer = getBundledMajorVer();
    if (bundledVer >= (Number(m.version) || 0)) {
      try { fs.unlinkSync(p.liveHtml); } catch (e) {}
      try { fs.unlinkSync(p.metaFile); } catch (e) {}
      return { activeOtaVersion: 0, hasBackup: false };
    }
    return { activeOtaVersion: Number(m.version) || 0, hasBackup: fs.existsSync(p.prevHtml) };
  } catch (e) { return { activeOtaVersion: 0, hasBackup: false }; }
}

function downloadHttpsBuffer(urlStr, redirects) {
  return new Promise((resolve, reject) => {
    const hops = Number(redirects) || 0;
    if (hops > 3) return reject(new Error('Too many redirects'));
    if (!/^https:\/\/raw\.githubusercontent\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/www\/index\.html(?:\?.*)?$/i.test(urlStr)) {
      return reject(new Error('403 Forbidden: مصدر التحديث غير مصرح به.'));
    }
    const req = https.get(urlStr, { headers: { 'User-Agent': 'WingetExpenses-Desktop-OTA/50' } }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        return downloadHttpsBuffer(res.headers.location, hops + 1).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('HTTP ' + res.statusCode));
      }
      const chunks = [];
      let total = 0;
      res.on('data', chunk => {
        total += chunk.length;
        if (total > 15 * 1024 * 1024) {
          req.destroy();
          reject(new Error('حجم ملف التحديث يتجاوز الحد الآمن (15 MB).'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.setTimeout(25000, () => { req.destroy(); reject(new Error('انتهت مهلة تحميل التحديث.')); });
    req.on('error', reject);
  });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', ch => {
      raw += ch;
      if (raw.length > 65536) { req.destroy(); reject(new Error('Payload too large')); }
    });
    req.on('end', () => {
      try { resolve(JSON.parse(raw || '{}')); } catch (e) { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

function startLocalStaticServer(wwwDir) {
  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const sendJson = (code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(obj));
      };

      try {
        const reqPath = (req.url || '/').split('?')[0];

        if (req.method === 'POST' && reqPath.startsWith('/__ota/')) {
          const origin = String(req.headers.origin || '');
          if (origin && !origin.startsWith('http://127.0.0.1:')) return sendJson(403, { ok: false, error: 'Forbidden origin' });
          const ota = getOtaPaths();
          fs.mkdirSync(ota.root, { recursive: true });

          if (reqPath === '/__ota/status') {
            const st = readOtaMeta();
            return sendJson(200, { ok: true, platform: 'windows', activeOtaVersion: st.activeOtaVersion, hasBackup: st.hasBackup });
          }

          if (reqPath === '/__ota/apply') {
            const body = await readJsonBody(req);
            const htmlUrl = String(body.htmlUrl || '').trim();
            const expectedSha = String(body.expectedSha256 || '').trim().toLowerCase();
            const targetVer = Number(body.version) || 0;
            if (!htmlUrl || !/^[a-f0-9]{64}$/.test(expectedSha) || targetVer <= 0) {
              return sendJson(400, { ok: false, error: 'بيانات التحديث أو بصمة SHA-256 غير صالحة.' });
            }
            const buf = await downloadHttpsBuffer(htmlUrl, 0);
            const actualSha = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
            if (actualSha !== expectedSha) {
              return sendJson(400, { ok: false, error: '🛡️ فشل التحقق الأمني: بصمة SHA-256 غير متطابقة — تم إلغاء التحديث لحمايتك.' });
            }
            const htmlTxt = buf.toString('utf8');
            if (!htmlTxt.includes('<title>Winget Expenses</title>') || !htmlTxt.includes('</html>')) {
              return sendJson(400, { ok: false, error: 'ملف التحديث غير مكتمل أو تالف.' });
            }
            if (fs.existsSync(ota.liveHtml)) {
              try { fs.copyFileSync(ota.liveHtml, ota.prevHtml); } catch (e) {}
            }
            const tmpFile = ota.liveHtml + '.tmp';
            fs.writeFileSync(tmpFile, buf);
            fs.renameSync(tmpFile, ota.liveHtml);
            fs.writeFileSync(ota.metaFile, JSON.stringify({ version: targetVer, sha256: actualSha, updatedAt: new Date().toISOString() }, null, 2));
            return sendJson(200, { ok: true, version: targetVer });
          }

          if (reqPath === '/__ota/rollback') {
            if (fs.existsSync(ota.prevHtml)) {
              fs.renameSync(ota.prevHtml, ota.liveHtml);
              return sendJson(200, { ok: true, mode: 'previous_ota' });
            }
            if (fs.existsSync(ota.liveHtml)) fs.unlinkSync(ota.liveHtml);
            if (fs.existsSync(ota.metaFile)) fs.unlinkSync(ota.metaFile);
            return sendJson(200, { ok: true, mode: 'bundled_default' });
          }

          return sendJson(404, { ok: false, error: 'Unknown OTA route' });
        }

        let rel = decodeURIComponent(reqPath === '/' ? '/index.html' : reqPath);
        rel = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
        const resolvedBase = path.resolve(wwwDir);
        let filePath = path.resolve(resolvedBase, rel.replace(/^[/\\]+/, ''));

        if (rel === '/index.html' || rel === '\\index.html' || rel === 'index.html') {
          const meta = readOtaMeta();
          const ota = getOtaPaths();
          if (meta.activeOtaVersion > 0 && fs.existsSync(ota.liveHtml)) {
            filePath = ota.liveHtml;
          }
        } else if (!(filePath === resolvedBase || filePath.startsWith(resolvedBase + path.sep))) {
          res.writeHead(404);
          return res.end('Not found');
        }

        if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
          res.writeHead(404);
          return res.end('Not found');
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': 'no-cache',
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
          'Referrer-Policy': 'no-referrer'
        });
        fs.createReadStream(filePath).pipe(res);
      } catch (err) {
        res.writeHead(500);
        res.end('Internal Error: ' + (err && err.message ? err.message : ''));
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
