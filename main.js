// AleievPlay Multichat — главный процесс Electron.
// Окно приложения + локальный HTTP-сервер для оверлея OBS, окна чтения чата
// и телефона (порт 8090).
//
// v0.2.0: сервер слушает 0.0.0.0, поэтому телефон в той же Wi-Fi сети
// открывает страницы управления и камеры по LAN-IP ПК. Камера телефона
// идёт в приложение и в OBS по WebRTC; сигнализация — WebSocket на том же
// порту (/ws), код комнаты (4 цифры) показывается в приложении.
//
// Оверлей и окно чтения чата берут данные с /api/state (опрос раз в секунду),
// поэтому OBS ничего не знает о Twitch/TikTok/YouTube — всё подключение
// живёт только в приложении.
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const os = require('os');
const crypto = require('crypto');
const WebSocket = require('ws');
const { TikTokPageCapture } = require('./src/main/tiktok-capture');

const OVERLAY_PORT = 8090;

let mainWindow = null;
let readerWindow = null;

// --- LAN-IP ПК и код комнаты для телефона (генерируется при запуске) ---
// v0.3.0: возвращаем ВСЕ локальные IPv4, а не только первый. В v0.2.0
// брался первый попавшийся адрес, и он мог оказаться не Wi-Fi, а VPN
// или виртуальным адаптером — тогда телефон не открывал страницу.
function lanIps() {
  const out = [];
  const ifs = os.networkInterfaces();
  for (const name of Object.keys(ifs)) {
    for (const a of ifs[name] || []) {
      if (a.family === 'IPv4' && !a.internal && !out.includes(a.address)) out.push(a.address);
    }
  }
  return out;
}
function lanIp() { const ips = lanIps(); return ips.length ? ips[0] : null; }
const PHONE_CODE = String(crypto.randomInt(1000, 10000)); // 4 цифры, новый при каждом запуске
let lanAddress = lanIp();
function phoneUrls(host) {
  const h = host || lanAddress || 'localhost';
  const base = `http://${h}:${OVERLAY_PORT}`;
  return {
    phone: `${base}/phone.html?code=${PHONE_CODE}`,
    camera: `${base}/cam.html?code=${PHONE_CODE}`,
    viewer: `${base}/cam-viewer.html?code=${PHONE_CODE}`,
    reader: `${base}/reader.html`,
    overlay: `${base}/overlay.html`,
  };
}

// --- Состояние, которое видит оверлей и окно чтения чата ---
const overlayState = {
  updatedAt: Date.now(),
  theme: 'dark',
  messages: [], // {platform, user, text, color, time, kind: 'chat'|'alert'}
  alerts: [],   // {platform, type, user, text, time}
  notifications: [], // {platform, kind, user, text, time, id} — единая лента уведомлений (SSN-стиль)
  notifyOverlay: false, // показывать ли последнее уведомление тостом на оверлее
  poll: null,   // {question, options:[{text, votes}], active, endsAt}
  roulette: null, // {entries:[], winner, spinning}
  layout: null, // {horizontal:{chat:{x,y,w,h},...}, vertical:{...}} — задаётся из приложения
  viewers: { twitch: 0, tiktok: 0, youtube: 0, youtubeVertical: 0 },
  status: { twitch: 'off', tiktok: 'off', youtube: 'off', youtubeVertical: 'off' },
  goal: null, // {kind:'followers'|'subs'|'donations', label, target, current, start}
  queue: [], // [{name, platform, at}] — очередь желающих поиграть
  moments: [], // [{at, streamTime, note}] — лучшие моменты для клипов
  pinned: null, // {platform, user, text, time} — закреплённое сообщение
  stats: { startedAt: null, messages: 0 }, // таймер стрима и счётчик сообщений
  phoneActions: [], // действия с телефона: {id, type, ...} — забирает renderer и выполняет
  phone: { code: PHONE_CODE, lanIp: lanAddress, ips: lanIps(), urls: phoneUrls(), camera: { connected: false, phoneConnected: false, viewerConnected: false } },
};

// --- Камера телефона: состояние WebRTC-сессии (сигнализация) ---
const camSession = { phone: null, viewer: null, connected: false, startedAt: null };
function camStatus() {
  return {
    code: PHONE_CODE,
    phoneConnected: !!camSession.phone,
    viewerConnected: !!camSession.viewer,
    connected: camSession.connected,
    startedAt: camSession.startedAt,
  };
}
function refreshCamState() {
  camSession.connected = !!(camSession.phone && camSession.viewer);
  overlayState.phone.camera = { connected: camSession.connected, phoneConnected: !!camSession.phone, viewerConnected: !!camSession.viewer };
  overlayState.updatedAt = Date.now();
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('cam-status', camStatus());
}

