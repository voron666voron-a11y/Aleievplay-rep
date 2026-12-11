// TikTok через захват страницы — главный процесс Electron.
//
// Вместо WebSocket-коннектора (tiktok-live-connector, сервер подписи
// EulerStream, с 2026 года требует ключ) чат TikTok читается так же,
// как это делает Social Stream Ninja: скрытое окно Chromium открывает
// живую страницу https://www.tiktok.com/@ник/live, а туда инжектится
// скрипт захвата (src/main/tiktok-page-capture.js, по мотивам SSN,
// GPL-3.0). Никакого ключа, подписи и API: чат берётся из самой
// страницы — MutationObserver, строки [data-e2e="chat-message"],
// заходы [data-e2e="enter-message"], подарки, счётчик зрителей.
//
// Скрипт сообщает о событиях через console.log с префиксом
// __ALEIEV_TIKTOK__ — их ловит 'console-message' окна. Статус
// (live / not-live / captcha / login / error) опрашивается из
// главного процесса раз в 5 секунд вызовом
// window.__aleievTikTokStatus(): таймеры внутри скрытого окна
// Chromium может троттлить, а вызовы снаружи — нет.
//
// Запасной путь — коннектор tiktok-live-connector с ключом EulerStream
// — живёт в renderer (app.js) и включается только если захват страницы
// не сработал, а ключ в настройках есть.
'use strict';

const { BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const CAPTURE_SCRIPT = path.join(__dirname, 'tiktok-page-capture.js');
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const EVENT_PREFIX = '__ALEIEV_TIKTOK__';
const STATUS_PREFIX = '__ALEIEV_TIKTOK_STATUS__';

class TikTokPageCapture {
  constructor(handlers) {
    this.onEvent = (handlers && handlers.onEvent) || (() => {});
    this.onStatus = (handlers && handlers.onStatus) || (() => {});
    this.win = null;
    this.nick = null;
    this.script = null;
    this.statusTimer = null;
    this.lastStatus = null;
  }

  loadScript() {
    if (this.script === null) {
      try { this.script = fs.readFileSync(CAPTURE_SCRIPT, 'utf8'); }
      catch (e) { this.script = ''; }
    }
    return this.script;
  }

  report(status) {
    if (!status || typeof status !== 'object') return;
    // Сообщаем в приложение только при смене состояния или числа зрителей.
    const key = status.state + '|' + (status.viewers === null || status.viewers === undefined ? '' : status.viewers);
    if (key !== this.lastStatus) {
      this.lastStatus = key;
      this.onStatus(status);
    }
  }

  async inject() {
    if (!this.win || this.win.isDestroyed()) return;
    try {
      await this.win.webContents.executeJavaScript(this.loadScript());
    } catch (_) { /* страница ещё не готова — повторит таймер */ }
  }

  async pollStatus() {
    if (!this.win || this.win.isDestroyed()) return;
    try {
      const s = await this.win.webContents.executeJavaScript(
        '(window.__aleievTikTokStatus ? window.__aleievTikTokStatus() : {state:"loading"})'
      );
      if (s && s.state) this.report(s);
    } catch (_) { /* окно закрывается */ }
  }

  start(nick) {
    const clean = String(nick || '').replace(/^@/, '').trim();
    if (!clean) { this.report({ state: 'error', message: 'не указан ник TikTok' }); return false; }
    this.stop();
    this.nick = clean;
    this.lastStatus = null;
    this.report({ state: 'loading' });
    this.win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 800,
      backgroundColor: '#000000',
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: false,
        autoplayPolicy: 'no-user-gesture-required',
      },
    });
    const wc = this.win.webContents;
    wc.setUserAgent(DESKTOP_UA);
    wc.on('console-message', (_e, _level, message) => {
      if (typeof message !== 'string') return;
      if (message.startsWith(EVENT_PREFIX)) {
        try { this.onEvent(JSON.parse(message.slice(EVENT_PREFIX.length))); } catch (_) {}
      } else if (message.startsWith(STATUS_PREFIX)) {
        try { this.report(JSON.parse(message.slice(STATUS_PREFIX.length))); } catch (_) {}
      }
    });
    wc.on('did-finish-load', () => { setTimeout(() => this.inject(), 800); });
    wc.on('did-navigate-in-page', () => { setTimeout(() => this.inject(), 800); });
    wc.on('did-fail-load', (_e, code, desc) => {
      this.report({ state: 'error', message: 'страница TikTok не открылась: ' + desc + ' (' + code + ')' });
    });
    this.win.on('closed', () => { this.win = null; });
    wc.loadURL('https://www.tiktok.com/@' + encodeURIComponent(clean) + '/live');
    this.statusTimer = setInterval(() => this.pollStatus(), 5000);
    return true;
  }

  stop() {
    if (this.statusTimer) { clearInterval(this.statusTimer); this.statusTimer = null; }
    if (this.win && !this.win.isDestroyed()) {
      try { this.win.destroy(); } catch (_) {}
    }
    this.win = null;
    this.nick = null;
  }
}

module.exports = { TikTokPageCapture };
