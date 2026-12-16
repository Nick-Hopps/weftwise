import React, { useState, useRef, useEffect, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Ctx, useDesk, B, I, Tabs, Modal, Mark, Ring, Splitter, clamp, cx, initialTasks } from './ui';
import { docs as seed, spaces, neighbors, modes, routes, sources, colors } from './data';
import { Explore, MapPage } from './explore';
import { Reader, RightRail, SourcePane, Editor } from './reader';
import { SwitchSpace, Search, Settings, Guide, AI, Shortcuts, TaskPopover } from './overlays';
import { Shelf, Ingest, Management } from './manage';

const key = 'weftwise-design-20261216-v3';
const initial = {
  space: 0,
  spaces,
  theme: 0,
  left: 256,
  right: 304,
  collapsed: false,
  rail: null,
  ratio: 50,
  progress: { 0: 100, 1: 100, 2: 100, 3: 42, 6: 68, 10: 24, 16: 52, 19: 37 },
  positions: {},
  readOrder: [3, 6, 10, 16, 19],
  updates: [1, 2],
  font: 0,
  size: 18,
  leading: 1.9,
  measure: 740,
  motion: false,
  tasks: initialTasks,
  drafts: {},
  edits: {},
  notes: {},
  marks: {},
  conversations: {},
  texts: {},
  box: { w: 398, h: 506 },
  shelf: 0,
  added: [],
  fixed: [],
  settings: {},
  lastColor: 0,
};
const transient = {
  quoteSource: '',
  modal: '',
  pop: '',
  mode: 0,
  tab: 0,
  split: false,
  drawer: false,
  ai: '',
  quote: '',
  anchor: null,
  configTab: 1,
  toast: '',
  q: '',
  view: 0,
  tag: '',
  index: 0,
  focus: 3,
  back: [],
  future: [],
  highlight: '',
  compare: false,
};
function load() {
  try {
    return { ...initial, ...JSON.parse(localStorage.getItem(key)) };
  } catch {
    return initial;
  }
}
function App() {
  const [db, save] = useState(load);
  const [prompt, showPrompt] = useState(null);
  const approve = (text, ok) => showPrompt({ text, ok });
  const storage = useRef(true);
  const [s, set] = useState(() => {
    const doc = seed.find((d) => location.hash === '#doc-' + d.id);
    return { ...transient, page: doc ? 'article' : 'home', id: doc?.id ?? 3 };
  });
  useEffect(() => {
    const doc = seed.find((d) => location.hash === '#doc-' + d.id);
    if (doc) save((x) => ({ ...x, space: doc.space }));
  }, []);
  const [vp, resize] = useState([innerWidth, innerHeight]),
    [width, height] = vp;
  const patch = (u) => set((v) => ({ ...v, ...(typeof u === 'function' ? u(v) : u) }));
  const pref = (u) => save((v) => ({ ...v, ...(typeof u === 'function' ? u(v) : u) }));
  const main = useRef(),
    timer = useRef(),
    resume = useRef(0);
  const toast = (msg) => {
    patch({ toast: msg });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => patch({ toast: '' }), 2600);
  };
  const { page, id, mode, split, ai, modal, pop } = s,
    space = db.space;
  const all = [...seed, ...db.added].filter((d) => db.spaces[d.space]);
  const pages = all.filter((d) => d.space === space),
    doc = all.find((d) => d.id === id) || pages[0] || seed[3];
  const work = db.spaces[space] || spaces[0],
    mobile = width < 1024,
    article = page === 'article',
    edit = page === 'editor';
  const [night, system] = useState(() => matchMedia('(prefers-color-scheme:dark)').matches);
  useEffect(() => {
    const query = matchMedia('(prefers-color-scheme:dark)'),
      update = () => system(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  const dark = db.theme === 1 || (db.theme === 2 && night);
  const minNav = 200,
    nav = clamp(db.left, minNav, Math.min(380, width - 680)),
    panel = clamp(db.right, 280, 360);
  const dock = ai === 'dock' && !split && !edit && width >= 1280;
  const navVisible =
    !mobile && !mode && !split && page !== 'map' && !db.collapsed && (!dock || width - nav - 400 >= 670);
  const floating = mobile || (width < 1280 && mode !== 1);
  const showPanel =
    article &&
    !split &&
    !dock &&
    mode !== 2 &&
    ((mode === 1 && !mobile) || (floating ? s.drawer : (db.rail ?? width >= 1440)));
  const modalOpen = (x) => patch({ modal: x, pop: '', q: '', drawer: false });
  const close = () => patch({ modal: '', pop: '', q: '' });
  const remember = () => ({
    page,
    id,
    space,
    readingTop: main.current?.querySelector('.read-scroll')?.scrollTop,
    top: main.current?.scrollTop || 0,
    tag: s.tag,
    index: s.index,
    focus: s.focus,
  });
  const go = (page, id = s.id, opt = {}) => {
    const target =
      opt.space ??
      (page === 'article' || page === 'editor' ? all.find((d) => d.id === id)?.space : undefined) ??
      space;
    const changed = target !== space;
    if (changed) pref({ space: target });
    resume.current = opt.top ?? 0;
    const restore = opt.restore && db.progress[id] !== 100;
    const newdoc = all.find((d) => d.id === id);
    patch({
      page,
      id,
      mode: 0,
      split: false,
      drawer: false,
      modal: '',
      pop: '',
      q: '',
      highlight: '',
      compare: false,
      tab: 0,
      index: 0,
      tag: '',
      view: 0,
      readingTop: null,
      exampleState: '',
      back: [...s.back, remember()].slice(-40),
      future: [],
      anchor: changed ? null : s.anchor,
      quote: changed ? '' : s.quote,
      quoteSource: opt.quote ? newdoc?.title : changed ? '' : s.quoteSource,
      ai: changed ? '' : (page === 'editor' || page === 'map') && ai === 'dock' ? 'min' : ai,
      focus: changed ? (all.find((d) => d.space === target)?.id ?? 3) : s.focus,
      ...opt,
      restore,
      entry: Date.now(),
    });
    if (page === 'article' && newdoc)
      pref((v) => ({ readOrder: [id, ...v.readOrder.filter((i) => i !== id)] }));
  };
  const historyMove = (forward) => {
    const from = forward ? 'future' : 'back',
      to = forward ? 'back' : 'future',
      last = s[from].at(-1);
    if (last)
      go(last.page, last.id, { ...last, [from]: s[from].slice(0, -1), [to]: [...s[to], remember()] });
  };
  const changeSpace = (i) =>
    go('home', all.find((d) => d.space === i)?.id ?? 3, {
      space: i,
      focus: all.find((d) => d.space === i)?.id ?? 3,
    });
  const toggleRight = () => {
    if (dock) {
      patch({ ai: 'min' });
      return;
    }
    if (mode && !mobile) {
      patch({ mode: mode === 2 ? 1 : 2 });
      return;
    }
    if (floating) patch({ drawer: !s.drawer });
    else pref({ rail: !showPanel });
  };
  const toggleLeft = () => {
    if (!mobile && (split || page === 'map')) return;
    if (dock && !navVisible && width - nav - 400 < 670) {
      patch({ ai: 'float', mode: 0 });
      pref({ collapsed: false });
      return;
    }
    if (mobile) patch({ pop: pop === 'nav' ? '' : 'nav' });
    else if (mode) patch({ mode: 0 });
    else pref({ collapsed: !db.collapsed });
  };
  const changeMode = (m) =>
    patch({ mode: m === mode ? 0 : m, drawer: false, ai: m === 2 && ai ? 'min' : dock ? 'float' : ai });
  const ask = (quote = '', anchor = null) =>
    patch({
      ai: dock ? 'dock' : 'float',
      quote,
      anchor,
      pop: '',
      modal: '',
      drawer: false,
      quoteSource: quote && article ? doc.title : '',
    });
  const toggleTheme = () => pref({ theme: dark ? 0 : 1 });
  const startTask = (title, type = '采集', id = doc.id, target = space) => {
    pref((v) => ({ tasks: [{ title, type, step: 0, space: target, id, info: '等待处理' }, ...v.tasks] }));
    toast('已加入模拟任务队列');
  };
  const inProgress = db.tasks.some((t) => t.step >= 0 && t.step < 5);
  useEffect(() => {
    if (!inProgress) return;
    const interval = setInterval(
      () =>
        pref((v) => ({
          tasks: v.tasks.map((t) =>
            t.step >= 0 && t.step < 5
              ? { ...t, step: t.step + 1, info: t.step === 4 ? '模拟完成 · 查看示例页面' : t.info }
              : t,
          ),
        })),
      1700,
    );
    return () => clearInterval(interval);
  }, [inProgress]);
  useEffect(() => {
    if (!storage.current) return;
    try {
      localStorage.setItem(key, JSON.stringify(db));
    } catch {
      storage.current = false;
    }
  }, [db]);
  useEffect(() => {
    const update = () => resize([innerWidth, innerHeight]);
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  useEffect(() => {
    patch({ drawer: false, pop: '' });
    if (mobile) patch({ mode: 0 });
  }, [mobile, floating]);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.classList.toggle('reduced', db.motion);
  }, [dark, db.motion]);
  useLayoutEffect(() => {
    if (main.current) main.current.scrollTop = resume.current;
  }, [s.entry]);
  useEffect(() => {
    const keys = (e) => {
      if (e.isComposing || e.defaultPrevented) return;
      const k = e.key.toLowerCase(),
        mod = e.metaKey || e.ctrlKey;
      if (k === 'escape') {
        if (document.querySelector('dialog[open]')) return;
        if (pop) close();
        else if (s.drawer) patch({ drawer: false });
        else if (ai && ai !== 'min') patch({ ai: 'min' });
        else if (split) patch({ split: false });
        else if (mode) patch({ mode: 0 });
        else if (page === 'map') historyMove(false);
        return;
      }
      if (!mod || modal || document.querySelector('dialog[open]')) return;
      if (edit && k === 's') {
        e.preventDefault();
        document.querySelector('[data-save]')?.click();
        return;
      }
      if (e.target.closest?.('input,textarea,[contenteditable]')) return;
      const fn = {
        k: () => modalOpen('search'),
        o: () => modalOpen('spaces'),
        ',': () => modalOpen('settings'),
        '/': () => modalOpen('keys'),
        b: e.shiftKey && article ? toggleRight : toggleLeft,
        a: e.shiftKey && (() => ask()),
        i: e.shiftKey && (() => go('ingest')),
        f: e.shiftKey && article && !split && !mobile && (() => changeMode(2)),
        e: article && (() => go('editor')),
      }[k];
      if (fn) {
        e.preventDefault();
        fn();
      }
    };
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  });
  const reset = () => {
    save(initial);
    set({ ...transient, page: 'home', id: 3, entry: Date.now() });
    resume.current = 0;
    toast('已恢复初始样本');
  };
  const ctx = {
    ...s,
    db,
    pref,
    patch,
    approve,
    modalOpen,
    close,
    toast,
    go,
    historyMove,
    changeSpace,
    ask,
    toggleTheme,
    toggleLeft,
    toggleRight,
    changeMode,
    startTask,
    reset,
    main,
    width,
    height,
    mobile,
    dark,
    space,
    work,
    all,
    pages,
    doc,
    article,
    edit,
    navVisible,
    showPanel,
    dock,
    floating,
  };
  return (
    <Ctx.Provider value={ctx}>
      <div
        className="app"
        style={{
          '--fs': db.size + 'px',
          '--lh': db.leading,
          '--measure': db.measure + 'px',
          '--reading': db.font ? 'var(--sans)' : 'var(--serif)',
        }}
      >
        {(navVisible || pop === 'nav') && (
          <>
            <aside
              className={cx('sidebar', mobile && 'overlay')}
              style={{ width: mobile ? 'min(310px,88vw)' : nav }}
            >
              <Sidebar key={space} />
            </aside>
            {!mobile && (
              <Splitter
                label="调整导航宽度"
                min={minNav}
                max={Math.min(380, width - 680)}
                value={nav}
                reset={256}
                set={(left) => pref({ left })}
              />
            )}
          </>
        )}
        <div className={cx('frame', dock && 'docked')}>
          <Header />
          <div className="workspace">
            <main
              ref={main}
              id="main"
              key={s.entry || 'first'}
              className={cx('page', page, mode === 2 && 'focus')}
            >
              {page === 'home' ? (
                <Explore />
              ) : page === 'map' ? (
                <MapPage />
              ) : article ? (
                <Reader />
              ) : edit ? (
                <Editor />
              ) : page === 'spaces' ? (
                <Shelf />
              ) : page === 'ingest' ? (
                <Ingest />
              ) : page === 'source' ? (
                <SourcePane />
              ) : (
                <Management />
              )}
            </main>
            {showPanel && (
              <>
                {floating ? (
                  <div className="scrim" onClick={toggleRight} />
                ) : (
                  <Splitter
                    label="调整阅读助手宽度"
                    value={panel}
                    min={280}
                    max={360}
                    sign={-1}
                    reset={304}
                    set={(right) => pref({ right })}
                  />
                )}
                <aside style={{ width: panel }} className={cx('rail', floating && 'overlay')}>
                  <RightRail />
                </aside>
              </>
            )}
          </div>
        </div>
        {pop && <div className="backdrop" onClick={() => patch({ pop: '' })} />}
        {pop === 'tasks' && <TaskPopover />}
        {ai && <AI key={space} />}
        {modal === 'search' && <Search />}
        {modal === 'spaces' && <SwitchSpace />}
        {modal === 'settings' && <Settings />}
        {modal === 'guide' && <Guide />}
        {modal === 'keys' && <Shortcuts />}
        {prompt && (
          <Modal title="请确认" close={() => showPrompt(null)}>
            <div className="padded">
              {prompt.text}
              <div className="actions">
                <B onClick={() => showPrompt(null)}>取消</B>
                <B
                  className="primary"
                  onClick={() => {
                    showPrompt(null);
                    prompt.ok();
                  }}
                >
                  确认
                </B>
              </div>
            </div>
          </Modal>
        )}
        {s.toast && (
          <div role="status" className="toast">
            <I n="CheckCircle2" />
            {s.toast}
          </div>
        )}
      </div>
    </Ctx.Provider>
  );
}
function Sidebar() {
  const { db, work, space, pages, go, page, id, modalOpen, patch, mobile, close, tag } = useDesk();
  useLayoutEffect(() => {
    document.querySelector('.tree-link.active')?.scrollIntoView({ block: 'nearest' });
  }, [id, page]);
  const [fold, setFold] = useState({}),
    [aux, auxSet] = useState('');
  const groups = [...new Set(pages.map((p) => p.tag))],
    refs = [...new Set(pages.map((p) => p.source))];
  const on = (name) => page === name;
  const auxItem = (i, n, len, children) => (
    <>
      <B className="aux-btn" i={i} onClick={() => auxSet(aux === i ? '' : i)} aria-expanded={aux === i}>
        <span>{n}</span>
        <small>{len}</small>
        <I n={aux === i ? 'ChevronDown' : 'ChevronRight'} s={14} />
      </B>
      {aux === i && <div className="aux-items">{children}</div>}
    </>
  );
  return (
    <>
      <div className="brand">
        <B onClick={() => modalOpen('spaces')} label="切换主题 · ⌘O">
          {space === 0 && work.icon === 'BrainCircuit' && work.color === 0 ? (
            <Mark />
          ) : (
            <I n={work.icon} color={colors[work.color]} s={24} />
          )}
          <b>{work.name}</b>
          <I n="ChevronsUpDown" s={15} />
        </B>
        {mobile && <B i="X" onClick={close} label="关闭导航" />}
      </div>
      <nav className="main-nav">
        <B i="Search" className="searchbar" onClick={() => modalOpen('search')}>
          <span>搜索页面</span>
          <kbd>{/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'} K</kbd>
        </B>
        <B i="Compass" active={on('home') || on('map')} onClick={() => go('home')}>
          探索
        </B>
        <B i="SquarePlus" active={on('ingest')} onClick={() => go('ingest')}>
          新建采集
        </B>
      </nav>
      <div className="tree">
        <div className="side-label">
          知识页面 <small>{pages.length}</small>
        </div>
        {!pages.length && <small className="quiet">采集后在这里浏览文章</small>}
        {groups.map((group) => {
          const nodes = pages.filter((p) => p.tag === group);
          return (
            <div key={group} className="folder">
              <B
                i={fold[group] ? 'ChevronRight' : 'ChevronDown'}
                size={14}
                className="group"
                aria-expanded={!fold[group]}
                onClick={() => setFold({ ...fold, [group]: !fold[group] })}
              >
                <span>{group}</span>
                <small>
                  {nodes.filter((p) => db.progress[p.id] === 100).length}/{nodes.length}
                </small>
              </B>
              {!fold[group] && (
                <div className="branches">
                  {nodes.map((d) => {
                    let n = db.progress[d.id] || 0,
                      current = id === d.id && (on('article') || on('editor'));
                    return (
                      <a
                        href={'#doc-' + d.id}
                        key={d.id}
                        title={d.title + ' · ' + (n === 100 ? '已读' : n ? n + '%' : '未读')}
                        className={cx('tree-link', current && 'active')}
                        onClick={(e) => {
                          if (e.ctrlKey || e.metaKey) return;
                          e.preventDefault();
                          go('article', d.id, { restore: true });
                        }}
                      >
                        {current ? <I n="Bookmark" fill="currentColor" s={15} /> : <Ring n={n} size={13} />}
                        <span>{d.title}</span>
                        {db.updates.includes(d.id) && <i title="正文有更新" className="dot" />}
                      </a>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="aux">
        {auxItem(
          'Files',
          '来源',
          refs.length,
          refs.map((i) => (
            <B
              key={i}
              i="FileText"
              onClick={() => go('source', pages.find((p) => p.source === i).id, { index: i })}
            >
              <span>{sources[i][0]}</span>
            </B>
          )),
        )}
        {auxItem(
          'Tags',
          '标签',
          groups.length,
          <>
            <B i="LayoutGrid" onClick={() => go('tags')}>
              全部标签
            </B>
            {groups.map((g) => (
              <B i="Hash" key={g} active={tag === g} onClick={() => go('tags', id, { tag: g })}>
                {g}
              </B>
            ))}
          </>,
        )}
      </div>
      <div className="side-foot">
        <B i="Activity" label="知识体检" active={on('health')} onClick={() => go('health')} />
        <B i="History" label="历史记录" active={on('history')} onClick={() => go('history')} />
        <div className="grow" />
        <B i="Settings2" label="设置 · ⌘," onClick={() => modalOpen('settings')} />
      </div>
    </>
  );
}
function Header() {
  const {
    page,
    db,
    article,
    edit,
    work,
    doc,
    go,
    navVisible,
    toggleLeft,
    toggleRight,
    changeMode,
    mode,
    modalOpen,
    mobile,
    pop,
    patch,
    historyMove,
    back,
    future,
    ask,
    dark,
    toggleTheme,
    split,
    dock,
    showPanel,
    id,
    ai,
    width,
  } = useDesk();
  const running = db.tasks.filter((t) => t.step >= 0 && t.step < 5).length;
  const compare = () => patch({ split: !split, drawer: false, ai: dock ? 'float' : ai });
  return (
    <header className="toolbar">
      {(mobile || (page !== 'map' && !split)) && (
        <B
          i={mobile ? 'Menu' : navVisible ? 'PanelLeftClose' : 'PanelLeftOpen'}
          label={navVisible ? '收起侧栏' : '展开侧栏'}
          onClick={toggleLeft}
        />
      )}
      {!mobile && (
        <div className="hstack arrows">
          <B i="ChevronLeft" label="后退" disabled={!back.length} onClick={() => historyMove(false)} />
          <B i="ChevronRight" label="前进" disabled={!future.length} onClick={() => historyMove(true)} />
        </div>
      )}
      <div className="crumb">
        {(!mobile || !article) && (!dock || width >= 1620) && (
          <>
            <button title="切换主题" onClick={() => modalOpen('spaces')}>
              {work.name}
            </button>
            <I n="ChevronRight" s={13} />
          </>
        )}
        <b>{article ? doc.title : routes[page]}</b>
      </div>
      {!navVisible && <B i="Search" label="搜索" onClick={() => modalOpen('search')} />}
      <div className="tools">
        {article && (
          <>
            {!mobile && !split && (
              <Tabs
                label="布局"
                className="layout-tabs"
                items={['PanelsTopLeft', 'BookOpen', 'Scan'].map((x, i) => (
                  <span title={modes[i] + '模式'} key={i}>
                    <I n={x} s={16} />
                    <span className="sr">{modes[i]}模式</span>
                  </span>
                ))}
                value={mode}
                set={changeMode}
              />
            )}
            <B i="Columns2" active={split} label={split ? '结束对照' : '来源对照'} onClick={compare} />
            {!mobile && <B i="SquarePen" label="编辑文章" onClick={() => go('editor')} />}
            <em />
          </>
        )}
        {!mobile && (
          <B className="guide" i="MousePointerClick" size={15} onClick={() => modalOpen('guide')}>
            设计导览
          </B>
        )}
        {mobile && <B i="MousePointerClick" label="设计导览" onClick={() => modalOpen('guide')} />}
        {!mobile && (
          <B label="任务中心" i="ListChecks" onClick={() => patch({ pop: pop ? '' : 'tasks' })}>
            {running > 0 ? <small>{running}</small> : null}
          </B>
        )}
        <B i={dark ? 'Sun' : 'Moon'} label={dark ? '切换浅色' : '切换深色'} onClick={toggleTheme} />
        <B
          i="Sparkles"
          className="ask"
          label="问 AI"
          onClick={() =>
            ai && ai !== 'min' ? patch({ ai: 'min' }) : ai === 'min' ? patch({ ai: 'float' }) : ask()
          }
        >
          {!mobile && '问 AI'}
        </B>
        {article && !split && (
          <B i="PanelRight" active={showPanel || dock} label="阅读助手" onClick={toggleRight} />
        )}
      </div>
    </header>
  );
}
createRoot(document.getElementById('root')).render(<App />);
