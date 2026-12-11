// AleievPlay Multichat — renderer v0.3.0.
// Подключения: Twitch — tmi.js (чтение публичного чата, ключ не нужен),
// TikTok — захват чата со страницы tiktok.com/@ник/live (как в SSN,
// без ключа; см. src/main/tiktok-page-capture.js). Запасной путь —
// tiktok-live-connector с ключом EulerStream (см. README),
// YouTube — БЕЗ API key: готовый пакет `youtube-chat`, LiveChat по
// videoId (проверено вживую 2026-12-11). Ввод (ID/ссылка) разбирает
// youtube-live.js. Всё состояние для оверлея/окна чтения уходит
// в main через overlay-state-push.
//
// Честно про упрощения v0.2.0 (см. README):
// - Модерация локальная: удаление/таймаут действуют только в этом чате и на
//   оверлее, настоящий бан на площадке требует OAuth твоего аккаунта.
// - Автоответы на команды показываются в чате как системные сообщения —
//   отправка ответов в чат от твоего имени тоже требует OAuth.
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const ipc = (window.require && window.require('electron')) ? window.require('electron').ipcRenderer : null;
  const bridge = window.aleievplay || null;
  function pushState(patch) {
    if (ipc) ipc.send('overlay-state-push', patch);
    else if (bridge) bridge.pushState(patch);
  }
  function localBase() { return 'http://localhost:8090'; }

  // ---------- Настройки ----------
  const DEFAULTS = {
    twitch: 'aleievplay', tiktok: 'aleievplay',
    tiktokApiKey: '', // бесплатный ключ EulerStream (eulerstream.com) — без него TikTok-чат может не подключаться (401). Хранится только локально.
    ytVideo: '', ytvVideo: '', // ID эфира или ссылка на эфир / на live канала — API key НЕ нужен
    theme: 'dark', fontSize: 16,
    colorTwitch: '#8a7cff', colorTiktok: '#e8eaf0', colorYoutube: '#e8eaf0',
    badges: true, timestamps: false,
    alertVolume: 70, alertSound: true, tts: false, translate: true,
    notifyAllMessages: true, notifyLikes: true, notifyOverlay: false,
    showExtras: false, // раздел «Дополнительно» (голосования, рулетка, телефон, цель, команды) выключен по умолчанию
    spamFilter: true, welcome: true, mods: [],
    goal: { kind: 'followers', target: 10, start: 0, current: 0 },
    commands: {
      socials: 'Мои соцсети: YouTube — youtube.com/@AleievPlay, Twitch — twitch.tv/aleievplay, TikTok — tiktok.com/@aleievplay, Telegram — t.me/AleievPlay',
      discord: 'Наш Discord: discord.gg/jjRf5entSd — заходи, там анонсы стримов и кооп.',
      donate: 'Поддержать стрим: DonationAlerts — donationalerts.com/r/stasaleiev, Boosty — boosty.to/stasaleiev. Спасибо!',
      custom: '',
    },
    layout: {
      horizontal: { chat: { x: 20, y: 300, w: 420, h: 700 }, alerts: { x: 1480, y: 20, w: 420, h: 180 }, poll: { x: 660, y: 20, w: 600, h: 220 }, roulette: { x: 660, y: 260, w: 600, h: 220 }, goal: { x: 660, y: 500, w: 600, h: 110 } },
      vertical: { chat: { x: 20, y: 900, w: 1040, h: 900 }, alerts: { x: 20, y: 20, w: 1040, h: 200 }, poll: { x: 20, y: 240, w: 1040, h: 260 }, roulette: { x: 20, y: 520, w: 1040, h: 260 }, goal: { x: 20, y: 800, w: 1040, h: 90 } },
    },
  };
  let settings = JSON.parse(JSON.stringify(DEFAULTS));
  try {
    const saved = JSON.parse(localStorage.getItem('aleievplay-settings') || 'null');
    if (saved) {
      settings = Object.assign({}, DEFAULTS, saved);
      settings.layout = Object.assign({}, DEFAULTS.layout, saved.layout || {});
      settings.goal = Object.assign({}, DEFAULTS.goal, saved.goal || {});
      settings.commands = Object.assign({}, DEFAULTS.commands, saved.commands || {});
    }
  } catch (_) { /* пустые настройки — нормально */ }

  function saveSettings() {
    localStorage.setItem('aleievplay-settings', JSON.stringify(settings));
    if (ipc) ipc.invoke('settings-save', settings);
    else if (bridge) bridge.saveSettings(settings);
    pushState({ theme: settings.theme, layout: settings.layout });
  }
  function applyTheme() {
    document.body.dataset.theme = settings.theme;
    document.documentElement.style.setProperty('--font-size', settings.fontSize + 'px');
  }

  // ---------- Общее состояние чата ----------
  const messages = []; // {platform,user,text,color,time,kind,id}
  const alerts = [];   // {platform,type,user,text,time}
  // Уведомления (как в Social Stream Ninja): единая лента, куда падают
  // КАЖДОЕ сообщение чата (если включено), лайки и все алерты.
  const notifications = []; // {platform,kind,user,text,time,id}
  let notifId = 0;
  function addNotification(platform, kind, user, text) {
    notifications.push({ platform, kind, user, text, time: timeNow(), id: ++notifId });
    if (notifications.length > 100) notifications.splice(0, notifications.length - 100);
    renderNotifications(); syncOverlay();
  }
  function renderNotifications() {
    const el = $('#notifications');
    if (!el) return;
    const KIND_LABEL = { message: '💬', like: '❤️', alert: '🔔', join: '👋', follow: '➕', gift: '🎁', donation: '💰', member: '⭐', sub: '⭐' };
    el.innerHTML = notifications.slice(-100).reverse().map((n) =>
      `<div class="notif ${esc(n.kind)}"><span class="badge ${esc(n.platform)}">${esc(PLATFORM_LABEL[n.platform] || n.platform)}</span><span class="notif-icon">${KIND_LABEL[n.kind] || '🔔'}</span><span class="nick">${esc(n.user)}</span><span class="notif-text">${esc(n.text)}</span><span class="time">${esc(n.time)}</span></div>`).join('')
      || '<p class="hint">Пока пусто — уведомления появятся, когда пойдёт чат.</p>';
  }
  const viewers = { twitch: 0, tiktok: 0, youtube: 0, youtubeVertical: 0 };
  const status = { twitch: 'off', tiktok: 'off', youtube: 'off', youtubeVertical: 'off' };
  let poll = null;
  let roulette = { entries: [], winner: null, spinning: false };
  let goal = Object.assign({}, settings.goal);
  let queue = []; // {name, platform, at}
  let moments = []; // {at, streamTime, note}
  let pinned = null; // {platform,user,text,time}
  let stats = { startedAt: null, messages: 0 };
  const chatters = new Set();
  const timedOut = new Map(); // userLower -> until timestamp (локальный таймаут)
  const seenCount = new Map(); // userLower -> сообщений (для спама)
  let msgId = 0;
  const PLATFORM_LABEL = { twitch: 'Twitch', tiktok: 'TikTok', youtube: 'YouTube', youtubeVertical: 'Shorts' };
  const GOAL_LABEL = { followers: 'Фолловеры за стрим', subs: 'Подписки за стрим', donations: 'Донаты за стрим' };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function timeNow() { return new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }); }
  function streamTime() {
    if (!stats.startedAt) return '00:00';
    const s = Math.floor((Date.now() - stats.startedAt) / 1000);
    const h = String(Math.floor(s / 3600)).padStart(2, '0'), m = String(Math.floor((s % 3600) / 60)).padStart(2, '0'), sec = String(s % 60).padStart(2, '0');
    return h === '00' ? m + ':' + sec : h + ':' + m + ':' + sec;
  }
  function isMod(user) { return settings.mods.map((m) => m.toLowerCase()).includes(String(user || '').toLowerCase()); }
  function isSpam(platform, user, text) {
    if (!settings.spamFilter) return false;
    const t = text.trim();
    if (!t) return false;
    const letters = t.replace(/[^A-Za-zА-Яа-яЁё]/g, '');
    const caps = letters.replace(/[^A-ZА-ЯЁ]/g, '').length;
    if (letters.length > 8 && caps / letters.length > 0.7) return true; // капс
    if (/(.)\1{5,}/.test(t)) return true; // аааааа / !!!!!!
    const key = platform + ':' + String(user).toLowerCase() + ':' + t.toLowerCase();
    const n = (seenCount.get(key) || 0) + 1;
    seenCount.set(key, n);
    if (n >= 3) return true; // одно и то же сообщение 3+ раза
    return false;
  }
  function visiblePlatforms() {
    const out = {};
    $$('#filters input[data-platform]').forEach((c) => { out[c.dataset.platform] = c.checked; });
    return out;
  }
  function renderChat() {
    const box = $('#chat');
    const vis = visiblePlatforms();
    const hideSpam = $('#filter-spam').checked;
    box.innerHTML = messages.filter((m) => {
      if (vis[m.platform] === false) return false;
      if (hideSpam && m.text.trim().startsWith('!')) return false;
      if (m.user && timedOut.has(String(m.user).toLowerCase()) && timedOut.get(String(m.user).toLowerCase()) > Date.now()) return false;
      return true;
    }).slice(-300).map((m) => {
      const nickColor = m.color || (m.platform === 'twitch' ? settings.colorTwitch : m.platform === 'tiktok' ? settings.colorTiktok : settings.colorYoutube);
      const badge = settings.badges ? `<span class="badge ${esc(m.platform)}">${esc(PLATFORM_LABEL[m.platform] || m.platform)}</span>` : '';
      const time = settings.timestamps ? `<span class="time">${esc(m.time)}</span>` : '';
      const modCls = isMod(m.user) ? ' mod' : '';
      const actions = m.kind === 'chat'
        ? `<span class="msg-actions"><button data-act="translate" data-id="${m.id}" title="Перевести на русский">🌐</button><button data-act="pin" data-id="${m.id}" title="Закрепить">📌</button><button data-act="timeout" data-id="${m.id}" title="Таймаут 10 мин (локально)">⏱</button><button data-act="del" data-id="${m.id}" title="Удалить сообщение">✕</button></span>` : '';
      return `<div class="msg ${m.kind === 'alert' ? 'alert-msg' : ''} ${m.kind === 'sys' ? 'sys-msg' : ''}">${actions}${time}${badge}<span class="nick${modCls}" style="color:${esc(nickColor)}">${esc(m.user)}</span>: <span>${esc(m.text)}</span></div>`;
    }).join('');
    box.scrollTop = box.scrollHeight;
  }
  function renderAlerts() {
    $('#alerts').innerHTML = alerts.slice(-50).reverse().map((a) =>
      `<div class="alert"><span class="badge ${esc(a.platform)}">${esc(PLATFORM_LABEL[a.platform] || a.platform)}</span> <span class="who">${esc(a.user)}</span> — ${esc(a.text)}<div class="meta">${esc(a.type)} • ${esc(a.time)}</div></div>`).join('') || '<p class="hint">Пока тихо. Алерты появятся, когда кто-то подпишется, задонатит или поставит лайк.</p>';
  }
  function renderViewers() {
    $('#v-twitch').textContent = viewers.twitch || '—';
    $('#v-tiktok').textContent = viewers.tiktok || '—';
    $('#v-youtube').textContent = viewers.youtube || '—';
    $('#v-youtube-v').textContent = viewers.youtubeVertical || '—';
  }
  function renderGoal() {
    const box = $('#goal-box');
    if (!goal || !goal.target) { box.innerHTML = '<p class="hint">Цель не задана — задай её в «Настройках».</p>'; return; }
    const cur = goal.start + goal.current;
    const pct = Math.min(100, Math.round((cur / goal.target) * 100));
    box.innerHTML = `<div class="hint">${esc(GOAL_LABEL[goal.kind] || 'Цель')}</div><div class="goal-num">${cur} / ${goal.target}</div><div class="goal-bar"><i style="width:${pct}%"></i></div><div class="hint">${pct}% — осталось ${Math.max(0, goal.target - cur)}</div>`;
  }
  function renderQueue() {
    $('#queue-list').innerHTML = queue.map((q, i) =>
      `<div class="q-row"><span>${i + 1}. ${esc(q.name)} <small style="color:var(--muted)">(${esc(PLATFORM_LABEL[q.platform] || q.platform)})</small></span><span><button data-q="${i}" title="Убрать">✕</button></span></div>`).join('') || '<p class="hint">Очередь пуста. Команда для зрителей: !игра</p>';
  }
  function renderMoments() {
    $('#moments-list').innerHTML = moments.slice().reverse().map((m) =>
      `<div class="m-row"><span>⭐ ${esc(m.streamTime)} — ${esc(m.note || 'момент')}</span><span>${esc(m.at)}</span></div>`).join('') || '<p class="hint">Пока нет моментов.</p>';
  }
  function renderPinned() {
    const bar = $('#pinned-bar');
    if (!pinned) { bar.classList.add('hidden'); bar.innerHTML = ''; return; }
    bar.classList.remove('hidden');
    bar.innerHTML = `📌 <b>${esc(pinned.user)}</b>: ${esc(pinned.text)} <button id="btn-unpin" style="float:right;background:none;border:0;color:var(--muted);cursor:pointer">✕</button>`;
    const b = $('#btn-unpin');
    if (b) b.addEventListener('click', () => { pinned = null; renderPinned(); syncOverlay(); });
  }
  function renderStats() {
    $('#stat-time').textContent = streamTime();
    $('#stat-msgs').textContent = stats.messages;
  }
  function syncOverlay() {
    pushState({ messages: messages.slice(-80), alerts: alerts.slice(-20), notifications: notifications.slice(-30), notifyOverlay: settings.notifyOverlay, poll, roulette, layout: settings.layout, viewers, status, theme: settings.theme, goal, queue, moments, pinned, stats });
  }
  function addMessage(platform, user, text, opts) {
    const m = Object.assign({ platform, user, text, time: timeNow(), kind: 'chat', id: ++msgId }, opts || {});
    // Локальный таймаут: сообщения скрываются
    if (user && timedOut.has(String(user).toLowerCase()) && timedOut.get(String(user).toLowerCase()) > Date.now()) { renderChat(); return; }
    if (isSpam(platform, user, text)) return; // спам не показываем вообще
    messages.push(m);
    stats.messages++;
    // Уведомление на каждое сообщение (как просил Стас) — если включено.
    if (settings.notifyAllMessages && m.kind === 'chat') addNotification(platform, 'message', user, text);
    if (user) {
      const key = String(user).toLowerCase();
      if (settings.welcome && !chatters.has(key) && chatters.size >= 0 && messages.length > 1) {
        // Приветствие — только для новых ников, не для первого сообщения стрима
        if (!chatters.has(key)) messages.push({ platform, user: 'AleievPlay', text: `Привет, ${user}! Добро пожаловать на стрим 👋`, time: timeNow(), kind: 'sys', id: ++msgId });
      }
      chatters.add(user);
    }
    // Команды чата
    const t = text.trim();
    if (/^!игра$/i.test(t)) { addToQueue(user, platform); }
    if (/^!награда\b/i.test(t)) { addAlert(platform, 'reward', user, 'награда: ' + (t.replace(/^!награда\s*/i, '') || 'без описания')); }
    if (poll && poll.active && /^!\d+$/.test(t)) {
      const i = parseInt(t.slice(1), 10) - 1;
      if (poll.options[i]) { poll.options[i].votes++; renderPoll(); }
    }
    if (t.startsWith('!')) {
      const cmd = t.split(/\s+/)[0].toLowerCase();
      const answers = Object.assign({ '!соцсети': settings.commands.socials, '!дискорд': settings.commands.discord, '!донат': settings.commands.donate }, parseCustomCommands(settings.commands.custom));
      if (answers[cmd]) messages.push({ platform, user: 'Автоответ', text: answers[cmd], time: timeNow(), kind: 'sys', id: ++msgId });
    }
    renderChat(); renderStats(); syncOverlay();
  }
  function parseCustomCommands(raw) {
    const out = {};
    String(raw || '').split('\n').forEach((line) => {
      const m = line.trim().match(/^(!\S+)\s*=\s*(.+)$/);
      if (m) out[m[1].toLowerCase()] = m[2];
    });
    return out;
  }
  function addToQueue(name, platform) {
    if (!name) return;
    if (queue.some((q) => q.name.toLowerCase() === String(name).toLowerCase())) return;
    queue.push({ name, platform: platform || 'twitch', at: timeNow() });
    renderQueue(); syncOverlay();
  }
  function addMoment(note) {
    moments.push({ at: timeNow(), streamTime: streamTime(), note: note || 'момент стрима' });
    addAlert('twitch', 'moment', 'AleievPlay', 'Момент отмечен: ' + streamTime() + ' — потом нарезать в клип');
    renderMoments(); syncOverlay();
  }
  function speakAlert(text) {
    if (!settings.tts || !('speechSynthesis' in window)) return;
    try {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'ru-RU'; u.rate = 1;
      window.speechSynthesis.speak(u);
    } catch (_) {}
  }
  function playAlertSound() {
    if (!settings.alertSound) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      const gain = ctx.createGain();
      gain.gain.value = (settings.alertVolume || 70) / 100 * 0.25;
      gain.connect(ctx.destination);
      [660, 880].forEach((f, i) => {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'sine'; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.12);
        g.gain.exponentialRampToValueAtTime((settings.alertVolume || 70) / 100 * 0.25, ctx.currentTime + i * 0.12 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.12 + 0.25);
        o.connect(g); g.connect(ctx.destination);
        o.start(ctx.currentTime + i * 0.12); o.stop(ctx.currentTime + i * 0.12 + 0.3);
      });
    } catch (_) {}
  }
  function addAlert(platform, type, user, text) {
    const a = { platform, type, user, text, time: timeNow() };
    alerts.push(a);
    // Цель стрима растёт от алертов
    if (goal && goal.target) {
      if ((goal.kind === 'followers' && type === 'follow') || (goal.kind === 'subs' && (type === 'sub' || type === 'resub')) || (goal.kind === 'donations' && (type === 'cheer' || type === 'gift'))) {
        goal.current++; renderGoal();
      }
    }
    messages.push({ platform, user: '★ ' + user, text: '— ' + text, time: a.time, kind: 'alert', id: ++msgId });
    // Каждый алерт — и в ленту уведомлений.
    addNotification(platform, type === 'like' ? 'like' : type === 'join' ? 'join' : type === 'follow' ? 'follow' : type === 'gift' ? 'gift' : 'alert', user, text);
    playAlertSound();
    speakAlert(user + ': ' + text);
    renderChat(); renderAlerts(); renderStats(); syncOverlay();
  }
  function setStatus(platform, state, note) {
    status[platform] = state;
    const line = Object.entries(status).map(([p, s]) => `${PLATFORM_LABEL[p]}: ${s === 'on' ? '● подключено' : s === 'error' ? '✕ ошибка' : '○ выкл'}`).join('  •  ');
    $('#status-line').textContent = line + (note ? ' — ' + note : '');
    syncOverlay();
  }

  // ---------- Twitch (tmi.js, без ключа) ----------
  let twitchClient = null;
  function connectTwitch() {
    if (!settings.twitch) { setStatus('twitch', 'off', 'не указан канал'); return; }
    try {
      const tmi = window.require('tmi.js');
      if (twitchClient) { try { twitchClient.disconnect(); } catch (_) {} }
      twitchClient = new tmi.Client({ channels: [settings.twitch] });
      twitchClient.on('message', (_ch, tags, message) => {
        addMessage('twitch', tags['display-name'] || tags.username || 'twitch', message, { color: tags.color || undefined });
      });
      twitchClient.on('cheer', (_ch, tags, message) => addAlert('twitch', 'cheer', tags['display-name'] || tags.username, `донат битами: ${tags.bits} — ${message}`));
      twitchClient.on('subscription', (_ch, _u, method) => addAlert('twitch', 'sub', method && method['display-name'] ? method['display-name'] : 'зритель', 'новая подписка на Twitch'));
      twitchClient.on('resub', (_ch, _u, months) => addAlert('twitch', 'resub', _u, `продлил подписку: ${months} мес.`));
      twitchClient.on('raided', (_ch, username, viewersN) => addAlert('twitch', 'raid', username, `рейд! Привёл ${viewersN} зрителей`));
      twitchClient.connect().then(() => setStatus('twitch', 'on')).catch((e) => setStatus('twitch', 'error', String(e && e.message || e)));
      setInterval(async () => {
        try {
          const r = await fetch(`https://tmi.twitch.tv/group/user/${encodeURIComponent(settings.twitch)}/chatters`);
          const j = await r.json();
          viewers.twitch = j && j.chatter_count ? j.chatter_count : 0; renderViewers(); syncOverlay();
        } catch (_) { /* стрим может быть офлайн */ }
      }, 30000);
    } catch (e) { setStatus('twitch', 'error', 'tmi.js недоступен: ' + e.message); }
  }

  // ---------- TikTok: захват чата со страницы (как в Social Stream Ninja) ----------
  // Основной путь — БЕЗ ключа и БЕЗ подписи: главный процесс открывает
  // скрытое окно с живой страницей tiktok.com/@ник/live, а инжектированный
  // скрипт (src/main/tiktok-page-capture.js, по мотивам SSN, GPL-3.0)
  // читает чат из DOM страницы: MutationObserver, строки
  // [data-e2e="chat-message"], заходы [data-e2e="enter-message"],
  // подарки, счётчик зрителей. События приходят в renderer по IPC
  // 'tiktok-page-event', статус — по 'tiktok-page-status'.
  // Запасной путь — коннектор tiktok-live-connector с ключом EulerStream:
  // включается, только если захват страницы не сработал (капча, стена
  // входа, страница не открывается), а ключ в настройках есть.
  // В tiktok-live-connector 2.5.0 класс называется TikTokLiveConnection
  // (WebcastPushConnection в основном экспорте уже нет), конструктор
  // требует второй аргумент options, а подпись WebSocket идёт через
  // сервер EulerStream — без ключа он отвечает 401.
  let tiktokConn = null;
  let tiktokCaptureFailed = false;
  function stopTikTokCapture() {
    if (ipc) { try { ipc.invoke('tiktok-capture-stop'); } catch (_) {} }
  }
  function handleTikTokPageEvent(evt) {
    if (!evt || typeof evt !== 'object') return;
    if (evt.type === 'chat') addMessage('tiktok', evt.name || 'TikTok', evt.text || '');
    else if (evt.type === 'join') addAlert('tiktok', 'join', evt.name || 'зритель', 'зашёл на стрим');
    else if (evt.type === 'gift') addAlert('tiktok', 'gift', evt.name || 'зритель', 'подарок' + (evt.text ? ': ' + evt.text : ''));
    else if (evt.type === 'like') {
      if (!handleTikTokPageEvent._lastLike || Date.now() - handleTikTokPageEvent._lastLike > 20000) {
        handleTikTokPageEvent._lastLike = Date.now();
        addAlert('tiktok', 'like', evt.name || 'зритель', 'поставил лайк');
      }
    }
    else if (evt.type === 'follow') addAlert('tiktok', 'follow', evt.name || 'зритель', 'подписался в TikTok');
  }
  function handleTikTokPageStatus(s) {
    if (!s || typeof s !== 'object') return;
    if (typeof s.viewers === 'number') { viewers.tiktok = s.viewers; renderViewers(); syncOverlay(); }
    if (s.state === 'live') { tiktokCaptureFailed = false; setStatus('tiktok', 'on'); }
    else if (s.state === 'loading') { setStatus('tiktok', 'off', 'TikTok: открываю страницу эфира…'); }
    else if (s.state === 'not-live') { setStatus('tiktok', 'off', 'TikTok: эфир не идёт — проверь, что ты в эфире'); }
    else if (s.state === 'captcha') {
      setStatus('tiktok', 'error', 'TikTok показал капчу в скрытом окне — открой tiktok.com в обычном браузере и пройди проверку, потом нажми «Подключиться» ещё раз');
      tryConnectorFallback();
    } else if (s.state === 'login') {
      setStatus('tiktok', 'error', 'TikTok просит войти в аккаунт для просмотра эфира');
      tryConnectorFallback();
    } else if (s.state === 'error') {
      setStatus('tiktok', 'error', 'TikTok: ' + (s.message || 'страница эфира не открылась'));
      tryConnectorFallback();
    }
  }
  function tryConnectorFallback() {
    // Запасной путь — только один раз за попытку подключения и только
    // если в настройках есть ключ EulerStream. Без ключа тут делать
    // нечего: анонимно сервер подписи отвечает 401.
    if (tiktokCaptureFailed) return;
    tiktokCaptureFailed = true;
    if (!(settings.tiktokApiKey || '').trim()) return;
    setStatus('tiktok', 'off', 'TikTok: пробую запасной путь через коннектор с ключом EulerStream…');
    connectTikTokConnector();
  }
  function connectTikTokConnector() {
    try {
      const mod = window.require('tiktok-live-connector');
      const Conn = mod.TikTokLiveConnection || mod.WebcastPushConnection || mod.default;
      if (!Conn) throw new Error('в пакете нет TikTokLiveConnection');
      if (tiktokConn) { try { tiktokConn.disconnect(); } catch (_) {} }
      tiktokConn = new Conn(settings.tiktok, {
        processInitialData: false, enableExtendedGiftInfo: true, requestPollingIntervalMs: 2000,
        signApiKey: (settings.tiktokApiKey || '').trim() || undefined,
      });
      tiktokConn.on('chat', (d) => addMessage('tiktok', d.nickname || d.uniqueId, d.comment || ''));
      tiktokConn.on('member', (d) => addAlert('tiktok', 'join', d.nickname || d.uniqueId, 'зашёл на стрим'));
      tiktokConn.on('follow', (d) => addAlert('tiktok', 'follow', d.nickname || d.uniqueId, 'подписался в TikTok'));
      tiktokConn.on('like', (d) => {
        if (!connectTikTokConnector._lastLike || Date.now() - connectTikTokConnector._lastLike > 20000) {
          connectTikTokConnector._lastLike = Date.now();
          addAlert('tiktok', 'like', d.nickname || d.uniqueId, `поставил лайк${d.likeCount ? ' (всего ' + d.likeCount + ')' : ''}`);
        }
      });
      tiktokConn.on('gift', (d) => addAlert('tiktok', 'gift', d.nickname || d.uniqueId, `подарок: ${d.giftName || 'подарок'} ×${d.repeatCount || d.repeatEnd || 1}`));
      tiktokConn.on('roomUser', (d) => { if (typeof d.viewerCount === 'number') { viewers.tiktok = d.viewerCount; renderViewers(); syncOverlay(); } });
      tiktokConn.on('disconnected', () => setStatus('tiktok', 'off', 'отключено TikTok'));
      tiktokConn.connect().then(() => setStatus('tiktok', 'on')).catch((e) => setStatus('tiktok', 'error', 'TikTok: ' + String(e && e.message || e) + ' — проверь ник, ключ EulerStream и что эфир идёт'));
    } catch (e) { setStatus('tiktok', 'error', 'TikTok: ' + e.message); }
  }
  function connectTikTok() {
    if (!settings.tiktok) { setStatus('tiktok', 'off', 'не указан ник'); return; }
    if (tiktokConn) { try { tiktokConn.disconnect(); } catch (_) {} tiktokConn = null; }
    tiktokCaptureFailed = false;
    if (ipc) {
      // Слушатели IPC — один раз на всё время работы приложения.
      if (!connectTikTok._listeners) {
        connectTikTok._listeners = true;
        ipc.on('tiktok-page-event', (_e, evt) => handleTikTokPageEvent(evt));
        ipc.on('tiktok-page-status', (_e, s) => handleTikTokPageStatus(s));
      }
      setStatus('tiktok', 'off', 'TikTok: открываю страницу эфира…');
      ipc.invoke('tiktok-capture-start', settings.tiktok).catch((e) => {
        setStatus('tiktok', 'error', 'TikTok: не удалось открыть страницу эфира — ' + String(e && e.message || e));
        tryConnectorFallback();
      });
    } else {
      // Не-Electron окружение (прототип в браузере): сразу коннектор.
      connectTikTokConnector();
    }
  }

  // ---------- YouTube БЕЗ API key (пакет youtube-chat) ----------
  // Чат читается готовым пакетом `youtube-chat`: LiveChat по videoId,
  // без ключа и без Data API. Проверено вживую 2026-12-11 на канале
  // Lofi Girl: start() вернул true, за 30 секунд пришло 71 реальное
  // сообщение. Работает и с обычным эфиром, и с вертикальным
  // Shorts-эфиром — это два отдельных подключения.
  // Ввод пользователя (ID или ссылка на эфир / на live канала)
  // превращается в videoId модулем youtube-live.js.
  const ytClients = { regular: null, vertical: null };
  function stopYouTubeSlot(slot) {
    if (ytClients[slot]) { try { ytClients[slot].stop(); } catch (_) {} ytClients[slot] = null; }
  }
  async function connectYouTubeSlot(slot, platform, input) {
    stopYouTubeSlot(slot);
    if (!input) { setStatus(platform, 'off', 'укажи ID или ссылку на эфир YouTube'); return; }
    let LiveChat, resolveVideoId;
    try {
      if (!window.require) throw new Error('нет доступа к модулям');
      LiveChat = window.require('youtube-chat').LiveChat;
      resolveVideoId = window.require('./youtube-live.js').resolveVideoId;
    } catch (e) { setStatus(platform, 'error', 'YouTube: модуль чата недоступен — ' + e.message); return; }
    setStatus(platform, 'off', 'YouTube: ищу эфир…');
    let videoId;
    try {
      videoId = await resolveVideoId(input);
    } catch (e) { setStatus(platform, 'error', 'YouTube: не удалось открыть ссылку — ' + e.message); return; }
    if (!videoId) { setStatus(platform, 'error', 'YouTube: не понял ссылку или ID — вставь ID эфира или ссылку на стрим'); return; }
    const chat = new LiveChat({ liveId: videoId });
    ytClients[slot] = chat;
    chat.on('chat', (item) => {
      const text = (item.message || []).map((m) => m.text || m.emojiText || '').join('');
      addMessage(platform, (item.author && item.author.name) || 'YouTube', text);
      if (item.superchat && item.superchat.amount) {
        addAlert(platform, 'donation', (item.author && item.author.name) || 'YouTube', 'суперчат: ' + item.superchat.amount + (text ? ' — ' + text : ''));
      } else if (item.isMembership) {
        addAlert(platform, 'member', (item.author && item.author.name) || 'YouTube', 'сообщение спонсора канала');
      }
    });
    chat.on('start', () => setStatus(platform, 'on'));
    chat.on('end', (reason) => setStatus(platform, 'off', reason ? 'YouTube: эфир завершён (' + reason + ')' : 'YouTube: эфир завершён'));
    chat.on('error', (e) => setStatus(platform, 'error', 'YouTube: ' + String(e && e.message || e)));
    try {
      const ok = await chat.start();
      if (!ok) setStatus(platform, 'error', 'YouTube: эфир не найден или чат недоступен — проверь ссылку и что стрим идёт');
    } catch (e) { setStatus(platform, 'error', 'YouTube: ' + String(e && e.message || e)); }
  }
  function connectYouTube() {
    connectYouTubeSlot('regular', 'youtube', settings.ytVideo);
    connectYouTubeSlot('vertical', 'youtubeVertical', settings.ytvVideo);
  }
  function connectAll() {
    if (!stats.startedAt) { stats.startedAt = Date.now(); stats.messages = 0; }
    connectTwitch(); connectTikTok(); connectYouTube();
    renderStats(); syncOverlay();
  }

  // ---------- Голосование ----------
  function startPoll(question, options) {
    poll = { question, options: options.map((t) => ({ text: t, votes: 0 })), active: true };
    addAlert('twitch', 'poll', 'AleievPlay', 'Голосование запущено: ' + question + ' — голосуй !1, !2…');
    renderPoll(); syncOverlay();
  }
  function renderPoll() {
    const box = $('#poll-live');
    if (!poll) { box.innerHTML = '<p class="hint">Голосование не запущено.</p>'; return; }
    const total = poll.options.reduce((s, o) => s + o.votes, 0) || 1;
    box.innerHTML = `<h3>${esc(poll.question)}</h3>` + poll.options.map((o, i) => {
      const pct = Math.round((o.votes / total) * 100);
      return `<div class="poll-opt-row"><span>!${i + 1} — ${esc(o.text)}</span><b>${o.votes} (${pct}%)</b></div><div class="bar"><i style="width:${pct}%"></i></div>`;
    }).join('') + `<p class="hint">Всего голосов: ${poll.options.reduce((s, o) => s + o.votes, 0)} • ${poll.active ? 'идёт' : 'завершено'}</p>`;
  }
  // ---------- Рулетка ----------
  function spinRoulette() {
    if (!roulette.entries.length) return false;
    roulette.spinning = true; syncOverlay();
    let n = 0;
    const iv = setInterval(() => {
      roulette.winner = roulette.entries[Math.floor(Math.random() * roulette.entries.length)];
      renderRoulette(); syncOverlay();
      if (++n > 12) { clearInterval(iv); roulette.spinning = false; addAlert('twitch', 'roulette', 'Рулетка', 'выпало: ' + roulette.winner); renderRoulette(); syncOverlay(); }
    }, 90);
    return true;
  }
  function renderRoulette() {
    $('#roulette-list').innerHTML = roulette.entries.map((e) => `<span>${esc(e)}</span>`).join('') || '<p class="hint">Пока пусто.</p>';
    $('#roulette-result').textContent = roulette.winner ? '🎉 ' + roulette.winner : '';
  }

  // ---------- Оверлей: редактор раскладки ----------
  let orientation = 'horizontal';
  function overlayUrl() {
    if (ipc) return ipc.invoke('overlay-url', orientation);
    if (bridge) return bridge.overlayUrl(orientation);
    return Promise.resolve(`${localBase()}/overlay.html?orientation=${orientation}`);
  }
  function renderOverlayEditor() {
    const preview = $('#overlay-preview');
    preview.className = 'overlay-preview ' + orientation;
    const scale = orientation === 'horizontal' ? 960 / 1920 : 270 / 1080;
    $$('.ov-block').forEach((el) => {
      const b = settings.layout[orientation][el.dataset.block];
      if (!b) return;
      el.style.left = (b.x * scale) + 'px'; el.style.top = (b.y * scale) + 'px';
      el.style.width = (b.w * scale) + 'px'; el.style.height = (b.h * scale) + 'px';
    });
    overlayUrl().then((u) => { $('#overlay-url').textContent = u; });
  }
  function makeDraggable() {
    $$('.ov-block').forEach((el) => {
      let drag = null;
      el.addEventListener('pointerdown', (e) => {
        if (e.target.classList.contains('ov-resize')) return;
        drag = { x: e.clientX, y: e.clientY, bx: settings.layout[orientation][el.dataset.block].x, by: settings.layout[orientation][el.dataset.block].y };
        el.setPointerCapture(e.pointerId);
      });
      el.addEventListener('pointermove', (e) => {
        if (!drag) return;
        const scale = orientation === 'horizontal' ? 960 / 1920 : 270 / 1080;
        const b = settings.layout[orientation][el.dataset.block];
        b.x = Math.max(0, Math.round(drag.bx + (e.clientX - drag.x) / scale));
        b.y = Math.max(0, Math.round(drag.by + (e.clientY - drag.y) / scale));
        renderOverlayEditor(); saveSettings();
      });
      el.addEventListener('pointerup', () => { drag = null; });
      const rz = el.querySelector('.ov-resize');
      rz.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        const start = { x: e.clientX, y: e.clientY, w: settings.layout[orientation][el.dataset.block].w, h: settings.layout[orientation][el.dataset.block].h };
        const move = (ev) => {
          const scale = orientation === 'horizontal' ? 960 / 1920 : 270 / 1080;
          const b = settings.layout[orientation][el.dataset.block];
          b.w = Math.max(120, Math.round(start.w + (ev.clientX - start.x) / scale));
          b.h = Math.max(60, Math.round(start.h + (ev.clientY - start.y) / scale));
          renderOverlayEditor();
        };
        const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); saveSettings(); };
        window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
      });
    });
  }

  // ---------- Телефон: информация, QR, действия с телефона ----------
  async function phoneInfo() {
    if (ipc) { try { return await ipc.invoke('phone-info'); } catch (_) {} }
    try { const r = await fetch(localBase() + '/api/phone-info'); return await r.json(); } catch (_) { return null; }
  }
  async function renderPhone() {
    const info = await phoneInfo();
    if (!info) { $('#phone-code').textContent = '—'; $('#phone-lan-warn').textContent = 'Сервер телефона недоступен — перезапусти приложение.'; return; }
    $('#phone-code').textContent = info.code;
    // v0.3.0: показываем ВСЕ локальные IPv4 ПК — в v0.2.0 брался только
    // первый адрес, и он мог оказаться не тем интерфейсом (Wi-Fi / VPN /
    // виртуальный адаптер), из-за чего телефон не открывал страницу.
    const ips = (info.ips && info.ips.length ? info.ips : (info.lanIp ? [info.lanIp] : []));
    $('#phone-lan').textContent = ips.length ? ips.join(', ') : 'не найден — проверь Wi-Fi';
    $('#phone-url').value = info.urls.phone;
    $('#cam-url').value = info.urls.camera;
    $('#camviewer-url').textContent = info.urls.viewer + '&bg=transparent';
    if (!ips.length) $('#phone-lan-warn').textContent = 'ПК не в локальной сети (нет LAN-IP) — телефон не подключится, проверь Wi-Fi.';
    else if (ips.length > 1) $('#phone-lan-warn').textContent = 'У ПК несколько адресов в сети — если телефон не открывает страницу по первому, попробуй другой: ' + ips.map((ip) => `http://${ip}:8090/phone.html?code=${info.code}`).join(' • ');
    else $('#phone-lan-warn').textContent = '';
    try {
      const QRCode = window.require('qrcode');
      $('#phone-qr').src = await QRCode.toDataURL(info.urls.phone, { width: 220, margin: 1 });
    } catch (_) { /* QR не сгенерировался — ссылки всё равно работают */ }
    refreshCamStatus();
  }
  async function refreshCamStatus() {
    try {
      const r = await fetch(localBase() + '/api/cam/status');
      const s = await r.json();
      $('#cam-status').textContent = s.connected ? '● камера подключена к ПК' : s.phoneConnected ? 'телефон подключён, ждёт страницу просмотра' : 'не подключена';
    } catch (_) { $('#cam-status').textContent = 'неизвестно'; }
  }
  // Действия с телефона: опрос /api/state, выполнение, подтверждение.
  async function pollPhoneActions() {
    try {
      const st = await (await fetch(localBase() + '/api/state', { cache: 'no-store' })).json();
      const actions = st.phoneActions || [];
      if (!actions.length) return;
      const done = [];
      for (const a of actions) {
        if (a.type === 'poll-start' && Array.isArray(a.options) && a.options.length >= 2) startPoll(a.question || 'Во что играем дальше?', a.options);
        if (a.type === 'poll-stop' && poll) { poll.active = false; renderPoll(); syncOverlay(); }
        if (a.type === 'roulette-add' && a.value) { roulette.entries.push(a.value); renderRoulette(); syncOverlay(); }
        if (a.type === 'roulette-spin') spinRoulette();
        if (a.type === 'moment') addMoment(a.note || 'момент с телефона');
        if (a.type === 'queue-add' && a.value) addToQueue(a.value, 'phone');
        if (a.type === 'queue-next' && queue.length) { const next = queue.shift(); addAlert('twitch', 'queue', 'Очередь', 'следующий играет: ' + next.name); renderQueue(); syncOverlay(); }
        done.push(a.id);
      }
      await fetch(localBase() + '/api/phone-action/ack', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: done }) });
    } catch (_) { /* сервер телефона временно недоступен */ }
  }

  // ---------- Привязка UI ----------
  function bindUI() {
    $$('.tabs button').forEach((b) => b.addEventListener('click', () => {
      $$('.tabs button').forEach((x) => x.classList.remove('active'));
      $$('.tab').forEach((x) => x.classList.remove('active'));
      b.classList.add('active'); $('#tab-' + b.dataset.tab).classList.add('active');
      if (b.dataset.tab === 'overlay') renderOverlayEditor();
      if (b.dataset.tab === 'extras') renderPhone();
    }));
    $('#btn-connect').addEventListener('click', connectAll);
    $('#btn-reader').addEventListener('click', () => { if (ipc) ipc.send('open-reader'); else if (bridge) bridge.openReader(); else alert('Окно чтения доступно в десктопной версии.'); });
    $('#btn-clear-chat').addEventListener('click', () => { messages.length = 0; renderChat(); syncOverlay(); });
    $('#btn-moment').addEventListener('click', () => addMoment());
    // Модерация из чата (делегирование кликов)
    $('#chat').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const id = parseInt(btn.dataset.id, 10);
      const m = messages.find((x) => x.id === id);
      if (!m) return;
      if (btn.dataset.act === 'translate') {
        btn.textContent = '…';
        fetch(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(m.text)}&langpair=autodetect|ru`)
          .then((r) => r.json()).then((j) => {
            const tr = j && j.responseData && j.responseData.translatedText;
            if (tr && tr.toLowerCase() !== m.text.toLowerCase()) {
              const el = btn.closest('.msg');
              if (el && !el.querySelector('.translation')) { const d = document.createElement('div'); d.className = 'translation'; d.textContent = '🌐 ' + tr; el.appendChild(d); }
            }
            btn.textContent = '🌐';
          }).catch(() => { btn.textContent = '🌐'; });
        return;
      }
      if (btn.dataset.act === 'del') { const i = messages.indexOf(m); if (i >= 0) messages.splice(i, 1); renderChat(); syncOverlay(); }
      if (btn.dataset.act === 'timeout') { timedOut.set(String(m.user).toLowerCase(), Date.now() + 10 * 60 * 1000); addAlert('twitch', 'timeout', m.user, 'таймаут на 10 минут (только в этом чате)'); renderChat(); syncOverlay(); }
      if (btn.dataset.act === 'pin') { pinned = { platform: m.platform, user: m.user, text: m.text, time: m.time }; renderPinned(); syncOverlay(); }
    });
    $('#queue-list').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-q]');
      if (!btn) return;
      queue.splice(parseInt(btn.dataset.q, 10), 1); renderQueue(); syncOverlay();
    });
    $('#btn-queue-add').addEventListener('click', () => {
      const v = $('#queue-add').value.trim(); if (!v) return;
      addToQueue(v, 'twitch'); $('#queue-add').value = '';
    });
    $('#btn-queue-next').addEventListener('click', () => {
      if (!queue.length) return;
      const next = queue.shift();
      addAlert('twitch', 'queue', 'Очередь', 'следующий играет: ' + next.name);
      renderQueue(); syncOverlay();
    });
    $('#btn-test-alert').addEventListener('click', () => addAlert('twitch', 'follow', 'test_viewer', 'подписался на Twitch'));
    $('#btn-clear-alerts').addEventListener('click', () => { alerts.length = 0; renderAlerts(); syncOverlay(); });
    // Уведомления (SSN-стиль: каждое сообщение, лайки, алерты — в одной ленте)
    $('#btn-clear-notifications').addEventListener('click', () => { notifications.length = 0; renderNotifications(); syncOverlay(); });
    $('#set-notify-all').addEventListener('change', (e) => { settings.notifyAllMessages = e.target.checked; saveSettings(); });
    $('#set-notify-likes').addEventListener('change', (e) => { settings.notifyLikes = e.target.checked; saveSettings(); });
    $('#set-notify-overlay').addEventListener('change', (e) => { settings.notifyOverlay = e.target.checked; saveSettings(); syncOverlay(); });
    $('#set-show-extras').addEventListener('change', (e) => { settings.showExtras = e.target.checked; saveSettings(); applyExtrasVisibility(); });
    $('#alert-volume').addEventListener('input', (e) => { settings.alertVolume = parseInt(e.target.value, 10); saveSettings(); });
    $('#alert-sound').addEventListener('change', (e) => { settings.alertSound = e.target.checked; saveSettings(); });
    $('#alert-tts').addEventListener('change', (e) => { settings.tts = e.target.checked; saveSettings(); });
    $$('#filters input').forEach((c) => c.addEventListener('change', renderChat));
    $('#filter-spam').addEventListener('change', renderChat);
    // Голосование
    $('#btn-poll-start').addEventListener('click', () => {
      const q = $('#poll-q').value.trim() || 'Во что играем дальше?';
      const opts = $$('.poll-opt').map((i) => i.value.trim()).filter(Boolean);
      if (opts.length < 2) { alert('Нужно минимум 2 варианта.'); return; }
      startPoll(q, opts);
    });
    $('#btn-poll-stop').addEventListener('click', () => { if (poll) { poll.active = false; renderPoll(); syncOverlay(); } });
    // Рулетка
    $('#btn-roulette-add').addEventListener('click', () => {
      const v = $('#roulette-add').value.trim(); if (!v) return;
      roulette.entries.push(v); $('#roulette-add').value = ''; renderRoulette(); syncOverlay();
    });
    $('#btn-roulette-chatters').addEventListener('click', () => {
      roulette.entries = Array.from(chatters).slice(0, 50); renderRoulette(); syncOverlay();
    });
    $('#btn-roulette-clear').addEventListener('click', () => { roulette.entries = []; roulette.winner = null; renderRoulette(); syncOverlay(); });
    $('#btn-roulette-spin').addEventListener('click', () => { if (!spinRoulette()) alert('Сначала добавь варианты.'); });
    // Оверлей
    $$('#orientation-seg button').forEach((b) => b.addEventListener('click', () => {
      orientation = b.dataset.orientation;
      $$('#orientation-seg button').forEach((x) => x.classList.toggle('active', x === b));
      renderOverlayEditor();
    }));
    async function copyText(text, btn, doneLabel) {
      try { await navigator.clipboard.writeText(text); const old = btn.textContent; btn.textContent = doneLabel || 'Скопировано!'; setTimeout(() => { btn.textContent = old; }, 2000); }
      catch (_) { prompt('Ссылка:', text); }
    }
    $('#btn-copy-overlay').addEventListener('click', async () => { copyText(await overlayUrl(), $('#btn-copy-overlay')); });
    // Отдельные оверлеи, как в SSN: только чат / только алерты.
    $('#btn-copy-overlay-chat').addEventListener('click', async () => { copyText((await overlayUrl()) + '&mode=chat', $('#btn-copy-overlay-chat')); });
    $('#btn-copy-overlay-alerts').addEventListener('click', async () => { copyText((await overlayUrl()) + '&mode=alerts', $('#btn-copy-overlay-alerts')); });
    $('#btn-overlay-reset').addEventListener('click', () => { settings.layout = JSON.parse(JSON.stringify(DEFAULTS.layout)); saveSettings(); renderOverlayEditor(); });
    $('#btn-copy-camviewer').addEventListener('click', async () => {
      const info = await phoneInfo();
      if (info) copyText(info.urls.viewer + '&bg=transparent', $('#btn-copy-camviewer'));
    });
    // Телефон
    $('#btn-copy-phone').addEventListener('click', () => copyText($('#phone-url').value, $('#btn-copy-phone')));
    $('#btn-copy-cam').addEventListener('click', () => copyText($('#cam-url').value, $('#btn-copy-cam')));
    $('#btn-refresh-phone').addEventListener('click', renderPhone);
    // Настройки
    $('#btn-save-settings').addEventListener('click', () => {
      settings.twitch = $('#set-twitch').value.trim() || settings.twitch;
      settings.tiktok = $('#set-tiktok').value.trim() || settings.tiktok;
      settings.tiktokApiKey = $('#set-tiktok-key').value.trim();
      settings.ytVideo = $('#set-yt-video').value.trim();
      settings.ytvVideo = $('#set-ytv-video').value.trim();
      saveSettings();
      $('#settings-saved').textContent = 'Сохранено. Нажми «Подключиться», чтобы применить.';
    });
    $('#btn-save-goal').addEventListener('click', () => {
      goal = { kind: $('#set-goal-kind').value, target: parseInt($('#set-goal-target').value, 10) || 0, start: parseInt($('#set-goal-start').value, 10) || 0, current: 0 };
      settings.goal = Object.assign({}, goal);
      saveSettings(); renderGoal(); syncOverlay();
    });
    $('#btn-reset-goal').addEventListener('click', () => { goal.current = 0; settings.goal.current = 0; saveSettings(); renderGoal(); syncOverlay(); });
    $('#btn-save-commands').addEventListener('click', () => {
      settings.commands.socials = $('#cmd-socials').value.trim();
      settings.commands.discord = $('#cmd-discord').value.trim();
      settings.commands.donate = $('#cmd-donate').value.trim();
      settings.commands.custom = $('#cmd-custom').value;
      saveSettings();
    });
    $('#btn-save-mod').addEventListener('click', () => {
      settings.spamFilter = $('#set-spam-filter').checked;
      settings.welcome = $('#set-welcome').checked;
      settings.mods = $('#set-mods').value.split(',').map((s) => s.trim()).filter(Boolean);
      saveSettings();
    });
    $('#set-theme').addEventListener('change', (e) => { settings.theme = e.target.value; applyTheme(); saveSettings(); });
    $('#set-font-size').addEventListener('input', (e) => { settings.fontSize = parseInt(e.target.value, 10); $('#font-size-val').textContent = settings.fontSize + 'px'; applyTheme(); saveSettings(); });
    $('#set-color-twitch').addEventListener('change', (e) => { settings.colorTwitch = e.target.value; saveSettings(); renderChat(); });
    $('#set-color-tiktok').addEventListener('change', (e) => { settings.colorTiktok = e.target.value; saveSettings(); renderChat(); });
    $('#set-color-youtube').addEventListener('change', (e) => { settings.colorYoutube = e.target.value; saveSettings(); renderChat(); });
    $('#set-badges').addEventListener('change', (e) => { settings.badges = e.target.checked; saveSettings(); renderChat(); });
    $('#set-timestamps').addEventListener('change', (e) => { settings.timestamps = e.target.checked; saveSettings(); renderChat(); });
  }

  function fillSettingsForm() {
    $('#set-twitch').value = settings.twitch || '';
    $('#set-tiktok').value = settings.tiktok || '';
    $('#set-tiktok-key').value = settings.tiktokApiKey || '';
    $('#set-yt-video').value = settings.ytVideo || '';
    $('#set-ytv-video').value = settings.ytvVideo || '';
    $('#set-theme').value = settings.theme;
    $('#set-font-size').value = settings.fontSize;
    $('#font-size-val').textContent = settings.fontSize + 'px';
    $('#set-color-twitch').value = settings.colorTwitch;
    $('#set-color-tiktok').value = settings.colorTiktok;
    $('#set-color-youtube').value = settings.colorYoutube;
    $('#set-badges').checked = settings.badges;
    $('#set-timestamps').checked = settings.timestamps;
    $('#set-notify-all').checked = settings.notifyAllMessages !== false;
    $('#set-notify-likes').checked = settings.notifyLikes !== false;
    $('#set-notify-overlay').checked = !!settings.notifyOverlay;
    $('#set-show-extras').checked = !!settings.showExtras;
    $('#alert-volume').value = settings.alertVolume;
    $('#alert-sound').checked = settings.alertSound;
    $('#alert-tts').checked = settings.tts;
    $('#set-spam-filter').checked = settings.spamFilter;
    $('#set-welcome').checked = settings.welcome;
    $('#set-mods').value = (settings.mods || []).join(', ');
    $('#set-goal-kind').value = settings.goal.kind;
    $('#set-goal-target').value = settings.goal.target || '';
    $('#set-goal-start').value = settings.goal.start || 0;
    $('#cmd-socials').value = settings.commands.socials || '';
    $('#cmd-discord').value = settings.commands.discord || '';
    $('#cmd-donate').value = settings.commands.donate || '';
    $('#cmd-custom').value = settings.commands.custom || '';
  }

  // ---------- Дополнительно: скрыто по умолчанию (v0.3.0 — чистый мультичат) ----------
  function applyExtrasVisibility() {
    const show = !!settings.showExtras;
    const btn = document.querySelector('.tabs button[data-tab="extras"]');
    const tab = $('#tab-extras');
    if (btn) btn.style.display = show ? '' : 'none';
    if (tab && !show) {
      tab.classList.remove('active');
      if (document.querySelector('.tabs button.active') === btn) {
        const chatBtn = document.querySelector('.tabs button[data-tab="chat"]');
        if (chatBtn) { chatBtn.classList.add('active'); $('#tab-chat').classList.add('active'); }
      }
    }
  }

  // ---------- Старт ----------
  applyTheme(); fillSettingsForm(); bindUI(); makeDraggable(); applyExtrasVisibility();
  renderChat(); renderAlerts(); renderNotifications(); renderPoll(); renderRoulette(); renderViewers(); renderGoal(); renderQueue(); renderMoments(); renderPinned(); renderStats(); renderOverlayEditor(); syncOverlay();
  setInterval(renderStats, 1000);
  setInterval(pollPhoneActions, 3000);
  setInterval(refreshCamStatus, 5000);
  if (ipc) ipc.invoke('settings-load').then((s) => { if (s) { settings = Object.assign({}, DEFAULTS, s); settings.goal = Object.assign({}, DEFAULTS.goal, s.goal || {}); settings.commands = Object.assign({}, DEFAULTS.commands, s.commands || {}); goal = Object.assign({}, settings.goal); applyTheme(); fillSettingsForm(); renderOverlayEditor(); renderGoal(); } }).catch(() => {});
  else if (bridge) bridge.loadSettings().then((s) => { if (s) { settings = Object.assign({}, DEFAULTS, s); applyTheme(); fillSettingsForm(); renderOverlayEditor(); } }).catch(() => {});
})();
