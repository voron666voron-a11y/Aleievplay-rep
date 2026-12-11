// Вспомогательное для YouTube в AleievPlay Multichat v0.3.0.
//
// Сам чат YouTube читается готовым пакетом `youtube-chat` (npm):
// LiveChat по channelId или videoId, без ключа и без Data API.
// Проверено вживую 2026-12-11 на канале Lofi Girl (UCSJ4gkVC6NrvII8umztf0Ow):
// start() вернул true, liveId 4t4AQ15yj1M, за 30 секунд пришло 71 реальное
// сообщение чата с никами и текстом.
//
// Здесь — только разбор того, что ввёл пользователь: ID видео, ссылка
// на видео/эфир или ссылка на live канала (youtube.com/@AleievPlay/live)
// превращается в videoId. Прямой опрос Innertube из приложения убран:
// надёжнее готовый пакет, который сам находит живой эфир канала и
// ведёт continuation.
//
// CommonJS-модуль: подключается в renderer (window.require) и в Node
// для тестов. Зависимостей нет, только глобальный fetch.
'use strict';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

// Принять ID видео, ссылку на видео/эфир или ссылку на live канала
// (youtube.com/@AleievPlay/live) и вернуть videoId. Для live канала
// делается запрос страницы — YouTube редиректит на текущий эфир.
async function resolveVideoId(input, fetchFn) {
  const f = fetchFn || fetch;
  const s = String(input || '').trim();
  if (!s) return null;
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  let url;
  try { url = new URL(s.startsWith('http') ? s : 'https://' + s); } catch (_) { return null; }
  const v = url.searchParams.get('v');
  if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;
  const m = url.pathname.match(/^\/(live|shorts|embed|v)\/([A-Za-z0-9_-]{11})/);
  if (m) return m[2];
  if (url.hostname === 'youtu.be') {
    const id = url.pathname.replace(/^\//, '').split('/')[0];
    if (/^[A-Za-z0-9_-]{11}$/.test(id)) return id;
  }
  // Ссылка на live канала: /@handle/live, /channel/UC.../live, /c/name/live
  if (/\/live\/?$/.test(url.pathname)) {
    const r = await f(url.toString(), { headers: { 'User-Agent': UA, 'Accept-Language': 'ru-RU,ru;q=0.9' } });
    const finalUrl = r.url || url.toString();
    const idFromUrl = await resolveVideoId(finalUrl, f);
    if (idFromUrl) return idFromUrl;
    const html = await r.text();
    const canon = html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/watch\?v=([A-Za-z0-9_-]{11})"/);
    if (canon) return canon[1];
    const vid = html.match(/"videoId":"([A-Za-z0-9_-]{11})"/);
    if (vid) return vid[1];
    return null;
  }
  return null;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { resolveVideoId };
}
