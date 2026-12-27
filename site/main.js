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

  // The phone app's screens in its own words (mobile/src): Home with each course's current lecture and
  // a search, a course's own page, Status, and a summary. Offline and Settings are left out.
  const T = {
    he: {
      main: 'ראשי',
      home: 'בית',
      status: 'סטטוס',
      search: 'חיפוש בסיכומים',
      clear: 'ניקוי החיפוש',
      found: 'לא נמצאו תוצאות',
      all: 'כל ההרצאות',
      count: (done, total) => `${done} מתוך ${total} הושלמו`,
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
      home: 'Home',
      status: 'Status',
      search: 'Search summaries',
      clear: 'Clear search',
      found: 'Nothing found',
      all: 'All lectures',
      count: (done, total) => `${done} of ${total} done`,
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
  const icon = (path) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
  // The bottom bar's tabs with the app's icons (mobile/src/screens/icons.tsx).
  const TABS = [
    ['home', 'M4 11l8-7 8 7v9h-5v-6H9v6H4z'],
    ['status', 'M3 12h4l3-8 4 16 3-8h4'],
  ];
  const UP = icon('M12 16V4M7 9l5-5 5 5M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3');
  const OUT = icon('M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5');
  const SPARKLE = icon('M11 5l2 5 5 2-5 2-2 5-2-5-5-2 5-2zM19 3v4M17 5h4');
  const COPY = icon('M9 9h11v11H9zM5 15H4V4h11v1');
  const SHARE = icon('M12 15V3M8 7l4-4 4 4M5 12v8h14v-8');
  const DRIVE = icon('M9 4h6l6 11-3 5H6l-3-5zM9 4l6 11M3 15h18');
  const SEARCH = icon('M11 4a7 7 0 1 0 0 14 7 7 0 1 0 0-14M16 16l5 5');
  const CLEAR = icon('M6 6l12 12M18 6L6 18');
  const CHECK = icon('M5 13l4 4L19 7');
  const FORWARD = icon('M9 6l6 6-6 6');
  const mark = (done) => `<span class="a-mark${done ? ' on' : ''}">${done ? CHECK : ''}</span>`;
  // The last opened course comes first; a lecture's summary is the template of that id.
  const COURSES = [
    { name: 'מבני נתונים', lectures: [{ name: 'הרצאה 4 — גרפים', summary: 'graphs' }] },
    {
      name: 'אלגוריתמים',
      lectures: [
        { name: 'הרצאה 1 — מיון', summary: 'sorting', done: true },
        { name: 'הרצאה 3 — חמדניים' },
      ],
    },
  ];
  const ALL = COURSES.flatMap((course, c) =>
    course.lectures.map((lecture, l) => ({ ...lecture, course: c, at: `${c}.${l}` })),
  );
  const lectureAt = (at) => ALL.find((lecture) => lecture.at === at);
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  // The text with each match of the words marked, as the app's search marks it.
  const marked = (text, words) => {
    const at = text.toLowerCase().indexOf(words.toLowerCase());
    if (at < 0) return esc(text);
    const end = at + words.length;
    return `${esc(text.slice(0, at))}<mark>${esc(text.slice(at, end))}</mark>${marked(text.slice(end), words)}`;
  };

  // A lecture's name, which opens its summary; without one it says so, and opens nothing.
  function lectureButton(lecture, end, t, snippet = '', name = lecture.name) {
    if (!lecture.summary) return `<p><span>${name}</span><small>${t.none}</small></p>`;
    return `<button type="button" data-go="read" data-at="${lecture.at}"${snippet ? ' class="found"' : ''}>${end}${snippet}</button>`;
  }
  function results(words, t) {
    if (!words) return '';
    const hits = COURSES.map((course, c) => {
      const rows = ALL.filter((l) => l.course === c)
        .map((lecture) => {
          const text = lecture.summary ? $(lecture.summary).content : null;
          const blocks = text ? [...text.querySelectorAll('h4, h5, li, p')] : [];
          const block = blocks.find((b) =>
            b.textContent.toLowerCase().includes(words.toLowerCase()),
          );
          const named = lecture.name.toLowerCase().includes(words.toLowerCase());
          if (!block && !named) return '';
          const snippet = block ? `<span>${marked(block.textContent, words)}</span>` : '';
          const name = marked(lecture.name, words);
          return lectureButton(lecture, `<b>${name}</b>`, t, snippet, name);
        })
        .join('');
      return rows && `<div class="a-course"><div class="a-name">${course.name}</div>${rows}</div>`;
    }).join('');
    return hits || `<p class="a-lead" role="status">${t.found}</p>`;
  }

  const title = `<div class="a-title"><img src="img/icon.svg" alt="">FastStudy</div>`;
  const app = $('app');
  const still = document.querySelector('[data-static]');
  // Where the demo stands: the tab, the course page or summary over Home, and what Home holds.
  let view = 'home';
  let course = null;
  let at = '0.0';
  let from = 'home';
  let query = '';
  const opened = new Set([0]);

  function screen(view, read = at) {
    const t = T[root.lang];
    if (view === 'read') {
      const lecture = lectureAt(read);
      return `${title}<div class="a-back"><button type="button" class="a-btn" data-go="${from}">${t.back}</button><div><b class="a-h">${lecture.name}</b><p class="a-hint">${COURSES[lecture.course].name}</p></div>${mark(lecture.done)}</div><div class="a-btn main">${SPARKLE}${t.study}</div><div class="a-tiles"><div class="a-btn">${COPY}${t.copy}</div><div class="a-btn">${SHARE}${t.share}</div><div class="a-btn">${OUT}${t.open}</div><div class="a-btn">${DRIVE}Drive</div></div>${$(lecture.summary).innerHTML}`;
    }
    if (view === 'course') {
      const { name, lectures } = COURSES[course];
      const done = lectures.filter((l) => l.done).length;
      const count = done
        ? `<span class="a-count" role="img" aria-label="${t.count(done, lectures.length)}">${mark(true)}<bdi dir="ltr">${done}/${lectures.length}</bdi></span>`
        : '';
      const rows = ALL.filter((l) => l.course === course)
        .map(
          (l) =>
            `<div class="a-row">${mark(l.done)}${lectureButton(l, `<span>${l.name}</span>${OUT}`, t)}</div>`,
        )
        .join('');
      return `${title}<div class="a-back"><button type="button" class="a-btn" data-go="home">${t.back}</button><b class="a-h">${name}</b>${count}</div><div class="a-course">${rows}</div>`;
    }
    const bar = `<nav class="a-bar" aria-label="${t.main}">${TABS.map(([id, path]) => `<button type="button" data-go="${id}"${id === view ? ' aria-current="page"' : ''}><span>${icon(path)}</span>${t[id]}</button>`).join('')}</nav>`;
    if (view === 'status')
      return `${title}<div class="a-btn">${UP}${t.send}</div><span class="a-hint">${t.of}</span><div class="a-track"><i style="width:50%"></i></div><div class="a-job"><small>${COURSES[1].name}</small><b>${COURSES[1].lectures[1].name}</b><div><span class="a-chip">${t.script}</span><span>1:36</span></div></div>${bar}`;
    // Each card: the course's first lecture not done yet, and the way to all of them.
    const cards = COURSES.map(({ name }, c) => {
      const current = ALL.find((l) => l.course === c && !l.done);
      return `<details class="a-course a-current" data-course="${c}"${opened.has(c) ? ' open' : ''}><summary class="a-name">${name}</summary>${lectureButton(current, `<span>${current.name}</span>${FORWARD}`, t)}<button type="button" class="a-all" data-go="course" data-course="${c}"><span>${t.all}</span>${FORWARD}</button></details>`;
    }).join('');
    return `${title}<form class="a-search" role="search"><label>${SEARCH}<input type="search" aria-label="${t.search}" placeholder="${t.search}" autocomplete="off" spellcheck="false" value="${esc(query).replace(/"/g, '&quot;')}"></label><button type="button" data-clear aria-label="${t.clear}"${query ? '' : ' hidden'}>${CLEAR}</button></form><div class="a-cards"${query.trim() ? ' hidden' : ''}>${cards}</div><div class="a-found">${results(query.trim(), t)}</div>${bar}`;
  }
  function render() {
    if (!app) return;
    app.innerHTML = screen(view);
    app.scrollTop = 0;
    still.innerHTML = screen('read', '0.0');
  }
  // A keystroke redraws the results only, so the field keeps its focus.
  function search(words) {
    query = words;
    const t = T[root.lang];
    app.querySelector('[data-clear]').hidden = !query;
    app.querySelector('.a-cards').hidden = !!query.trim();
    app.querySelector('.a-found').innerHTML = results(query.trim(), t);
  }
  app?.addEventListener('input', (e) => search(e.target.value));
  app?.addEventListener('submit', (e) => {
    e.preventDefault();
    e.target.querySelector('input').blur();
  });
  // A card the user opened or closed stays so on the way back to Home; toggle does not bubble.
  app?.addEventListener(
    'toggle',
    (e) => {
      const c = Number(e.target.dataset.course);
      if (e.target.open) opened.add(c);
      else opened.delete(c);
    },
    true,
  );
  app?.addEventListener('click', (e) => {
    if (e.target.closest('[data-clear]')) {
      search('');
      app.querySelector('input').value = '';
      app.querySelector('input').focus();
      return;
    }
    const b = e.target.closest('[data-go]');
    if (!b) return;
    const next = b.dataset.go;
    // A tab leaves the search; a summary goes back to where it was opened.
    if (b.closest('nav')) query = '';
    if (next === 'read') {
      from = view;
      at = b.dataset.at;
    }
    if (b.dataset.course) course = Number(b.dataset.course);
    view = next;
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
