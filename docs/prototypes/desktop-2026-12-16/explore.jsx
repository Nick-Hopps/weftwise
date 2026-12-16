import React, { useState, useRef } from 'react';
import { I, B, Tabs, useDesk, cx, clamp, useDrag, Empty, scaleFactor } from './ui';
import { neighbors, edges, colors } from './data';

export function Art({ type = 0 }) {
  const seq = Array.from({ length: 19 }, (_, i) => i);
  return (
    <svg
      viewBox="0 0 160 116"
      className="art"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth=".95"
    >
      {type === 0 ? (
        seq.map((i) => (
          <path
            key={i}
            d={`M0 ${72 + i * 1.6} C 54 ${105 - i * 4}, 45 ${-27 + i * 3.3}, 91 ${32 + i * 3} S 143 ${95 - i * 4.5}, 178 ${25 + i * 2.2}`}
            opacity={0.28 + i * 0.035}
          />
        ))
      ) : type === 1 ? (
        <g transform="translate(90 57) scale(.88)">
          {[34, 17, 0, -17, -34].map((y, i) => (
            <g key={y} transform={'translate(0 ' + y + ')'}>
              <path fill="var(--panel)" d="M-60 0L0 -27L60 0L0 27Z" />
              <path opacity={0.12 + i * 0.04} fill="currentColor" d="M-60 0L0 -27L60 0L0 27Z" />
              {seq.slice(1, 6).map((n) => (
                <path
                  key={n}
                  strokeWidth=".55"
                  opacity=".5"
                  d={`M${n * 10 - 60} ${-n * 4.5}l60 27 M${60 - 10 * n} ${-n * 4.5}l-60 27`}
                />
              ))}
            </g>
          ))}
        </g>
      ) : (
        <g transform="translate(90 60) rotate(-22)">
          {seq.slice(0, 13).map((i) => (
            <ellipse
              key={i}
              cx={i * 2 - 10}
              cy={i - 6}
              rx={60 - i * 4.4}
              ry={39 - i * 2.9}
              transform={'rotate(' + i * 3 + ')'}
              opacity={0.42 + i * 0.034}
            />
          ))}
          <path d="M-64 -28 L-27 8 L-10 -13 L0 8 L9 1 L14 7" strokeWidth="1.5" />
          {[
            [-64, -28],
            [-27, 8],
            [-10, -13],
            [0, 8],
            [9, 1],
            [14, 7],
          ].map(([x, y]) => (
            <circle key={x} cx={x} cy={y} r="2.6" fill="currentColor" />
          ))}
        </g>
      )}
    </svg>
  );
}
const points = [
  [335, 165],
  [139, 82],
  [335, 43],
  [542, 76],
  [527, 249],
  [326, 293],
  [121, 234],
  [190, 155],
  [477, 152],
];
const fullPoints = [
  [85, 297],
  [168, 148],
  [332, 67],
  [348, 270],
  [497, 132],
  [629, 63],
  [592, 283],
  [772, 179],
  [823, 330],
  [911, 233],
  [917, 515],
  [727, 464],
  [780, 591],
  [177, 458],
  [450, 474],
  [344, 585],
];
export function Graph({ full = false, small = false }) {
  const { all, doc, pages, focus, patch, go, db } = useDesk();
  const [zoom, setZoom] = useState(1),
    [pan, setPan] = useState([0, 0]),
    [pos, setPos] = useState({}),
    [hover, setHover] = useState(null),
    [q, setQ] = useState(''),
    [lens, setLens] = useState(0);
  const dragging = useRef(false),
    drag = useDrag(),
    svg = useRef();
  const root = small ? doc : pages.find((p) => p.id === focus) || pages[0];
  if (!root) return <Empty />;
  const near = neighbors(root.id),
    nodes = full ? pages : [root, ...near.map((i) => all.find((p) => p.id === i))].filter(Boolean);
  const W = full ? 1020 : 670,
    H = full ? 660 : 350;
  const getXY = (d, i) => pos[d.id] || (full && d.space === 0 && fullPoints[i]) || points[i] || [340, 180];
  const coords = Object.fromEntries(nodes.map((d, i) => [d.id, getXY(d, i)]));
  const links = edges.filter(([a, b]) => coords[a] && coords[b]);
  const color = (d) =>
    lens
      ? [0, 2, 8, 11, 17].includes(d.id)
        ? '#229487'
        : [1, 4, 5, 12, 19].includes(d.id)
          ? '#cd9039'
          : '#9ca3bc'
      : d.id === root.id
        ? '#5c5bd4'
        : [
            '#249989',
            '#249989',
            '#4384cc',
            '#6866cf',
            '#4782c5',
            '#a36ac4',
            '#a36ac4',
            '#cf9045',
            '#cc894a',
            '#cc894a',
            '#389988',
            '#389988',
            '#389988',
            '#4384cc',
            '#4384cc',
            '#4384cc',
          ][d.id] || '#249989';
  const choose = (d) => {
    if (dragging.current) return;
    if (small) go('article', d.id);
    else {
      patch({ focus: d.id });
      if (!full) {
        setPan([0, 0]);
        setPos({});
      }
    }
  };
  const scale = (k) => setZoom((v) => clamp(v * k, 0.55, 2.8));
  const reset = () => {
    setZoom(1);
    setPan([0, 0]);
    setPos({});
    setQ('');
  };
  const start = (e, id) => {
    e.stopPropagation();
    dragging.current = false;
    const r = svg.current.getBoundingClientRect(),
      factor = Math.min(r.width / W, r.height / H) / scaleFactor();
    drag(e, (x, y) => {
      if (Math.abs(x) + Math.abs(y) < 4) return;
      dragging.current = true;
      if (id == null) setPan([pan[0] + x / factor, pan[1] + y / factor]);
      else setPos({ ...pos, [id]: [coords[id][0] + x / factor / zoom, coords[id][1] + y / factor / zoom] });
    });
  };
  return (
    <div className={cx('graph', small && 'mini', full && 'full')}>
      {full && (
        <div className="bar mapbar">
          <Tabs items={['知识结构', '掌握度']} value={lens} set={setLens} />
          <div className="field">
            <I n="Search" />
            <input
              placeholder="查找节点"
              value={q}
              onChange={(e) => {
                const v = e.target.value;
                setQ(v);
                const hit = pages.find((d) => d.title.toLowerCase().includes(v.toLowerCase()));
                if (hit && v) {
                  patch({ focus: hit.id });
                  setZoom(1.4);
                  const [x, y] = coords[hit.id];
                  setPan([(W / 2 - x) * 1.4, (H / 2 - y) * 1.4]);
                } else {
                  setPan([0, 0]);
                  setZoom(1);
                }
              }}
            />
          </div>
          {q && !pages.some((d) => d.title.toLowerCase().includes(q.toLowerCase())) && (
            <small>未找到匹配节点</small>
          )}
        </div>
      )}
      <svg
        className="network"
        viewBox={'0 0 ' + W + ' ' + H}
        ref={svg}
        onPointerDown={(e) => start(e, null)}
        onWheel={(e) => {
          if (full || e.ctrlKey) scale(e.deltaY > 0 ? 0.9 : 1.1);
        }}
        aria-label="知识图谱"
      >
        <g
          transform={`translate(${W / 2 + pan[0]} ${H / 2 + pan[1]}) scale(${zoom}) translate(${-W / 2} ${-H / 2})`}
        >
          {links.map(([a, b], idx) => {
            const [x, y] = coords[a],
              [u, v] = coords[b],
              hot = hover != null ? a === hover || b === hover : a === root.id || b === root.id;
            const k = (idx % 2 ? -1 : 1) * (hot ? 0.1 : 0.16);
            return (
              <path
                key={a + ':' + b}
                d={`M${x} ${y}Q${(x + u) / 2 + (y - v) * k} ${(y + v) / 2 + (u - x) * k} ${u} ${v}`}
                fill="none"
                stroke={hot ? 'var(--softInk)' : 'var(--line2)'}
                opacity={hot ? 0.92 : 0.65}
                strokeWidth={hot ? 1.55 : 1.15}
              />
            );
          })}
          {nodes.map((d) => {
            const [x, y] = coords[d.id],
              c = color(d),
              sel = d === root,
              lit = hover == null || neighbors(hover).includes(d.id) || d.id === hover;
            const r = sel ? 18 : Math.min(13, 5 + neighbors(d.id).length * 1.1);
            return (
              <g
                key={d.id}
                className="node"
                role="button"
                aria-label={d.title}
                tabIndex={0}
                transform={`translate(${x} ${y})`}
                opacity={lit ? 1 : 0.32}
                onPointerDown={(e) => start(e, d.id)}
                onClick={() => choose(d)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    dragging.current = false;
                    choose(d);
                  }
                }}
                onPointerEnter={() => setHover(d.id)}
                onPointerLeave={() => setHover(null)}
              >
                <circle r={r + (sel ? 11 : 5)} opacity={sel ? 0.14 : 0.11} fill={c} />
                {sel && <circle r={r + 6} fill="none" stroke={c} opacity=".46" />}
                <circle className="orb" r={r} fill={c} stroke="var(--panel)" strokeWidth={2.6} />
                {sel && (
                  <g fill="none" stroke="white" strokeWidth="1.4">
                    <path d="M-6 -4 L6 -4 L0 6Z" />
                    {[
                      [-6, -4],
                      [6, -4],
                      [0, 6],
                    ].map(([a, b]) => (
                      <circle key={a} cx={a} cy={b} r="2" fill="#ffffff" />
                    ))}
                  </g>
                )}
                {(!small || sel) && (zoom > 0.72 || sel || hover === d.id) && (
                  <text
                    y={r + (sel ? 27 : 21)}
                    fontSize={(sel ? 17 : 14) / Math.max(zoom * 0.84, 1)}
                    fontWeight={sel ? 650 : 500}
                    fill={sel ? 'var(--strong)' : 'var(--dim)'}
                    textAnchor="middle"
                  >
                    {d.title}
                  </text>
                )}
              </g>
            );
          })}
        </g>
      </svg>
      {!small && (
        <>
          <div className="maptools">
            <B i="Minus" size={15} label="缩小" onClick={() => scale(0.82)} />
            <B i="Plus" size={15} label="放大" onClick={() => scale(1.22)} />
            <em className="vline" />
            <B i="LocateFixed" size={15} label="复位" onClick={reset} />
          </div>
          {full && (
            <small className="legend">
              {lens
                ? '掌握度示例 · 绿 已掌握　橙 接触过　灰 未评估'
                : '按主题分组着色 · 拖动节点，滚轮缩放'}
            </small>
          )}
        </>
      )}
    </div>
  );
}
function Preview({ full = false }) {
  const { pages, focus, patch, go } = useDesk();
  const d = pages.find((p) => p.id === focus) || pages[0];
  if (!d) return null;
  const links = neighbors(d.id);
  return (
    <div className="preview">
      <div className="bar">
        <span className="eyebrow">
          <i className="dot" />
          {d.tag}
        </span>
        <B label="打开文章" i="ArrowUpRight" onClick={() => go('article', d.id)} />
      </div>
      <button className="preview-title" onClick={() => go('article', d.id)}>
        {d.title}
      </button>
      <p>{d.summary}</p>
      <div className="rel">
        关联页面 <small>{links.length}</small>
      </div>
      {links.slice(0, full ? links.length : 3).map((i) => (
        <B i="Waypoints" size={15} key={i} onClick={() => patch({ focus: i })}>
          {pages.find((p) => p.id === i)?.title}
          <I n="ChevronRight" s={14} />
        </B>
      ))}
    </div>
  );
}
export function Explore() {
  const { db, pages, work, space, go, patch, modalOpen, exampleState } = useDesk();
  React.useEffect(() => {
    if (exampleState === 'loading') {
      const timer = setTimeout(() => patch({ exampleState: '' }), 2400);
      return () => clearTimeout(timer);
    }
  }, [exampleState]);
  if (exampleState === 'loading')
    return (
      <div className="container">
        <h1>{work.name}</h1>
        <p className="muted">正在加载知识库…</p>
        <div className="cards">
          {[1, 2, 3].map((i) => (
            <div key={i} className="continue skeleton" />
          ))}
        </div>
        <div className="skeleton graph" />
      </div>
    );
  if (exampleState === 'error')
    return (
      <div className="container">
        <h1>{work.name}</h1>
        <Empty
          title="暂时无法加载页面"
          hint="模拟连接中断。你的阅读记录和草稿已保留。"
          action={
            <B i="RefreshCw" className="primary" onClick={() => patch({ exampleState: 'loading' })}>
              重新加载
            </B>
          }
        />
      </div>
    );
  const reading = db.readOrder
    .map((i) => pages.find((p) => p.id === i))
    .filter((d) => d && db.progress[d.id] > 0 && db.progress[d.id] < 100)
    .slice(0, 3);
  if (!pages.length)
    return (
      <div className="container">
        <h1>{work.name}</h1>
        <Empty />
      </div>
    );
  return (
    <div className="container explore">
      <div className="bar hero">
        <div>
          <h1>{work.name}</h1>
          <div className="stats">
            <span>{pages.length} 篇知识</span>
            <i />
            {new Set(pages.map((p) => p.source)).size} 份来源
            <i />
            {edges.filter(([a]) => pages.some((p) => p.id === a)).length} 条关联
          </div>
        </div>
        <B className="outline" i="Plus" onClick={() => go('ingest')}>
          采集资料
        </B>
      </div>
      {reading.length > 0 && (
        <>
          <div className="section-title bar">
            <h2>继续阅读</h2>
            <B className="text-btn" onClick={() => go('history', undefined, { view: 1 })}>
              阅读记录 <I n="ChevronRight" s={14} />
            </B>
          </div>
          <div className="cards">
            {reading.map((d, i) => (
              <button
                key={d.id}
                className={'continue panel art' + i}
                onClick={() => go('article', d.id, { restore: true })}
              >
                <Art type={i} />
                <small>{d.tag}</small>
                <h3>{d.title}</h3>
                <div className="read-progress">
                  <div className="track">
                    <i style={{ width: db.progress[d.id] + '%' }} />
                  </div>
                  {db.progress[d.id]}%
                </div>
              </button>
            ))}
          </div>
        </>
      )}
      <div className="section-title bar">
        <h2>探索知识网络</h2>
        <B className="text-btn" i="Expand" size={15} onClick={() => go('map')}>
          全屏图谱
        </B>
      </div>
      <div className="panel mapdeck">
        <Graph />
        <Preview />
      </div>
      <div className="section-title bar">
        <h2>最近更新</h2>
        <B className="text-btn" onClick={() => go('history')}>
          全部历史 <I n="ChevronRight" s={14} />
        </B>
      </div>
      <div className="recent panel">
        {[...pages]
          .sort((a, b) => Number(db.updates.includes(b.id)) - Number(db.updates.includes(a.id)))
          .slice(0, 4)
          .map((p, i) => (
            <button key={p.id} onClick={() => go('article', p.id)}>
              <I n="FileText" s={16} />
              <b>{p.title}</b>
              <span className="grow" />
              <small>{p.tag}</small>
              <small>{['今天 10:24', '昨天 16:30', '12 月 14 日', '12 月 13 日'][i]}</small>
            </button>
          ))}
      </div>
    </div>
  );
}
export function MapPage() {
  const { go, historyMove, back } = useDesk();
  return (
    <div className="map-page">
      <div className="bar">
        <h2>知识图谱</h2>
        <B i="Minimize" onClick={() => (back.length ? historyMove(false) : go('home'))}>
          退出全屏
        </B>
      </div>
      <div className="mapdeck panel">
        <Graph full />
        <Preview full />
      </div>
    </div>
  );
}
