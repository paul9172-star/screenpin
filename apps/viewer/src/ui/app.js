// Screenpin viewer: component rail | sandboxed preview with pins | review panel.
// Plain browser JS (no build step); embedded into the Worker by scripts/build-ui.mjs.
(() => {
  const STATES = ['default', 'loading', 'empty', 'error', 'longText'];
  const STATE_KO = { default: '기본', loading: '로딩', empty: '빈값', error: '에러', longText: '긴 글' };
  const VIEWPORTS = { desktop: { w: 1280, h: 800, label: '데스크톱' }, mobile: { w: 375, h: 812, label: '모바일' } };

  const root = document.getElementById('app');
  const runId = root.dataset.run;
  const params = new URLSearchParams(location.search);
  let token = params.get('t') || '';
  const hash = new URLSearchParams(location.hash.slice(1));

  const S = {
    data: null,
    comps: [],
    current: null,
    state: STATES.includes(hash.get('s')) ? hash.get('s') : 'default',
    viewport: 'desktop',
    commenting: false,
    pins: [],
    tab: 'pins',
    highlight: hash.get('pin') || null,
    nonce: Math.random().toString(36).slice(2),
    fileToken: '',
  };

  // ---------- helpers ----------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      // aria-* states need the literal "true"/"false" (CSS selectors and screen readers read them)
      if (k.startsWith('aria-') && typeof v === 'boolean') {
        el.setAttribute(k, String(v));
        continue;
      }
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const kid of kids.flat())
      if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  }
  async function api(path, opts) {
    const res = await fetch('/api/runs/' + runId + path, {
      ...opts,
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || '요청에 실패했습니다 (' + res.status + ')');
    return body;
  }
  function toast(msg) {
    const t = h('div', { class: 'toast', role: 'status' }, msg);
    document.body.append(t);
    setTimeout(() => t.remove(), 2600);
  }
  const savedName = () => {
    try {
      return localStorage.getItem('sp-name') || '';
    } catch {
      return '';
    }
  };
  const saveName = (n) => {
    try {
      localStorage.setItem('sp-name', n);
    } catch {}
  };
  const fmtTime = (ms) =>
    new Date(ms).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

  function renderBadge(c) {
    if (c.status !== 'ready') return h('span', { class: 'badge crit', title: c.error?.message || '' }, '🚫 폴백');
    if (c.needs_parent)
      return h('span', { class: 'badge warn', title: '부모 ' + c.needs_parent + ' 필요' }, '🧩 단독 불가');
    if (c.unstyled) return h('span', { class: 'badge warn' }, '⚠️ 스타일');
    const states = c.render?.states || [];
    const bad = states.filter((s) => s.status === 'error').length;
    if (!c.render || !c.render.checked) return h('span', { class: 'badge' }, '번들');
    return bad ? h('span', { class: 'badge crit' }, '❌ 오류 ' + bad) : h('span', { class: 'badge ok' }, '✅');
  }
  const coverage = (c) => {
    const cov = c.state_coverage || [];
    return cov.length ? cov.filter((s) => s.effective).length + '/' + cov.length : '';
  };

  // ---------- data ----------
  async function load() {
    const d = await api('');
    S.data = d;
    S.fileToken = d.fileToken;
    S.comps = d.manifest?.components || [];
    const want = hash.get('c');
    S.current = S.comps.find((c) => c.id === want) || S.comps.find((c) => c.status === 'ready') || S.comps[0] || null;
    S.pins = (await api('/pins')).pins;
    render();
    // the artifact token lives 15 minutes; refresh it for frames loaded later
    setInterval(
      async () => {
        try {
          S.fileToken = (await api('')).fileToken;
        } catch {}
      },
      10 * 60 * 1000,
    );
  }

  // ---------- frame messaging (harness protocol: set-state / state-applied, nonce checked) ----------
  let frame = null;
  window.addEventListener('message', (e) => {
    if (!frame || e.source !== frame.contentWindow) return;
    const m = e.data;
    if (!m || m.source !== 'screenpin' || m.nonce !== S.nonce) return;
    if (m.type === 'ready') sendState();
  });
  function sendState() {
    if (frame?.contentWindow)
      frame.contentWindow.postMessage({ type: 'set-state', state: S.state, nonce: S.nonce }, '*');
  }
  function frameSrc(c) {
    return (
      '/a/' +
      runId +
      '/' +
      c.bundle.path +
      '?t=' +
      encodeURIComponent(S.fileToken) +
      '&nonce=' +
      S.nonce +
      '&toolbar=0&state=' +
      S.state
    );
  }

  // ---------- render ----------
  function render() {
    root.replaceChildren(toolbar(), h('div', { class: 'main' }, rail(), canvas(), panel()));
  }

  function toolbar() {
    const d = S.data;
    const stateSeg = h(
      'div',
      { class: 'seg', role: 'group', 'aria-label': '화면 상태' },
      STATES.map((s, i) => {
        const cov = S.current && (S.current.state_coverage || []).find((x) => x.state === s);
        return h(
          'button',
          {
            type: 'button',
            'aria-pressed': S.state === s,
            class: cov && !cov.effective ? 'dim' : null,
            title: cov ? (cov.effective ? '' : '변화 없을 수 있음: ') + cov.reason : '',
            onclick: () => setState(s),
          },
          h('kbd', null, String(i + 1)),
          STATE_KO[s],
        );
      }),
    );
    const vpSeg = h(
      'div',
      { class: 'seg', role: 'group', 'aria-label': '뷰포트' },
      Object.entries(VIEWPORTS).map(([k, v]) =>
        h(
          'button',
          { type: 'button', 'aria-pressed': S.viewport === k, onclick: () => setViewport(k) },
          v.label + ' ' + v.w,
        ),
      ),
    );
    return h(
      'header',
      { class: 'bar' },
      h('span', { class: 'brand' }, 'Screenpin'),
      h(
        'span',
        { class: 'meta', title: d.run.repo + ' #' + d.run.pr },
        d.run.repo + ' #' + d.run.pr + ' · ' + d.run.sha.slice(0, 7),
      ),
      stateSeg,
      vpSeg,
      h(
        'button',
        { type: 'button', class: 'btn', 'aria-pressed': S.commenting, title: '단축키 C', onclick: toggleComment },
        S.commenting ? '📍 핀 찍는 중 (Esc)' : '📍 코멘트',
      ),
      h('span', { class: 'spacer' }),
      d.scope === 'member' ? h('button', { type: 'button', class: 'btn', onclick: share }, '게스트 초대') : null,
      // verdicts are member-only (the worker refuses guests)
      d.scope === 'member'
        ? h('button', { type: 'button', class: 'btn warn', onclick: () => verdict('changes') }, '수정 요청')
        : null,
      d.scope === 'member'
        ? h('button', { type: 'button', class: 'btn primary', onclick: () => verdict('approve') }, '승인 의사')
        : null,
    );
  }

  function rail() {
    const pinCount = (id) => S.pins.filter((p) => p.component_id === id).length;
    return h(
      'nav',
      { class: 'rail', 'aria-label': '바뀐 컴포넌트' },
      h('h2', null, '바뀐 컴포넌트 ' + S.comps.length + '개'),
      S.comps.map((c) =>
        h(
          'button',
          {
            type: 'button',
            class: 'comp',
            'aria-current': S.current && S.current.id === c.id,
            onclick: () => select(c),
          },
          h(
            'div',
            { class: 'name' },
            c.display_name,
            renderBadge(c),
            pinCount(c.id) ? h('span', { class: 'badge pin-count' }, '📍' + pinCount(c.id)) : null,
          ),
          h('div', { class: 'sub', title: c.file }, c.file + (coverage(c) ? ' · 상태 ' + coverage(c) : '')),
        ),
      ),
    );
  }

  function canvas() {
    const wrap = h('section', { class: 'canvas', 'aria-label': '미리보기' });
    const c = S.current;
    if (!c) {
      wrap.append(h('div', { class: 'empty' }, '이 PR에는 보여 줄 화면 컴포넌트가 없어요.'));
      return wrap;
    }
    const vp = VIEWPORTS[S.viewport];
    frame = h('iframe', {
      title: c.display_name + ' 미리보기',
      sandbox: 'allow-scripts',
      referrerpolicy: 'no-referrer',
      src: frameSrc(c),
    });
    frame.addEventListener('load', () => setTimeout(sendState, 50));
    const layer = h('div', { class: 'pins' + (S.commenting ? ' on' : '') });
    layer.addEventListener('click', (e) => {
      if (!S.commenting || e.target !== layer) return;
      const r = layer.getBoundingClientRect();
      openComposer(layer, ((e.clientX - r.left) / r.width) * 100, ((e.clientY - r.top) / r.height) * 100);
    });
    const mine = S.pins.filter((p) => p.component_id === c.id);
    for (const [i, p] of mine.entries()) {
      const other = p.state !== S.state || p.viewport !== vp.w;
      layer.append(
        h(
          'button',
          {
            type: 'button',
            class: 'pin' + (other ? ' other' : '') + (S.highlight === p.id ? ' hl' : ''),
            style: 'left:' + p.x + '%;top:' + p.y + '%',
            title: p.author + ': ' + p.body,
            'aria-label': '핀 ' + (i + 1) + ' (' + STATE_KO[p.state] + ', ' + p.viewport + 'px)',
            onclick: (e) => {
              e.stopPropagation();
              focusPin(p);
            },
          },
          h('span', null, String(i + 1)),
        ),
      );
    }
    const box = h('div', { class: 'frame', style: 'width:' + vp.w + 'px;height:' + vp.h + 'px' }, frame, layer);
    const stage = h('div', { class: 'stage' }, box);
    wrap.append(stage);
    // scale the frame down to the available width (pins use percentages, so they stay put)
    requestAnimationFrame(() => {
      const avail = wrap.clientWidth - 48;
      const scale = Math.min(1, avail / vp.w);
      stage.style.transform = 'scale(' + scale + ')';
      stage.style.height = vp.h * scale + 'px';
      stage.style.width = vp.w + 'px';
    });
    return wrap;
  }

  function openComposer(layer, x, y) {
    for (const n of layer.querySelectorAll('.pop')) n.remove();
    const text = h('textarea', {
      'aria-label': '코멘트',
      placeholder: '무엇이 문제인가요? 예: 빈 화면에 다음 행동 버튼이 없어요',
    });
    const name = h('input', { 'aria-label': '이름', placeholder: '이름', value: S.data.name || savedName() });
    const save = h('button', { type: 'button', class: 'btn primary' }, '저장');
    const pop = h(
      'div',
      { class: 'pop', style: 'left:' + Math.min(x, 70) + '%;top:' + Math.min(y + 2, 80) + '%' },
      h(
        'div',
        { class: 'muted' },
        STATE_KO[S.state] + ' · ' + VIEWPORTS[S.viewport].w + 'px · ' + x.toFixed(1) + '%, ' + y.toFixed(1) + '%',
      ),
      text,
      name,
      h(
        'div',
        { class: 'row' },
        h('button', { type: 'button', class: 'btn', onclick: () => pop.remove() }, '취소'),
        save,
      ),
    );
    pop.addEventListener('click', (e) => e.stopPropagation());
    save.addEventListener('click', async () => {
      if (!text.value.trim() || !name.value.trim()) return toast('코멘트와 이름을 입력해 주세요');
      save.disabled = true;
      try {
        saveName(name.value.trim());
        const { pin } = await api('/pins', {
          method: 'POST',
          body: JSON.stringify({
            componentId: S.current.id,
            state: S.state,
            viewport: VIEWPORTS[S.viewport].w,
            x,
            y,
            body: text.value,
            author: name.value.trim(),
          }),
        });
        S.pins.push({ ...pin, created_at: Date.now() });
        S.highlight = pin.id;
        S.tab = 'pins';
        S.commenting = false;
        render();
        toast(
          pin.sync_state === 'synced'
            ? 'PR에도 코멘트를 남겼어요'
            : pin.sync_state === 'failed'
              ? '저장했지만 PR 동기화에 실패했어요'
              : '저장했어요',
        );
      } catch (err) {
        save.disabled = false;
        toast(err.message);
      }
    });
    layer.append(pop);
    text.focus();
  }

  function panel() {
    const c = S.current;
    const tabs = [
      ['pins', '코멘트 ' + (c ? S.pins.filter((p) => p.component_id === c.id).length : 0)],
      ['check', '체크리스트'],
      ['info', '정보'],
    ];
    const body = h('div', { class: 'tabbody', role: 'tabpanel' });
    if (!c) body.append(h('div', { class: 'empty' }, '—'));
    else if (S.tab === 'pins') {
      const list = S.pins.filter((p) => p.component_id === c.id);
      if (!list.length)
        body.append(h('div', { class: 'empty' }, '아직 코멘트가 없어요. 위의 📍 코멘트를 눌러 화면을 클릭하세요.'));
      for (const [i, p] of list.entries())
        body.append(
          h(
            'div',
            { class: 'item click', onclick: () => focusPin(p) },
            h(
              'div',
              null,
              h('span', { class: 'who' }, i + 1 + '. ' + p.author),
              ' ',
              h('span', { class: 'badge' }, p.author_kind === 'guest' ? '게스트' : '멤버'),
              ' ',
              p.sync_state === 'synced'
                ? h('span', { class: 'badge ok' }, 'PR 동기화')
                : p.sync_state === 'failed'
                  ? h('span', { class: 'badge crit' }, '동기화 실패')
                  : null,
            ),
            h('div', { class: 'when' }, STATE_KO[p.state] + ' · ' + p.viewport + 'px · ' + fmtTime(p.created_at)),
            h('p', null, p.body),
          ),
        );
    } else if (S.tab === 'check') {
      const items = (S.data.manifest?.checklist || []).filter(
        (f) => f.component === c.display_name || f.file === c.file,
      );
      if (!items.length) body.append(h('div', { class: 'empty' }, '이 컴포넌트에 대한 지적이 없어요.'));
      const sev = { high: '🔴', medium: '🟡', low: '🟢' };
      for (const f of items)
        body.append(
          h(
            'div',
            { class: 'item' },
            h('div', { class: 'who' }, (sev[f.severity] || '') + ' ' + f.title),
            h('div', { class: 'when' }, f.file + ':' + f.line),
            h('p', null, f.suggestion),
          ),
        );
    } else {
      const states = c.render?.states || [];
      body.append(
        h(
          'dl',
          null,
          h('dt', null, '파일'),
          h('dd', null, c.file),
          h('dt', null, '상태'),
          h('dd', null, c.status === 'ready' ? '렌더됨' : '폴백 — ' + (c.error?.message || c.classify_reason || '')),
          c.wrapped_by ? [h('dt', null, '감싼 부모'), h('dd', null, c.wrapped_by)] : null,
          c.needs_parent
            ? [
                h('dt', null, '필요한 부모'),
                h('dd', null, c.needs_parent + ' — screenpin.config.ts의 decorator로 해결할 수 있어요'),
              ]
            : null,
          states.length
            ? [
                h('dt', null, '렌더 확인'),
                h(
                  'dd',
                  null,
                  states
                    .map((s) => STATE_KO[s.state] + ' ' + (s.status === 'ok' ? '✓' : s.status === 'blank' ? '○' : '✗'))
                    .join(' · '),
                ),
              ]
            : null,
          (c.warnings || []).length ? [h('dt', null, '경고'), h('dd', null, c.warnings.join(' / '))] : null,
        ),
      );
      for (const s of states.filter((x) => x.status === 'error' && x.message))
        body.append(
          h('div', { class: 'item' }, h('div', { class: 'who' }, STATE_KO[s.state] + ' 오류'), h('p', null, s.message)),
        );
      body.append(
        h(
          'div',
          { class: 'item' },
          h('div', { class: 'who' }, '보관'),
          h('p', null, fmtTime(S.data.run.expiresAt) + '에 화면과 코멘트가 자동으로 지워져요.'),
          S.data.scope === 'member'
            ? h('button', { type: 'button', class: 'btn warn', onclick: deleteRun }, '이 실행 지금 지우기')
            : null,
        ),
      );
    }
    return h(
      'aside',
      { class: 'panel', 'aria-label': '검토' },
      h(
        'div',
        { class: 'tabs', role: 'tablist' },
        tabs.map(([k, label]) =>
          h(
            'button',
            {
              type: 'button',
              role: 'tab',
              'aria-selected': S.tab === k,
              onclick: () => {
                S.tab = k;
                render();
              },
            },
            label,
          ),
        ),
      ),
      body,
    );
  }

  // ---------- actions ----------
  function setState(s) {
    if (S.state === s) return;
    S.state = s;
    // switch inside the frame without reloading; re-render chrome only
    sendState();
    const keepFrame = frame;
    render();
    if (keepFrame) {
      const box = document.querySelector('.frame');
      box.replaceChild(keepFrame, box.querySelector('iframe'));
      frame = keepFrame;
    }
  }
  function setViewport(k) {
    S.viewport = k;
    render();
  }
  function select(c) {
    S.current = c;
    S.highlight = null;
    S.commenting = false;
    history.replaceState(null, '', '#c=' + encodeURIComponent(c.id) + '&s=' + S.state);
    render();
  }
  function toggleComment() {
    S.commenting = !S.commenting;
    const layer = document.querySelector('.pins');
    if (layer) layer.classList.toggle('on', S.commenting);
    const btn = document.querySelector('.bar .btn[aria-pressed]');
    if (btn) {
      btn.setAttribute('aria-pressed', String(S.commenting));
      btn.textContent = S.commenting ? '📍 핀 찍는 중 (Esc)' : '📍 코멘트';
    }
  }
  function focusPin(p) {
    S.highlight = p.id;
    S.state = p.state;
    S.viewport = p.viewport <= 500 ? 'mobile' : 'desktop';
    S.tab = 'pins';
    render();
  }
  // ---------- guest links: create, copy, revoke ----------
  async function share() {
    const dlg = h('dialog', { class: 'share', 'aria-label': '게스트 초대 링크' });
    const name = h('input', { type: 'text', placeholder: '초대할 분 이름 (선택)', maxlength: '60' });
    const days = h(
      'select',
      { 'aria-label': '유효 기간' },
      [1, 7, 14, 30].map((d) => h('option', { value: String(d), selected: d === 7 }, d + '일')),
    );
    const list = h('ul', { class: 'links' });
    const close = () => {
      dlg.close();
      dlg.remove();
    };
    async function refresh() {
      try {
        const { links } = await api('/guest-links');
        list.replaceChildren(
          ...(links.length ? links : [null]).map((l) =>
            l
              ? h(
                  'li',
                  { class: l.revoked_at ? 'off' : '' },
                  h('span', { class: 'who' }, l.name || '(이름 없음)'),
                  h(
                    'span',
                    { class: 'when' },
                    l.revoked_at
                      ? '취소됨 · ' + fmtTime(l.revoked_at)
                      : l.expires_at < Date.now()
                        ? '만료됨'
                        : '~' + fmtTime(l.expires_at) + '까지',
                  ),
                  !l.revoked_at && l.expires_at > Date.now()
                    ? h(
                        'button',
                        {
                          type: 'button',
                          class: 'btn warn',
                          onclick: async () => {
                            const what = l.kind === 'pr' ? 'PR 댓글에 달린 링크' : (l.name || '이') + ' 링크';
                            if (!confirm(what + '를 취소할까요? 이 링크로는 더 이상 열 수 없어요.')) return;
                            try {
                              await api('/guest-links/' + l.id, { method: 'DELETE' });
                              toast('링크를 취소했어요');
                              refresh();
                            } catch (err) {
                              toast(err.message);
                            }
                          },
                        },
                        '취소',
                      )
                    : null,
                )
              : h('li', { class: 'empty' }, '아직 만든 게스트 링크가 없어요'),
          ),
        );
      } catch (err) {
        list.replaceChildren(h('li', { class: 'empty' }, err.message));
      }
    }
    async function create() {
      try {
        const res = await api('/guest-links', {
          method: 'POST',
          body: JSON.stringify({ days: Number(days.value), name: name.value.trim() || undefined }),
        });
        try {
          await navigator.clipboard.writeText(res.url);
          toast('게스트 링크를 복사했어요 (' + res.days + '일간 유효)');
        } catch {
          prompt('게스트 링크 (' + res.days + '일간 유효)', res.url);
        }
        name.value = '';
        refresh();
      } catch (err) {
        toast(err.message);
      }
    }
    dlg.append(
      h('h2', null, '게스트 초대'),
      h('p', { class: 'hint' }, '링크를 받은 사람은 로그인 없이 보고 핀을 남길 수 있어요. 언제든 취소할 수 있어요.'),
      h(
        'div',
        { class: 'row' },
        name,
        days,
        h('button', { type: 'button', class: 'btn primary', onclick: create }, '링크 만들고 복사'),
      ),
      list,
      h('div', { class: 'row end' }, h('button', { type: 'button', class: 'btn', onclick: close }, '닫기')),
    );
    dlg.addEventListener('cancel', close);
    document.body.append(dlg);
    dlg.showModal();
    refresh();
  }
  async function deleteRun() {
    if (!confirm('이 PR 실행의 화면·코멘트·게스트 링크를 모두 지울까요? 되돌릴 수 없어요. (PR에 달린 댓글은 남아요)'))
      return;
    try {
      await api('', { method: 'DELETE' });
      root.replaceChildren(h('div', { class: 'empty' }, '실행을 지웠어요. 이 링크는 더 이상 열리지 않아요.'));
    } catch (err) {
      toast(err.message);
    }
  }
  async function verdict(kind) {
    const author = S.data.name || savedName() || prompt('이름을 입력해 주세요', '');
    if (!author) return;
    const note =
      prompt(
        kind === 'approve' ? '남길 말 (선택)' : '무엇을 고쳐야 하나요? (선택, 핀 코멘트와 함께 PR에 남아요)',
        '',
      ) || '';
    try {
      saveName(author);
      await api('/verdict', { method: 'POST', body: JSON.stringify({ verdict: kind, author, note }) });
      toast(kind === 'approve' ? 'PR에 승인 의사를 남겼어요' : 'PR에 수정 요청을 남겼어요');
    } catch (err) {
      toast(err.message);
    }
  }

  window.addEventListener('keydown', (e) => {
    if (e.target && /INPUT|TEXTAREA/.test(e.target.tagName)) return;
    const i = Number(e.key) - 1;
    if (i >= 0 && i < STATES.length) setState(STATES[i]);
    else if (e.key === 'c' || e.key === 'C') toggleComment();
    else if (e.key === 'Escape' && S.commenting) toggleComment();
  });

  if (root.dataset.ok !== 'true') {
    root.replaceChildren(
      h(
        'div',
        { class: 'notice' },
        h('h1', null, '링크가 만료됐거나 올바르지 않아요'),
        h(
          'p',
          { class: 'muted' },
          'PR 코멘트의 최신 링크로 다시 열거나, 링크를 보낸 분께 새 초대 링크를 요청해 주세요.',
        ),
      ),
    );
    return;
  }
  function passwordGate(message) {
    const input = h('input', { type: 'password', placeholder: '비밀번호', autocomplete: 'current-password' });
    const note = h('p', { class: 'muted' }, message || '이 링크는 비밀번호로 보호돼 있어요.');
    const submit = h(
      'button',
      {
        class: 'btn primary',
        onclick: async () => {
          try {
            const r = await api('/unlock', { method: 'POST', body: JSON.stringify({ password: input.value }) });
            if (r.token) token = r.token;
            await load();
          } catch (err) {
            note.textContent = err.message;
          }
        },
      },
      '열기',
    );
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit.click();
    });
    root.replaceChildren(h('div', { class: 'notice' }, h('h1', null, '비밀번호를 입력해 주세요'), note, input, submit));
    input.focus();
  }
  if (root.dataset.locked === 'true') passwordGate();
  else
    load().catch((err) =>
      root.replaceChildren(
        h('div', { class: 'notice' }, h('h1', null, '불러오지 못했어요'), h('p', { class: 'muted' }, err.message)),
      ),
    );
})();