// --- Настройки (локальный JSON, никакого облака) ---
function settingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}
function loadSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
  } catch (_) {
    return null;
  }
}
function saveSettings(settings) {
  try {
    fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
    fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2), 'utf8');
    return true;
  } catch (e) {
    console.error('saveSettings failed', e);
    return false;
  }
}

// --- Локальный сервер: оверлей, окно чтения, телефон, API состояния ---
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
function serveOverlayFile(res, file) {
  const full = path.join(__dirname, 'src', 'overlay', file);
  if (!full.startsWith(path.join(__dirname, 'src', 'overlay'))) { res.writeHead(403); return res.end(); }
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found: ' + file); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Access-Control-Allow-Origin': '*' });
    res.end(data);
  });
}
function readJsonBody(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 200000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(body || '{}')); } catch (_) { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${OVERLAY_PORT}`);
  if (url.pathname === '/api/state') {
    overlayState.updatedAt = Date.now();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    return res.end(JSON.stringify(overlayState));
  }
  if (url.pathname === '/api/phone-info') {
    lanAddress = lanIp();
    const ips = lanIps();
    overlayState.phone.lanIp = lanAddress;
    overlayState.phone.ips = ips;
    overlayState.phone.urls = phoneUrls();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    return res.end(JSON.stringify({ code: PHONE_CODE, lanIp: lanAddress, ips, port: OVERLAY_PORT, urls: phoneUrls(), camera: camStatus() }));
  }
  // Самопроверка для телефона: страница открывается — значит, порт и сеть в порядке.
  // Если телефон не открывает /api/ping, дело в Wi-Fi или в брандмауэре Windows.
  if (url.pathname === '/api/ping') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    return res.end(JSON.stringify({ ok: true, app: 'AleievPlay Multichat', time: Date.now() }));
  }
  if (url.pathname === '/api/cam/status') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    return res.end(JSON.stringify(camStatus()));
  }
  // Действия с телефона (голосование/рулетка) — renderer забирает и выполняет.
  if (url.pathname === '/api/phone-action' && req.method === 'POST') {
    const body = await readJsonBody(req);
    if (!body || typeof body.type !== 'string') { res.writeHead(400); return res.end('bad action'); }
    const action = Object.assign({ id: Date.now() + '-' + Math.floor(Math.random() * 1e6), at: Date.now() }, body);
    overlayState.phoneActions.push(action);
    overlayState.phoneActions = overlayState.phoneActions.slice(-20);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    return res.end(JSON.stringify({ ok: true, id: action.id }));
  }
  if (url.pathname === '/api/phone-action/ack' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const ids = new Set(Array.isArray(body.ids) ? body.ids : []);
    overlayState.phoneActions = overlayState.phoneActions.filter((a) => !ids.has(a.id));
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    return res.end(JSON.stringify({ ok: true }));
  }
  if (url.pathname === '/' || url.pathname === '/overlay.html') return serveOverlayFile(res, 'overlay.html');
  if (url.pathname === '/overlay.js') return serveOverlayFile(res, 'overlay.js');
  if (url.pathname === '/reader.html') return serveOverlayFile(res, 'reader.html');
  if (url.pathname === '/phone.html') return serveOverlayFile(res, 'phone.html');
  if (url.pathname === '/cam.html') return serveOverlayFile(res, 'cam.html');
  if (url.pathname === '/cam-viewer.html') return serveOverlayFile(res, 'cam-viewer.html');
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

// --- WebSocket-сигнализация камеры: /ws?role=phone|viewer&code=1234 ---
// Телефон и страница просмотра обмениваются offer/answer/ICE-кандидатами
// через этот сервер; видео по WebRTC идёт напрямую телефон ↔ ПК (локальная сеть).
const wss = new WebSocket.Server({ server, path: '/ws' });
wss.on('connection', (ws, req) => {
  const url = new URL(req.url, `http://localhost:${OVERLAY_PORT}`);
  const role = url.searchParams.get('role');
  const code = url.searchParams.get('code');
  if ((role !== 'phone' && role !== 'viewer') || code !== PHONE_CODE) {
    ws.close(4401, 'bad role or code');
    return;
  }
  // Один телефон и один просмотр на комнату; новый вытесняет старый.
  if (camSession[role]) { try { camSession[role].close(4409, 'replaced'); } catch (_) {} }
  camSession[role] = ws;
  if (role === 'phone' && !camSession.startedAt) camSession.startedAt = Date.now();
  refreshCamState();
  ws.send(JSON.stringify({ type: 'hello', role, code, camera: camStatus() }));
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (_) { return; }
    if (!msg || typeof msg.type !== 'string') return;
    const other = role === 'phone' ? camSession.viewer : camSession.phone;
    if (other && other.readyState === WebSocket.OPEN) other.send(JSON.stringify(msg));
    if (msg.type === 'bye') { try { ws.close(); } catch (_) {} }
  });
  ws.on('close', () => {
    if (camSession[role] === ws) camSession[role] = null;
    if (!camSession.phone) camSession.startedAt = null;
    refreshCamState();
  });
  ws.on('error', () => {});
});

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: 'AleievPlay Multichat',
    backgroundColor: '#0f1115',
    webPreferences: {
      // v1: локальное десктопное приложение, renderer напрямую использует
      // tmi.js и tiktok-live-connector. В сеть ходит только к Twitch/TikTok/
      // YouTube и к локальному серверу оверлея. Не открывайте в нём чужие сайты.
      nodeIntegration: true,
      contextIsolation: false,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  mainWindow.loadFile(path.join(__dirname, 'src', 'renderer', 'index.html'));
  mainWindow.on('closed', () => { mainWindow = null; });
}

