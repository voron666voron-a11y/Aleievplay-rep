// Скрипт захвата чата TikTok — выполняется ВНУТРИ страницы
// https://www.tiktok.com/@ник/live в скрытом окне Electron.
//
// Адаптировано по мотивам Social Stream Ninja (Steve Seguin,
// https://github.com/steveseguin/social_stream, лицензия GPL-3.0):
// MutationObserver на области чата, строки [data-e2e="chat-message"],
// заходы [data-e2e="enter-message"], ник из
// [data-e2e="message-owner-name"], текст из тела строки, значки
// подписчика/модератора/уровень из картинок-бейджей, id сообщения
// из React-fiber (memoizedProps.message.msgId), дедупликация
// по строке+содержимому, счётчик зрителей
// [data-e2e="live-people-count"], определение капчи и стены входа.
//
// Отличия от SSN: код написан заново и урезан под наш пайплайн —
// никакого chrome.runtime, расширения, VDO.Ninja, ботов и игр.
// События уходят наружу через console.log с префиксом
// __ALEIEV_TIKTOK__ (их ловит главный процесс Electron),
// статус — через __ALEIEV_TIKTOK_STATUS__ и функцию
// window.__aleievTikTokStatus() для опроса из главного процесса.
// Формат события: {type:'chat'|'join'|'gift'|'like'|'follow',
// name, text, avatar, level, membership, moderator, id, at}
//
// Copyright (c) Steve Seguin — исходная логика захвата (GPL-3.0).
// Адаптация для AleievPlay Multichat — тоже GPL-3.0 (см. LICENSE).
(function () {
  'use strict';
  if (window.__aleievTikTokCapture) return;
  window.__aleievTikTokCapture = true;

  var PREFIX = '__ALEIEV_TIKTOK__';
  var STATUS_PREFIX = '__ALEIEV_TIKTOK_STATUS__';

  function emit(obj) {
    try { console.log(PREFIX + JSON.stringify(obj)); } catch (_) {}
  }
  function emitStatus(state, extra) {
    var s = { state: state, at: Date.now(), viewers: readViewers() };
    if (extra) for (var k in extra) s[k] = extra[k];
    try { console.log(STATUS_PREFIX + JSON.stringify(s)); } catch (_) {}
    lastStatus = s;
  }

  function textOf(node) {
    if (!node) return '';
    var out = '';
    node.childNodes.forEach(function (n) {
      if (n.nodeType === 3) { out += n.textContent; }
      else if (n.nodeType === 1) {
        if (n.nodeName === 'IMG') {
          var alt = n.getAttribute('alt');
          if (alt) out += alt; // эмодзи TikTok лежат в alt
        } else if (n.nodeName !== 'SVG') {
          out += textOf(n);
        }
      }
    });
    return out.replace(/\s+/g, ' ').trim();
  }

  // Счётчик зрителей — селектор из SSN:
  // [data-e2e='live-people-count'], запасной — классовый селектор
  // (на живой странице даёт текст вида "· 340").
  function readViewers() {
    try {
      var els = document.querySelectorAll("[data-e2e='live-people-count'], .flex.justify-start.items-center .P4-Regular.text-UIText3");
      for (var i = 0; i < els.length; i++) {
        var t = (els[i].textContent || '').replace(/[·,]/g, ' ').trim();
        var m = t.match(/([\d.]+)\s*([KMКМ]?)/i);
        if (!m) continue;
        var n = parseFloat(m[1]);
        var suf = (m[2] || '').toUpperCase();
        if (suf === 'K' || suf === 'К') n *= 1000;
        if (suf === 'M' || suf === 'М') n *= 1000000;
        if (isFinite(n)) return Math.round(n);
      }
    } catch (_) {}
    return null;
  }

  // id сообщения из React-fiber, как в SSN: __reactFiber*.memoizedProps.message.msgId
  function messageIdOf(ele) {
    try {
      var key = Object.keys(ele).find(function (k) { return k.indexOf('__reactFiber') === 0; });
      var fiber = key && ele[key];
      for (var d = 0; fiber && d < 8; d++, fiber = fiber.return) {
        var msg = fiber.memoizedProps && fiber.memoizedProps.message;
        if (msg && msg.msgId) return String(msg.msgId);
      }
    } catch (_) {}
    return '';
  }

  // Дедупликация по мотивам SSN messageLog: WeakMap строка->содержимое
  // + Map содержимое->порядок, максимум 500 записей.
  var seenRows = new WeakMap();
  var seenContent = new Map();
  var orderSeq = 0;
  function isDuplicate(row, key) {
    var prev = seenRows.get(row);
    if (prev && prev === key) return true;
    if (seenContent.has(key)) return true;
    seenRows.set(row, key);
    seenContent.set(key, ++orderSeq);
    if (seenContent.size > 500) seenContent.delete(seenContent.keys().next().value);
    return false;
  }

  function parseBadges(row) {
    var out = { membership: '', moderator: false, level: 0 };
    try {
      var imgs = row.querySelectorAll("img[class*='ImgBadgeChatMessage'], img[class*='ImgCombineBadgeIcon'], img[src*='_badge_']");
      imgs.forEach(function (img) {
        var src = img.src || '';
        if (src.indexOf('/moderator_') !== -1 || src.indexOf('/moderater_') !== -1) out.moderator = true;
        else if (src.indexOf('/sub_') !== -1 || src.indexOf('/subs_') !== -1) out.membership = 'SUBSCRIBER';
        else if (src.indexOf('/grade_') !== -1) {
          try { out.level = parseInt((img.nextElementSibling && img.nextElementSibling.innerText) || '0', 10) || 0; } catch (_) {}
        }
      });
    } catch (_) {}
    return out;
  }

  function parseChatRow(row) {
    var name = '';
    var avatar = '';
    try {
      var nameEle = row.querySelector("[data-e2e='message-owner-name']");
      if (nameEle) name = (nameEle.textContent || nameEle.getAttribute('title') || '').trim();
      var img = row.querySelector('img[src]');
      if (img && img.src && img.src.indexOf('_badge_') === -1) avatar = img.src;
    } catch (_) {}
    var text = '';
    try {
      var t1 = row.querySelector("[data-e2e='chat-message'] .break-words.align-middle");
      if (t1) text = textOf(t1);
      if (!text) {
        var c = row.querySelector("[class*='-DivComment']");
        if (c) text = textOf(c);
      }
      if (!text) {
        var info = row.querySelector("[class*='-DivUserInfo']");
        if (info && info.nextElementSibling) text = textOf(info.nextElementSibling);
      }
      if (!text) text = textOf(row);
      if (name && text.indexOf(name) === 0) text = text.slice(name.length).trim();
    } catch (_) {}
    var badges = parseBadges(row);
    var isGift = row.classList.contains('DivGiftMessage') ||
      !!row.querySelector("[class*='SpanGiftCount']");
    var id = messageIdOf(row);
    var key = (id ? 'id:' + id : 'txt:' + name + '|' + text);
    if (isDuplicate(row, key)) return null;
    if (!name && !text) return null;
    return {
      type: isGift ? 'gift' : 'chat',
      name: name || 'TikTok', text: text, avatar: avatar,
      level: badges.level, membership: badges.membership,
      moderator: badges.moderator, id: id, at: Date.now(),
    };
  }

  function parseEnterRow(row) {
    var name = '';
    var avatar = '';
    try {
      var nameEle = row.querySelector("[data-e2e='message-owner-name']");
      if (nameEle) name = (nameEle.textContent || '').trim();
      if (!name) name = textOf(row).replace(/joined|присоединился.*/i, '').trim();
      var img = row.querySelector('img[src]');
      if (img && img.src) avatar = img.src;
    } catch (_) {}
    if (!name) return null;
    if (isDuplicate(row, 'join:' + name)) return null;
    return { type: 'join', name: name, text: '', avatar: avatar, at: Date.now() };
  }

  function processNode(node) {
    var el = node.nodeType === 1 ? node : node.parentElement;
    if (!el) return;
    var chatRow = el.closest ? el.closest("[data-e2e='chat-message']") : null;
    if (chatRow) {
      var chat = parseChatRow(chatRow);
      if (chat) emit(chat);
      return;
    }
    var enterRow = el.closest ? el.closest("[data-e2e='enter-message']") : null;
    if (enterRow) {
      var join = parseEnterRow(enterRow);
      if (join) emit(join);
      return;
    }
    if (node.nodeType === 1) {
      node.querySelectorAll("[data-e2e='chat-message']").forEach(function (r) {
        var c = parseChatRow(r);
        if (c) emit(c);
      });
      node.querySelectorAll("[data-e2e='enter-message']").forEach(function (r) {
        var j = parseEnterRow(r);
        if (j) emit(j);
      });
    }
  }

  function chatSurface() {
    return document.querySelector("[data-e2e='live-chat-container'], [data-e2e='chat-room'], [data-e2e='public-screen-live-chat-slot'], [data-e2e='chat-message']");
  }
  function hasCaptcha() {
    return Array.from(document.querySelectorAll("[id*='captcha'], [class*='captcha'], iframe[src*='captcha'], iframe[src*='verify'], [data-e2e*='captcha']"))
      .some(function (e) { return e.offsetParent !== null; });
  }
  function hasLoginWall() {
    return !!document.querySelector("button[data-e2e*='login'], a[href*='/login'], [data-e2e*='login']");
  }

  var lastStatus = null;
  function currentStatus() {
    var state = 'loading';
    // Важно: оболочка чата ([data-e2e='live-chat-container']) есть в DOM
    // даже на странице-обзоре "Discover LIVE", когда автор не в эфире.
    // Поэтому "live" — только при реальных признаках комнаты: строки
    // чата/заходы, счётчик зрителей. Страница-обзор определяется по
    // тексту "Suggested LIVE creators".
    var rows = document.querySelectorAll("[data-e2e='chat-message'], [data-e2e='enter-message']").length;
    var viewers = readViewers();
    var isDiscovery = (document.body.innerText || '').indexOf('Suggested LIVE creators') !== -1;
    if (location.href.indexOf('chrome-error://') === 0) state = 'error';
    else if (hasCaptcha()) state = 'captcha';
    else if (rows > 0 || viewers !== null) state = 'live';
    else if (hasLoginWall()) state = 'login';
    else if (isDiscovery) state = 'not-live';
    else if (document.readyState === 'complete') state = 'not-live';
    return { state: state, at: Date.now(), viewers: viewers, url: location.href };
  }
  window.__aleievTikTokStatus = currentStatus;

  var observer = null;
  function startObserver() {
    var target = document.querySelector("[data-e2e='live-chat-container']") ||
      document.querySelector("[data-e2e='chat-room']") ||
      document.querySelector("[data-e2e='public-screen-live-chat-slot']") ||
      document.body;
    if (!target) return false;
    if (observer) observer.disconnect();
    // Сначала — уже видимые строки (история чата на момент открытия).
    target.querySelectorAll("[data-e2e='chat-message']").forEach(function (r) {
      var c = parseChatRow(r);
      if (c) { c.history = true; emit(c); }
    });
    observer = new MutationObserver(function (mutations) {
      mutations.forEach(function (m) {
        m.addedNodes.forEach(processNode);
      });
    });
    observer.observe(target, { childList: true, subtree: true });
    return true;
  }

  var statusTimer = setInterval(function () {
    var s = currentStatus();
    if (!lastStatus || s.state !== lastStatus.state || s.viewers !== lastStatus.viewers) {
      emitStatus(s.state, { viewers: s.viewers });
    }
    if (s.state === 'live' && !observer) startObserver();
  }, 5000);

  // Первая попытка — сразу, дальше наблюдатель перезапускается таймером.
  if (document.readyState === 'complete') { startObserver(); emitStatus(currentStatus().state); }
  else window.addEventListener('load', function () { startObserver(); emitStatus(currentStatus().state); });
  setTimeout(function () { startObserver(); emitStatus(currentStatus().state); }, 3000);

  window.addEventListener('beforeunload', function () {
    if (observer) observer.disconnect();
    clearInterval(statusTimer);
  });
})();
