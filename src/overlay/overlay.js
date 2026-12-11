// Overlay для OBS: опрашивает локальный API приложения раз в секунду
// и рисует чат + алерты + голосование + рулетку + цель стрима по раскладке
// из приложения. Ориентация — ?orientation=horizontal|vertical.
// Режим — ?mode=all|chat|alerts: как в Social Stream Ninja, можно взять
// отдельный оверлей только с чатом или только с алертами.
(function () {
  'use strict';
  const params = new URLSearchParams(location.search);
  const orientation = params.get('orientation') === 'vertical' ? 'vertical' : 'horizontal';
  const mode = params.get('mode') === 'chat' ? 'chat' : params.get('mode') === 'alerts' ? 'alerts' : 'all';
  document.body.classList.add(orientation);
  let lastNotifId = 0;
  let notifyHideTimer = null;
  const $ = (id) => document.getElementById(id);
  const LABEL = { twitch: 'Twitch', tiktok: 'TikTok', youtube: 'YouTube', youtubeVertical: 'Shorts' };
  const GOAL_LABEL = { followers: 'Фолловеры за стрим', subs: 'Подписки за стрим', donations: 'Донаты за стрим' };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function applyLayout(layout) {
    if (!layout || !layout[orientation]) return;
    const map = { chat: 'block-chat', alerts: 'block-alerts', poll: 'block-poll', roulette: 'block-roulette', goal: 'block-goal' };
    for (const key of Object.keys(map)) {
      const b = layout[orientation][key];
      const el = $(map[key]);
      if (!b || !el) continue;
      el.style.left = b.x + 'px'; el.style.top = b.y + 'px';
      el.style.width = b.w + 'px'; el.style.height = b.h + 'px';
    }
  }
  async function tick() {
    try {
      const res = await fetch('/api/state', { cache: 'no-store' });
      const st = await res.json();
      applyLayout(st.layout);
      // Режим оверлея: в режиме chat показываем только чат, в alerts — только алерты.
      $('block-chat').style.display = (mode === 'alerts') ? 'none' : '';
      $('block-alerts').style.display = (mode === 'chat') ? 'none' : '';
      // Чат: закреплённое сообщение — сверху
      const pin = st.pinned
        ? `<div class="msg pinned">📌 <span class="nick">${esc(st.pinned.user)}</span>: ${esc(st.pinned.text)}</div>` : '';
      $('block-chat').innerHTML = pin + (st.messages || []).slice(-25).map((m) =>
        `<div class="msg"><span class="badge ${esc(m.platform)}">${esc(LABEL[m.platform] || m.platform)}</span><span class="nick">${esc(m.user)}</span>: ${esc(m.text)}</div>`).join('');
      // Алерты (последние 3)
      const alerts = (st.alerts || []).slice(-3);
      $('block-alerts').innerHTML = alerts.map((a) =>
        `<div class="alert">${esc(a.user)} — ${esc(a.text)}</div>`).join('');
      // Тост последнего уведомления (если включено в настройках).
      const notifyEl = $('block-notify');
      const notifs = st.notifications || [];
      const last = notifs[notifs.length - 1];
      if (st.notifyOverlay && last && last.id !== lastNotifId) {
        lastNotifId = last.id;
        notifyEl.innerHTML = `<span class="badge ${esc(last.platform)}">${esc(LABEL[last.platform] || last.platform)}</span><span class="nick">${esc(last.user)}</span>: ${esc(last.text)}`;
        notifyEl.classList.remove('hidden');
        // Тост — в правом верхнем углу поверх раскладки, на 6 секунд.
        notifyEl.style.left = (orientation === 'horizontal' ? '1480px' : '20px');
        notifyEl.style.top = '20px';
        notifyEl.style.width = (orientation === 'horizontal' ? '420px' : '1040px');
        if (notifyHideTimer) clearTimeout(notifyHideTimer);
        notifyHideTimer = setTimeout(() => notifyEl.classList.add('hidden'), 6000);
      }
      // Голосование
      const pollEl = $('block-poll');
      if (st.poll && st.poll.active) {
        pollEl.classList.remove('hidden');
        const total = st.poll.options.reduce((s, o) => s + o.votes, 0) || 1;
        $('poll-q').textContent = st.poll.question;
        $('poll-opts').innerHTML = st.poll.options.map((o, i) => {
          const pct = Math.round((o.votes / total) * 100);
          return `<div class="row"><span>!${i + 1} ${esc(o.text)}</span><b>${o.votes} (${pct}%)</b></div><div class="bar"><i style="width:${pct}%"></i></div>`;
        }).join('');
      } else { pollEl.classList.add('hidden'); }
      // Рулетка
      const rEl = $('block-roulette');
      if (st.roulette && (st.roulette.spinning || st.roulette.winner)) {
        rEl.classList.remove('hidden');
        $('roulette-winner').textContent = st.roulette.winner ? '🎉 ' + st.roulette.winner : '…';
        $('roulette-entries').textContent = (st.roulette.entries || []).join(' • ');
      } else { rEl.classList.add('hidden'); }
      // Цель стрима
      const gEl = $('block-goal');
      const g = st.goal;
      if (g && g.target) {
        gEl.classList.remove('hidden');
        const cur = (g.start || 0) + (g.current || 0);
        const pct = Math.min(100, Math.round((cur / g.target) * 100));
        $('goal-label').textContent = GOAL_LABEL[g.kind] || 'Цель стрима';
        $('goal-num').textContent = cur + ' / ' + g.target;
        $('goal-bar').style.width = pct + '%';
        $('goal-pct').textContent = pct + '%';
      } else { gEl.classList.add('hidden'); }
    } catch (_) { /* приложение закрыто — оверлей просто ждёт */ }
  }
  tick();
  setInterval(tick, 1000);
})();