function createReaderWindow() {
  if (readerWindow) { readerWindow.focus(); return; }
  readerWindow = new BrowserWindow({
    width: 520,
    height: 800,
    title: 'Чат — чтение | AleievPlay',
    backgroundColor: '#0f1115',
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  });
  readerWindow.loadURL(`http://localhost:${OVERLAY_PORT}/reader.html`);
  readerWindow.on('closed', () => { readerWindow = null; });
}

// --- TikTok: захват чата со страницы (по мотивам Social Stream Ninja) ---
// Скрытое окно открывает tiktok.com/@ник/live, скрипт захвата читает
// чат из DOM страницы — без ключа и подписи. События и статус уходят
// в главное окно приложения.
const tiktokCapture = new TikTokPageCapture({
  onEvent: (evt) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('tiktok-page-event', evt); },
  onStatus: (s) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('tiktok-page-status', s); },
});
ipcMain.handle('tiktok-capture-start', (_e, nick) => tiktokCapture.start(nick));
ipcMain.handle('tiktok-capture-stop', () => { tiktokCapture.stop(); return true; });

ipcMain.handle('settings-load', () => loadSettings());
ipcMain.handle('settings-save', (_e, settings) => saveSettings(settings));
ipcMain.handle('overlay-url', (_e, orientation) => {
  const o = orientation === 'vertical' ? 'vertical' : 'horizontal';
  return `http://localhost:${OVERLAY_PORT}/overlay.html?orientation=${o}`;
});
ipcMain.handle('phone-info', () => {
  lanAddress = lanIp();
  const ips = lanIps();
  overlayState.phone.lanIp = lanAddress;
  overlayState.phone.ips = ips;
  overlayState.phone.urls = phoneUrls();
  return { code: PHONE_CODE, lanIp: lanAddress, ips, port: OVERLAY_PORT, urls: phoneUrls(), camera: camStatus() };
});
ipcMain.handle('overlay-state-get', () => overlayState);
ipcMain.on('overlay-state-push', (_e, patch) => {
  // Renderer присылает сообщения/алерты/опрос/рулетку/раскладку/зрителей.
  if (!patch || typeof patch !== 'object') return;
  for (const key of ['messages', 'alerts', 'notifications', 'notifyOverlay', 'poll', 'roulette', 'layout', 'viewers', 'status', 'theme', 'goal', 'queue', 'moments', 'pinned', 'stats']) {
    if (patch[key] !== undefined) overlayState[key] = patch[key];
  }
  overlayState.updatedAt = Date.now();
});
ipcMain.on('open-reader', () => createReaderWindow());
ipcMain.on('open-external', (_e, url) => { if (typeof url === 'string' && /^https:\/\//.test(url)) shell.openExternal(url); });

app.whenReady().then(() => {
  // 0.0.0.0 — чтобы телефон в той же Wi-Fi сети мог открыть страницы.
  // Это только локальная сеть: из интернета к серверу доступа нет, пока
  // роутер сам не пробросит порт (мы этого не делаем).
  server.listen(OVERLAY_PORT, '0.0.0.0', () => {
    lanAddress = lanIp();
    overlayState.phone.lanIp = lanAddress;
    overlayState.phone.urls = phoneUrls();
    console.log(`Overlay server: http://localhost:${OVERLAY_PORT}/overlay.html`);
    console.log(`Phone: ${phoneUrls().phone} (код комнаты ${PHONE_CODE})`);
  });
  createMainWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createMainWindow(); });
});

app.on('window-all-closed', () => {
  tiktokCapture.stop();
  server.close();
  if (process.platform !== 'darwin') app.quit();
});
