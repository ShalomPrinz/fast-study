{
  const root = document.documentElement;
  const $ = (id) => document.getElementById(id);
  const press = (group, on) =>
    group.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b === on));

  // The visitor's OS picks the download button and the install guide; iPadOS says Mac but has touch.
  const platform = navigator.userAgentData?.platform || navigator.platform || '';
  if (/mac/i.test(platform) && !navigator.maxTouchPoints) {
    root.dataset.os = 'mac';
  }
  // Absent on code-signing.html and on the Windows-only page (stamp.sh).
  const os = $('os');
  if (os) {
    const guide = (name) => {
      root.dataset.guide = name;
      press(os, os.querySelector(`[data-os=${name}]`));
    };
    const asksMac = () => location.hash === '#install-mac';
    if (root.dataset.os === 'mac' || asksMac()) guide('mac');
    // The browser's own jump found the section still hidden, so scroll once it shows.
    addEventListener('hashchange', () => {
      if (!asksMac()) return;
      guide('mac');
      $('install-mac').scrollIntoView();
    });
    os.onclick = (e) => {
      const b = e.target.closest('button');
      if (b) guide(b.dataset.os);
    };
  }

  // The phone app's screens in its own words (mobile/src): two tabs, and a lecture opens its summary.
  const T = {
    he: {
      main: 'ראשי',
      online: 'המחשב מחובר',
      unpair: 'ביטול גישה',
      status: 'סטטוס',
      lectures: 'הרצאות',
      send: 'שליחת קבצים למחשב',
      script: 'מתמלל',
      of: '1 מתוך 2 הושלמו',
      none: 'עדיין אין סיכום',
      back: 'חזרה',
      study: 'ללמוד עם AI',
      copy: 'העתקה',
      share: 'שיתוף',
      open: 'פתיחה',
    },
    en: {
      main: 'Main',
      online: 'Computer online',
      unpair: 'Unpair',
      status: 'Status',
      lectures: 'Lectures',
      send: 'Send files to the computer',
      script: 'Transcribing',
      of: '1 of 2 done',
      none: 'No summary yet',
      back: 'Back',
      study: 'Study with AI',
      copy: 'Copy',
      share: 'Share',
      open: 'Open',
    },
  };
  // The bottom bar's tabs with the app's icons (mobile/src/screens/icons.tsx).
  const TABS = [
    ['status', 'M3 12h4l3-8 4 16 3-8h4'],
    [
      'lectures',
      'M12 6C10 4.5 7 4 4 4.5v14c3-.5 6 0 8 1.5 2-1.5 5-2 8-1.5v-14c-3-.5-6 0-8 1.5zM12 6v14',
    ],
  ];
  const UP =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3"/></svg>';
  const OUT =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>';
  const SPARKLE =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5l2 5 5 2-5 2-2 5-2-5-5-2 5-2zM19 3v4M17 5h4"/></svg>';
  const COPY =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 9h11v11H9zM5 15H4V4h11v1"/></svg>';
  const SHARE =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V3M8 7l4-4 4 4M5 12v8h14v-8"/></svg>';
  const DRIVE =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4h6l6 11-3 5H6l-3-5zM9 4l6 11M3 15h18"/></svg>';
  const DS = 'מבני נתונים',
    ALG = 'אלגוריתמים',
    GRAPHS = 'הרצאה 4 — גרפים',
    NOW = 'הרצאה 3 — חמדניים',
    SORT = 'הרצאה 1 — מיון';

  function screen(view, open = 'graphs') {
    const t = T[root.lang];
    const top = `<div class="a-title"><img src="img/icon.svg" alt="">FastStudy</div><div class="a-top"><span>${t.online}</span><em>${t.unpair}</em></div>`;
    if (view === 'read')
      return `${top}<div class="a-back"><button type="button" class="a-btn" data-go="lectures">${t.back}</button><div><b class="a-h">${open === 'graphs' ? GRAPHS : SORT}</b><p class="a-hint">${open === 'graphs' ? DS : ALG}</p></div></div><div class="a-btn main">${SPARKLE}${t.study}</div><div class="a-tiles"><div class="a-btn">${COPY}${t.copy}</div><div class="a-btn">${SHARE}${t.share}</div><div class="a-btn">${OUT}${t.open}</div><div class="a-btn">${DRIVE}Drive</div></div>${$(open).innerHTML}`;
    const bar = `<nav class="a-bar" aria-label="${t.main}">${TABS.map(([id, path]) => `<button type="button" data-go="${id}"${id === view ? ' aria-current="page"' : ''}><span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg></span>${t[id]}</button>`).join('')}</nav>`;
    if (view === 'status')
      return `${top}<div class="a-btn">${UP}${t.send}</div><span class="a-hint">${t.of}</span><div class="a-track"><i style="width:50%"></i></div><div class="a-job"><small>${ALG}</small><b>${NOW}</b><div><span class="a-chip">${t.script}</span><span>1:36</span></div></div>${bar}`;
    return `${top}<div class="a-course"><div class="a-name">${DS}</div><button type="button" data-go="read" data-open="graphs"><span>${GRAPHS}</span>${OUT}</button></div><div class="a-course"><div class="a-name">${ALG}</div><button type="button" data-go="read" data-open="sorting"><span>${SORT}</span>${OUT}</button><p><span>${NOW}</span><small>${t.none}</small></p></div>${bar}`;
  }
  const app = $('app');
  const still = document.querySelector('[data-static]');
  let view = 'lectures';
  let open = 'graphs';
  function render() {
    if (!app) return;
    app.innerHTML = screen(view, open);
    app.scrollTop = 0;
    still.innerHTML = screen('read');
  }
  app?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-go]');
    if (!b) return;
    view = b.dataset.go;
    open = b.dataset.open || open;
    render();
    // A tab keeps the focus; a screen opened from the content takes it.
    const tab = b.closest('nav') && app.querySelector('nav [aria-current]');
    (tab || app).focus({ preventScroll: true });
  });

  // Nothing of the video loads before the click; the still returns when it ends.
  const play = document.querySelector('.demo-play');
  let video = null;
  play?.setAttribute('role', 'button');
  play?.addEventListener('keydown', (e) => {
    if (e.key !== ' ') return;
    e.preventDefault();
    play.click();
  });
  play?.addEventListener('click', (e) => {
    e.preventDefault();
    video = document.createElement('video');
    video.controls = true;
    video.playsInline = true;
    video.src = `video/demo-${root.lang}.mp4`;
    video.addEventListener('ended', () => {
      const held = document.activeElement === video;
      video.replaceWith(play);
      video = null;
      if (held) play.focus();
    });
    play.replaceWith(video);
    video.focus();
    video.play().catch(() => {});
  });

  // Both languages share one timeline, so a loaded video changes file and keeps its place.
  function showVideo(lang) {
    if (!video) return;
    const at = video.currentTime;
    const playing = !video.paused;
    video.src = `video/demo-${lang}.mp4`;
    video.addEventListener('loadedmetadata', () => (video.currentTime = at), { once: true });
    if (playing) video.play().catch(() => {});
  }

  // Language: both are in the markup, so this flips the root, the alts and the labels.
  const KEY = 'faststudy-site:lang';
  // Each page carries its own English title on <title data-en>.
  const TITLES = { he: document.title, en: document.querySelector('title').dataset.en };
  const attrs = [
    ['data-alt-en', 'alt'],
    ['data-en-label', 'aria-label'],
  ].flatMap(([from, to]) =>
    [...document.querySelectorAll(`[${from}]`)].map((el) => ({
      el,
      to,
      he: el.getAttribute(to),
      en: el.getAttribute(from),
    })),
  );
  function speak(lang) {
    root.lang = lang;
    root.dir = lang === 'he' ? 'rtl' : 'ltr';
    document.title = TITLES[lang];
    attrs.forEach((a) => a.el.setAttribute(a.to, a[lang]));
    showVideo(lang);
    render();
  }
  let saved = null;
  try {
    saved = localStorage.getItem(KEY);
  } catch {}
  const asked = new URLSearchParams(location.search).get('lang');
  speak([asked, saved].find((l) => l === 'he' || l === 'en') || 'he');
  $('lang-toggle').onclick = () => {
    const next = root.lang === 'he' ? 'en' : 'he';
    speak(next);
    try {
      localStorage.setItem(KEY, next);
    } catch {}
  };
}
