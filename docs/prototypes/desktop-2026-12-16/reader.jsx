import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { I, B, Tabs, useDesk, Modal, Splitter, clamp, useDrag, cx, copy, scaleFactor } from './ui';
import { neighbors, sources, colors } from './data';
import { Graph } from './explore';

const headings = (d) => [
  d.h,
  ...(d.id === 3 ? ['查询、键与值', '缩放点积注意力', '用代码验证'] : ['如何理解', '和其他概念的联系']),
  '随堂练习',
  '延伸阅读',
];
const palette = ['#f8d24f', '#75d8a7', '#79b8fb', '#cc9cf9'];
function Jump({ id }) {
  const { all, go } = useDesk(),
    d = all.find((x) => x.id === id);
  const [show, set] = useState(false),
    timer = useRef();
  useEffect(() => () => clearTimeout(timer.current), []);
  const leave = () => {
    clearTimeout(timer.current);
    set(false);
  };
  if (!d) return null;
  return (
    <span
      className="wiki"
      onPointerEnter={() => (timer.current = setTimeout(() => set(true), 350))}
      onPointerLeave={leave}
      onFocus={() => set(true)}
      onBlur={leave}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          leave();
        }
      }}
    >
      <a
        href={'#doc-' + id}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey) return;
          e.preventDefault();
          go('article', id);
        }}
      >
        {d.title}
      </a>
      {show && (
        <span className="hovercard">
          <b>{d.title}</b>
          <small>{d.tag}</small>
          <span>{d.summary}</span>
          <small>{neighbors(id).length} 条关联 · 点击打开文章 ↗</small>
        </span>
      )}
    </span>
  );
}
function jump(i) {
  const el = document.getElementById('chapter-' + i);
  el?.scrollIntoView({
    block: 'start',
    behavior: document.documentElement.classList.contains('reduced') ? 'instant' : 'smooth',
  });
}
export function RightRail() {
  const { tab, patch, doc, db, all, go, toggleRight, view, progressNow } = useDesk();
  const links = neighbors(doc.id),
    list = headings(doc);
  return (
    <>
      <div className="rail-top bar">
        <Tabs items={['目录', '关联', '信息']} value={tab} set={(tab) => patch({ tab })} />
        <B i="X" label="关闭阅读助手" onClick={toggleRight} />
      </div>
      <div className="rail-scroll">
        {tab === 0 ? (
          <>
            <h4>本文目录</h4>
            <div className="chapters">
              {list.map((h, i) => (
                <button
                  key={h}
                  className={view === i ? 'here' : ''}
                  onClick={() => {
                    jump(i);
                    patch({ drawer: false });
                  }}
                >
                  <small>{String(i + 1).padStart(2, '0')}</small>
                  <span>{h}</span>
                </button>
              ))}
            </div>
          </>
        ) : tab === 1 ? (
          <>
            <h4>局部图谱</h4>
            <Graph small />
            <h4>关联知识 · {links.length}</h4>
            {links.map((i) => (
              <B key={i} i="Waypoints" onClick={() => go('article', i)}>
                {all.find((d) => d.id === i)?.title}
              </B>
            ))}
            {!links.length && <small>采集相关资料后，关联页面会出现在这里。</small>}
          </>
        ) : (
          <>
            <h4>文章信息</h4>
            <dl>
              {[
                ['所属标签', doc.tag],
                ['最近更新', '12 月 16 日'],
                [
                  '阅读状态',
                  db.progress[doc.id] === 100 ? '已读' : db.progress[doc.id] ? '阅读中' : '未读',
                ],
                ['高亮', db.marks[doc.id]?.length || 0],
                ['深入解释', db.notes[doc.id]?.length || 0],
              ].map(([k, v]) => (
                <div className="bar" key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
            <h4>来源</h4>
            <button className="source-link" onClick={() => patch({ split: true, drawer: false })}>
              <I n="FileText" />
              {sources[doc.source][0]}
            </button>
            <B i="History" onClick={() => go('history')}>
              查看版本历史
            </B>
          </>
        )}
      </div>
      <div className="rail-progress">
        <div className="bar">
          <small>阅读进度</small>
          <small>{progressNow || 0}%</small>
        </div>
        <div className="track">
          <i style={{ width: (progressNow || 0) + '%' }} />
        </div>
      </div>
    </>
  );
}
function Diagram() {
  return (
    <svg viewBox="0 0 610 188" role="img" aria-label="查询对各个词的注意力权重示意" className="diagram">
      {['小猫', '跳上', '沙发', '因为', '它', '很困'].map((w, i) => {
        const x = 60 + i * 98,
          n = [0.62, 0.04, 0.12, 0.03, 0.08, 0.11][i];
        return (
          <g key={w}>
            <path
              d={`M452 45 C452 89 ${x} 56 ${x} 120`}
              fill="none"
              stroke="var(--accent)"
              opacity={0.18 + n}
              strokeWidth={1.5 + n * 13}
            />
            <text x={x} y={135} fontSize="12" textAnchor="middle" fill="var(--muted)">
              {Math.round(n * 100)}%
            </text>
            <rect
              x={x - 34}
              y={144}
              width="68"
              height="34"
              rx={8}
              fill={i === 0 ? 'var(--soft)' : 'var(--bg)'}
              stroke={i === 0 ? 'var(--softInk)' : 'var(--line)'}
            />
            <text
              x={x}
              y={166}
              fontSize="15"
              fill={i === 0 ? 'var(--strong)' : 'var(--text)'}
              textAnchor="middle"
            >
              {w}
            </text>
          </g>
        );
      })}
      <rect x={418} y={9} width={68} height={36} rx={8} fill="var(--accent)" />
      <text x="452" y="33" fill="var(--panel)" textAnchor="middle">
        它
      </text>
      <text x="16" y="28" fill="var(--muted)" fontSize="13">
        查询词与上下文的关联
      </text>
    </svg>
  );
}
function Zoom({ close }) {
  const [z, Z] = useState(1),
    [p, P] = useState([0, 0]),
    drag = useDrag();
  return (
    <Modal title="注意力权重示意" cls="wide-modal" close={close}>
      <div
        className="zoomarea"
        onWheel={(e) => Z(clamp(z + (e.deltaY < 0 ? 0.2 : -0.2), 0.5, 4))}
        onPointerDown={(e) => drag(e, (x, y) => P([p[0] + x, p[1] + y]))}
      >
        <div style={{ transform: 'translate(' + p[0] + 'px,' + p[1] + 'px) scale(' + z + ')' }}>
          <Diagram />
        </div>
      </div>
      <div className="hstack zoom-btns">
        <B i="Minus" label="缩小" onClick={() => Z(Math.max(0.5, z - 0.25))} />
        <B
          onClick={() => {
            Z(1);
            P([0, 0]);
          }}
        >
          {Math.round(z * 100)}%
        </B>
        <B i="Plus" label="放大" onClick={() => Z(Math.min(4, z + 0.25))} />
      </div>
    </Modal>
  );
}
function Quiz() {
  const { doc } = useDesk();
  const [pick, set] = useState(-1),
    [done, check] = useState(false);
  const answers =
    doc.id === 3
      ? ['让所有词元获得相同权重', '根据相关性动态组合信息', '把序列按字母顺序重新排列']
      : ['消除所有输入的不确定性', doc.summary, '只需记录输入长度即可'];
  return (
    <div className="quiz" data-ignore>
      <b>{doc.id === 3 ? '注意力机制的主要作用是什么？' : '以下哪项最符合「' + doc.title + '」？'}</b>
      {answers.map((a, i) => (
        <button
          key={i}
          disabled={done}
          className={cx(
            pick === i && 'selected',
            done && i === 1 && 'correct',
            done && pick === i && i !== 1 && 'wrong',
          )}
          onClick={() => set(i)}
        >
          <span>{'ABC'[i]}</span>
          {a}
        </button>
      ))}
      <div className="bar">
        <small>{done ? (pick === 1 ? '回答正确' : '再想想 · 正确答案为 B') : '单选题'}</small>
        <B
          className={done ? 'outline' : 'primary'}
          disabled={pick < 0}
          onClick={() => {
            if (done) set(-1);
            check(!done);
          }}
        >
          {done ? '再试一次' : '提交答案'}
        </B>
      </div>
      {done && <p>{doc.summary}</p>}
    </div>
  );
}
function Notes({ section }) {
  const { db, pref, doc, ask, toast } = useDesk(),
    [pending, confirm] = useState(null);
  const notes = db.notes[doc.id] || [];
  const save = (next) => pref({ notes: { ...db.notes, [doc.id]: next } });
  return (
    <>
      {notes
        .filter((n) => n.section === section)
        .map((n) => (
          <aside key={n.key} className={cx('note', n.merged && 'merged')} data-ignore>
            {!n.merged && (
              <div className="bar">
                <b className="hstack">
                  <I n="Sparkles" s={15} />
                  深入解释 · {n.quote.slice(0, 16)}
                </b>
                <B
                  i={n.fold ? 'ChevronDown' : 'ChevronUp'}
                  label={n.fold ? '展开解释' : '收起解释'}
                  onClick={() => save(notes.map((m) => (m === n ? { ...m, fold: !m.fold } : m)))}
                />
              </div>
            )}
            {(!n.fold || n.merged) && (
              <>
                <p>{n.body}</p>
                {!n.merged && (
                  <div className="hstack">
                    <B
                      className="text-btn"
                      i="MessagesSquare"
                      onClick={() => ask(n.quote + ' · ' + n.body)}
                    >
                      继续追问
                    </B>
                    <B className="text-btn" i="GitMerge" onClick={() => confirm(n)}>
                      并入正文
                    </B>
                    <span className="grow" />
                    <B i="Trash2" label="删除解释" onClick={() => save(notes.filter((m) => m !== n))} />
                  </div>
                )}
              </>
            )}
          </aside>
        ))}
      {pending && (
        <Modal title="并入样本正文？" close={() => confirm(null)}>
          <div className="padded">
            <p>内容将留在本地设计稿中，原解释卡片会收起。</p>
            <div className="actions">
              <B onClick={() => confirm(null)}>取消</B>
              <B
                className="primary"
                onClick={() => {
                  save(notes.map((m) => (m === pending ? { ...m, merged: true } : m)));
                  confirm(null);
                  toast('已并入本地样本');
                }}
              >
                确认并入
              </B>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
function Marked({ text }) {
  const { db, doc } = useDesk(),
    marks = db.marks[doc.id] || [];
  const nodes = [];
  let start = 0;
  while (start < text.length) {
    const next = marks
      .map((m) => ({ ...m, at: text.indexOf(m.text, start) }))
      .filter((m) => m.at >= 0 && m.text.length)
      .sort((a, b) => a.at - b.at)[0];
    if (!next) {
      nodes.push(text.slice(start));
      break;
    }
    nodes.push(
      text.slice(start, next.at),
      <mark data-key={next.key} key={start} style={{ '--mark': palette[next.color] }}>
        {next.text}
      </mark>,
    );
    start = next.at + next.text.length;
  }
  return nodes;
}
function ArticleContent() {
  const { doc: d, go, patch, pages, db, pref, toast, ask, work, split, dock, mobile, ai } = useDesk(),
    id = d.id;
  const [selection, sel] = useState(null),
    [zoom, Z] = useState(false),
    [update, U] = useState(db.updates.includes(id));
  const headingsList = headings(d),
    near = neighbors(id),
    next = pages[pages.indexOf(d) + 1],
    prev = pages[pages.indexOf(d) - 1];
  const notes = db.notes[id] || [],
    marks = db.marks[id] || [],
    edit = db.edits[id],
    isExample = id === 3;
  const source = () => patch({ split: true, ai: dock ? 'float' : ai, drawer: false });
  const title = (i) => (
    <h2 id={'chapter-' + i}>
      <span>{String(i + 1).padStart(2, '0')}</span>
      {headingsList[i]}
    </h2>
  );
  const para = (text) => (
    <>
      <p data-prose>
        <Marked text={text} />
      </p>
      <Notes section={text} />
    </>
  );
  const explain = (text, section) => {
    const n = {
      key: Date.now(),
      quote: text,
      section,
      body: isExample
        ? '想象你在图书馆查书。你提出的问题是查询，书脊上的索引是键，书中真正有用的内容是值。越匹配的书，对最后答案的贡献就越多。'
        : d.example,
    };
    pref({ notes: { ...db.notes, [id]: [...notes, n] } });
    toast('已展开示例解释');
  };
  useEffect(() => {
    const reset = (e) => {
      if (!e.target.closest?.('.selection,mark')) sel(null);
    };
    const esc = (e) => {
      if (e.key === 'Escape' && selection) {
        e.stopPropagation();
        sel(null);
      }
    };
    const scroll = () => sel(null);
    document.querySelector('.read-scroll')?.addEventListener('scroll', scroll);
    document.addEventListener('pointerdown', reset);
    document.addEventListener('keydown', esc);
    return () => {
      document.querySelector('.read-scroll')?.removeEventListener('scroll', scroll);
      document.removeEventListener('pointerdown', reset);
      document.removeEventListener('keydown', esc);
    };
  }, [selection]);
  const onSelect = (e) => {
    const w = window.getSelection(),
      m = e.target.closest('mark'),
      block = e.target.closest('[data-prose]'),
      item = m && marks.find((v) => v.key == m.dataset.key);
    if (!block || (!item && !w?.toString().trim()) || (!item && !block.contains(w.anchorNode))) return;
    const text = item?.text || w.toString().trim(),
      rect = item ? m.getBoundingClientRect() : w.getRangeAt(0).getBoundingClientRect();
    const r = {
      left: rect.left / scaleFactor(),
      right: rect.right / scaleFactor(),
      top: rect.top / scaleFactor(),
      bottom: rect.bottom / scaleFactor(),
    };
    if (!block.textContent.includes(text)) return;
    sel({
      text,
      item,
      section: block.textContent,
      left: clamp(
        (r.left + r.right) / 2,
        Math.min(180, innerWidth / 2),
        Math.max(innerWidth - 180, innerWidth / 2),
      ),
      top: clamp(r.top < 130 ? r.bottom + 8 : r.top - 54, 58, innerHeight - 106),
      colors: !!item,
    });
  };
  const finish = () => {
    window.getSelection()?.removeAllRanges();
    sel(null);
  };
  const paint = (color) => {
    const list = marks.filter((m) => m.key !== selection.item?.key && m.text !== selection.text);
    if (color >= 0) list.push({ text: selection.text, color, key: Date.now() });
    pref({ lastColor: color >= 0 ? color : db.lastColor, marks: { ...db.marks, [id]: list } });
    finish();
  };
  const code =
    'scores = query @ key.T / sqrt(d_k)\nweights = softmax(scores, axis=-1)\noutput = weights @ value';
  return (
    <article
      className="paper"
      onMouseUp={onSelect}
      onKeyUp={(e) => {
        if (e.shiftKey) onSelect(e);
      }}
    >
      <div className="ribbon" />
      <header className="article-head">
        <div className="bar">
          <h1>{d.title}</h1>
          {mobile && <B i="SquarePen" label="编辑" onClick={() => go('editor')} />}
        </div>
        <div className="metadata">
          <button className="tag" onClick={() => go('tags', id, { tag: d.tag })}>
            {d.tag}
          </button>
          <span>12 月 16 日更新</span>
          <span>约 {isExample ? 4 : 2} 分钟</span>
          <button onClick={source}>
            <I n="Files" s={14} /> {isExample ? 2 : 1} 份来源
          </button>
        </div>
      </header>
      {update && db.updates.includes(id) && (
        <div className="update-msg">
          <I n="CircleDot" s={15} />
          上次阅读后有更新 <B onClick={() => go('history', id, { index: 0 })}>查看变更</B>
          <B
            onClick={() => {
              U(false);
              pref({ updates: db.updates.filter((v) => v !== id) });
            }}
          >
            标记已查看
          </B>
          <B i="X" label="忽略" onClick={() => U(false)} />
        </div>
      )}
      {notes.some((n) => !n.merged) && (
        <div className="hstack">
          {['展开', '收起'].map((x, i) => (
            <B
              key={x}
              className="text-btn"
              onClick={() =>
                pref({ notes: { ...db.notes, [id]: notes.map((n) => ({ ...n, fold: !!i })) } })
              }
            >
              {x}全部解释
            </B>
          ))}
        </div>
      )}
      <div className="prose">
        {edit && (
          <div className="edited-intro">
            <small>已编辑的样本节选</small>
            <Markdown value={edit} />
          </div>
        )}
        <>
          <section data-section="0">
            {!edit && para(d.summary)}
            {title(0)}
            {!edit && para(d.example)}
            {isExample ? (
              <>
                <p>
                  注意力机制给模型提供了类似的能力。它会为每个位置计算一组权重，决定从其他位置读取多少信息。这个过程构成了{' '}
                  <Jump id={4} /> 的基础。
                  <button className="cite" onClick={source}>
                    [1]
                  </button>
                </p>
                <figure>
                  <button onClick={() => Z(true)} title="放大示意图">
                    <Diagram />
                  </button>
                  <figcaption>图 1　“它”对“小猫”分配了最高的权重。数值仅作图解。</figcaption>
                </figure>
              </>
            ) : (
              <p>把这个例子放回「{d.tag}」的语境中，再观察输入、过程和结果，就能找到它和相邻知识的联系。</p>
            )}
          </section>
          <section data-section="1">
            {title(1)}
            {isExample ? (
              <>
                {para(
                  '可以把一次注意力计算看作一次信息检索。每个词元都产生三种向量，它们分别承担提问、匹配和提供内容的角色。',
                )}
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>表示</th>
                        <th>含义</th>
                        <th>阅读时的直觉</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[
                        ['Query · Q', '查询', '我在寻找什么？'],
                        ['Key · K', '键', '我可以被怎样找到？'],
                        ['Value · V', '值', '我能提供哪些信息？'],
                      ].map((r) => (
                        <tr key={r[0]}>
                          {r.map((x) => (
                            <td key={x}>{x}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              para(
                '先写下你对这个例子的预测，再尝试改变其中一个条件。观察结果如何变化，可以帮助你区分概念的必要条件和偶然细节。',
              )
            )}
            <div className="callout">
              <b>
                <I n="Lightbulb" s={18} /> 核心概念
              </b>
              {isExample ? '查询和键决定关注程度，值决定真正传递的内容。' : d.summary}
            </div>
          </section>
          <section data-section="2">
            {title(2)}
            {isExample ? (
              <>
                {para(
                  '先把查询和每个键做点积，再除以键向量维度的平方根。缩放能避免分数随维度增大而过于分散。对每一行应用 softmax 后，权重之和为 1。',
                )}
                <div className="formula">
                  <math display="block">
                    <mi>Attention</mi>
                    <mo>(</mo>
                    <mi>Q</mi>
                    <mo>,</mo>
                    <mi>K</mi>
                    <mo>,</mo>
                    <mi>V</mi>
                    <mo>)</mo>
                    <mo>=</mo>
                    <mi>softmax</mi>
                    <mo>(</mo>
                    <mfrac>
                      <mrow>
                        <mi>Q</mi>
                        <msup>
                          <mi>K</mi>
                          <mi>T</mi>
                        </msup>
                      </mrow>
                      <msqrt>
                        <msub>
                          <mi>d</mi>
                          <mi>k</mi>
                        </msub>
                      </msqrt>
                    </mfrac>
                    <mo>)</mo>
                    <mi>V</mi>
                  </math>
                  <B
                    i="Copy"
                    label="复制 LaTeX"
                    onClick={() =>
                      copy(
                        String.raw`\mathrm{Attention}(Q,K,V)=\mathrm{softmax}(\frac{QK^T}{\sqrt{d_k}})V`,
                        toast,
                      )
                    }
                  />
                </div>
                {para(
                  '如果三个位置的权重分别是 0.6、0.3 和 0.1，最终表示就是三个值向量按这个比例相加。每个位置提供的信息不同，影响也不同。',
                )}
              </>
            ) : (
              <p>
                沿着下方链接继续阅读。
                {near.slice(0, 3).map((i) => (
                  <React.Fragment key={i}>
                    <Jump id={i} />　
                  </React.Fragment>
                ))}
              </p>
            )}
          </section>
          {isExample && (
            <section data-section="3">
              {title(3)}
              {para('假设矩阵的每一行代表一个词元。下面三行伪代码展示了从匹配分数到输出的全过程。')}
              <div className="code">
                <div className="bar">
                  Python · 伪代码
                  <B i="Copy" size={14} onClick={() => copy(code, toast)}>
                    复制
                  </B>
                </div>
                <pre>{code}</pre>
              </div>
            </section>
          )}
        </>
        {title(headingsList.length - 2)}
        <Quiz />
        {title(headingsList.length - 1)}
      </div>
      {next ? (
        <button className="next-card" onClick={() => go('article', next.id)}>
          <small>学习路线 · 下一篇</small>
          <h2>
            {next.title} <I n="ArrowRight" />
          </h2>
          <p>{next.summary}</p>
        </button>
      ) : (
        <B className="outline" onClick={() => go('home')}>
          返回知识地图
        </B>
      )}
      <div className="related">
        {near
          .filter((i) => i !== next?.id)
          .slice(0, 3)
          .map((i) => (
            <Jump key={i} id={i} />
          ))}
      </div>
      <div className="bar">
        <B className="text-btn" disabled={!prev} i="ArrowLeft" onClick={() => go('article', prev.id)}>
          上一篇
        </B>
        <B className="text-btn" onClick={() => go('home')}>
          返回探索
        </B>
      </div>
      {zoom && <Zoom close={() => Z(false)} />}
      {selection && (
        <div
          className="selection"
          style={{ top: selection.top, left: selection.left }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <B
            i="Sparkles"
            onClick={() => {
              explain(selection.text, selection.section);
              finish();
            }}
          >
            深入解释
          </B>
          <B
            onClick={() => {
              ask(selection.text, { x: selection.left + 80, y: selection.top });
              finish();
            }}
          >
            提问
          </B>
          <B label="高亮" i="Highlighter" onClick={() => paint(db.lastColor)} />
          <B
            i="ChevronDown"
            label="高亮颜色"
            onClick={() => sel({ ...selection, colors: !selection.colors })}
          />
          <B
            i="Copy"
            label="复制"
            onClick={() => {
              copy(selection.text, toast);
              finish();
            }}
          />
          {selection.colors && (
            <div className="palette">
              {palette.map((c, i) => (
                <button
                  key={c}
                  aria-label={['黄色', '绿色', '蓝色', '紫色'][i]}
                  style={{ background: c }}
                  onClick={() => paint(i)}
                />
              ))}
              <B i="Eraser" label="移除高亮" onClick={() => paint(-1)} />
            </div>
          )}
        </div>
      )}
    </article>
  );
}
export function Reader() {
  const { doc, main, patch, db, pref, split, width, mobile, restore, highlight, toast, readingTop } =
    useDesk();
  const scroll = useRef(),
    [large, L] = useState(false),
    [offer, O] = useState(!!restore),
    [percent, setPercent] = useState(0);
  const ref = useRef(false),
    pos = useRef(0);
  useLayoutEffect(() => {
    const el = scroll.current,
      target =
        highlight &&
        Array.from(el.querySelectorAll('[data-prose],h2,h1')).find((p) =>
          p.innerText.toLowerCase().includes(highlight.toLowerCase()),
        );
    const original = restore ? (db.positions[doc.id] ?? db.progress[doc.id] ?? 0) : 0;
    if (readingTop != null) el.scrollTop = readingTop;
    else if (target) {
      target.scrollIntoView({ block: 'center' });
      target.classList.add('flash');
    } else if (original) el.scrollTop = ((el.scrollHeight - el.clientHeight) * original) / 100;
    const timer = setTimeout(() => {
      ref.current = true;
      O(false);
    }, 2500);
    return () => clearTimeout(timer);
  }, []);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      if (pos.current && el.clientHeight) el.scrollTop = pos.current * (el.scrollHeight - el.clientHeight);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const el = scroll.current;
    let wait;
    const update = () => {
      const ratio = el.scrollTop / Math.max(el.scrollHeight - el.clientHeight, 1),
        pct = clamp(Math.round(ratio * 100), 0, 100);
      pos.current = ratio;
      const active = Array.from(el.querySelectorAll('[id^=chapter-]'))
        .filter((h) => h.getBoundingClientRect().top < el.getBoundingClientRect().top + 150 * scaleFactor())
        .at(-1);
      setPercent(pct);
      patch({
        view: pct >= 99 ? headings(doc).length - 1 : Number(active?.id.split('-')[1] || 0),
        progressNow: pct,
      });
      clearTimeout(wait);
      if (ref.current)
        wait = setTimeout(
          () =>
            pref((v) => ({
              progress: {
                ...v.progress,
                [doc.id]: Math.max(v.progress[doc.id] || 0, pct >= 98 ? 100 : pct),
              },
              positions: { ...v.positions, [doc.id]: pct },
              updates: pct >= 98 ? v.updates.filter((i) => i !== doc.id) : v.updates,
            })),
          180,
        );
    };
    const intent = () => {
      ref.current = true;
      O(false);
    };
    el.addEventListener('scroll', update);
    el.addEventListener('wheel', intent);
    el.addEventListener('pointerdown', intent);
    update();
    return () => {
      clearTimeout(wait);
      el.removeEventListener('scroll', update);
      el.removeEventListener('wheel', intent);
      el.removeEventListener('pointerdown', intent);
    };
  }, []);
  return (
    <div className={cx('reader', split && 'split')}>
      <div
        className="book"
        style={{
          width: split ? db.ratio + '%' : '100%',
          display: split && (large || mobile) ? 'none' : undefined,
        }}
      >
        <div className="top-progress" style={{ width: percent + '%' }} />
        <div ref={scroll} tabIndex={0} aria-label="文章滚动区" className="read-scroll">
          <ArticleContent />
        </div>
        {offer && (
          <div className="resume">
            已回到上次阅读位置{' '}
            <button
              onClick={() => {
                scroll.current.scrollTop = 0;
                O(false);
              }}
            >
              从头阅读
            </button>
          </div>
        )}
      </div>
      {split && (
        <>
          {!mobile && !large && (
            <Splitter
              label="调整对照比例"
              value={db.ratio}
              min={32}
              max={68}
              set={(ratio) => pref({ ratio })}
              reset={50}
            />
          )}
          <SourcePane large={large} toggle={() => L(!large)} />
        </>
      )}
    </div>
  );
}
export function SourcePane({ large, toggle }) {
  const { doc, index, go, patch, ask, mobile, pages } = useDesk();
  const ids = toggle ? (doc.id === 3 ? [0, 1] : [doc.source]) : [...new Set(pages.map((d) => d.source))];
  const [idx, S] = useState(toggle ? doc.source : index),
    [size, F] = useState(100),
    src = sources[idx] || sources[0];
  return (
    <div className="sourcepane">
      <div className="bar sourcebar">
        <select
          aria-label="来源文件"
          value={idx}
          onChange={(e) => {
            S(+e.target.value);
          }}
        >
          {ids.map((i) => (
            <option value={i} key={i}>
              {sources[i][0]}
            </option>
          ))}
        </select>
        <div className="hstack">
          {toggle && !mobile && (
            <B i={large ? 'Minimize' : 'Maximize'} label="切换原文大小" onClick={toggle} />
          )}
          <B i="X" label="关闭原文" onClick={() => (toggle ? patch({ split: false }) : go('home'))} />
        </div>
      </div>
      <div className="source-scroll" key={idx}>
        <div className="source-doc" style={{ fontSize: size * 0.17 + 'px' }}>
          <small>
            {src[1]}　·　{src[2]}　·　模拟节选
          </small>
          <h1>{src[0]}</h1>
          {src.slice(3).map((v, i) =>
            i % 2 ? (
              <p key={i} className={i === 1 && idx === 0 && doc.id === 3 ? 'source-match' : ''}>
                {v}
              </p>
            ) : (
              <h3 key={i}>{v}</h3>
            ),
          )}
          {idx === 0 && (
            <>
              <Diagram />
              <small>Figure · Attention weights, illustrative example</small>
            </>
          )}
          <p>
            <B className="outline" i="Sparkles" onClick={() => ask(src[0] + ' · ' + src[4])}>
              引用这段提问
            </B>
          </p>
        </div>
      </div>
      <div className="bar sourcebar">
        <small>{idx === 0 && doc.id === 3 ? '已定位示例引用 [1]' : '仅定位到来源文件'}</small>
        <div className="hstack">
          <B label="缩小原文" i="Minus" onClick={() => F(clamp(size - 10, 70, 170))} />
          <button onClick={() => F(100)}>{size}%</button>
          <B label="放大原文" i="Plus" onClick={() => F(clamp(size + 10, 70, 170))} />
        </div>
      </div>
    </div>
  );
}
export function Markdown({ value }) {
  return (
    <div className="markdown">
      {value.split('\n').map((text, i) => {
        if (text.startsWith('## ')) return <h2 key={i}>{text.slice(3)}</h2>;
        if (text.startsWith('> ')) return <blockquote key={i}>{text.slice(2)}</blockquote>;
        return text.trim() ? (
          <p key={i}>
            {text.split(/(\*\*.+?\*\*|\[\[.+?\]\]|\x60.+?\x60|\$.+?\$|\*[^*]+\*)/g).map((v, j) =>
              v.startsWith('**') ? (
                <strong key={j}>{v.slice(2, -2)}</strong>
              ) : v.startsWith('[[') ? (
                <span className="accent" key={j}>
                  {v.slice(2, -2)}
                </span>
              ) : v.startsWith('`') ? (
                <code key={j}>{v.slice(1, -1)}</code>
              ) : v.startsWith('$') || v.startsWith('*') ? (
                <i key={j}>{v.slice(1, -1)}</i>
              ) : (
                v
              ),
            )}
          </p>
        ) : null;
      })}
    </div>
  );
}
export function Editor() {
  const { db, pref, doc: d, go, toast, mobile, compare, approve } = useDesk(),
    id = d.id;
  const origin =
    db.edits[id] || d.summary + '\n\n## ' + d.h + '\n\n' + d.example + '\n\n> 观察相关概念之间的联系。';
  const [text, T] = useState(db.drafts[id] ?? origin),
    [conflict, C] = useState(compare),
    [mode, M] = useState(mobile ? 0 : (db.settings.editor ?? 1));
  const latest = origin + '\n\n## 补充材料\n\n新增了一份来源，并补充了相关概念之间的关系。',
    area = useRef();
  function write(v) {
    T(v);
    pref((x) => ({ drafts: { ...x.drafts, [id]: v } }));
  }
  function insert(a, b = '') {
    const el = area.current;
    if (!el) return;
    const start = el.selectionStart,
      end = el.selectionEnd,
      t = text.slice(start, end) || '文字';
    write(text.slice(0, start) + a + t + b + text.slice(end));
    el.focus();
    requestAnimationFrame(() => el.setSelectionRange(start + a.length, start + a.length + t.length));
  }
  const leave = () => go('article', id);
  const save = () => {
    if (!text.trim()) return;
    pref((x) => ({ drafts: { ...x.drafts, [id]: undefined }, edits: { ...x.edits, [id]: text } }));
    toast('已保存本地样本节选');
    leave();
  };
  return (
    <div className="editor-box">
      <div className="editor-bar bar">
        <div className="hstack">
          <h3>{d.title}</h3>
          <small>{text === origin ? '编辑节选' : '草稿已暂存'}</small>
        </div>
        <Tabs
          items={['编辑', '分屏', '预览']}
          value={mode}
          set={(i) => {
            M(i);
            pref({ settings: { ...db.settings, editor: i } });
          }}
        />
        <div className="hstack">
          <B onClick={() => C(true)}>模拟冲突</B>
          <B onClick={leave}>返回阅读</B>
          <B data-save className="primary" disabled={!text.trim()} onClick={save}>
            保存
          </B>
        </div>
      </div>
      <div className="edit-panes">
        {mode !== 2 && (
          <div className="panel edit-area">
            <div className="formats">
              {[
                ['Bold', '加粗', '**', '**'],
                ['Italic', '斜体', '*', '*'],
                ['Heading2', '二级标题', '\n## '],
                ['Quote', '引用', '\n> '],
                ['Code', '代码', '`', '`'],
                ['Sigma', '公式', '$', '$'],
                ['Link2', '知识链接', '[[', ']]'],
              ].map(([i, label, a, b]) => (
                <B key={i} i={i} label={label} onClick={() => insert(a, b)} />
              ))}
            </div>
            <textarea
              aria-label="Markdown 正文"
              ref={area}
              value={text}
              onChange={(e) => write(e.target.value)}
            />
            <small>Markdown · {text.length} 字符 · 仅在当前浏览器暂存</small>
          </div>
        )}
        {mode !== 0 && (
          <div className="paper prose">
            <h1>{d.title}</h1>
            <Markdown value={text} />
          </div>
        )}
      </div>
      {conflict && (
        <Modal title="文章已有新版本" cls="wide-modal" close={() => C(false)}>
          <div className="padded">
            <p>模拟 AI 在编辑期间更新了文章，请检查差异。你的草稿已保留。</p>
            <div className="diff">
              <div>
                <b>我的草稿</b>
                <pre>{text}</pre>
              </div>
              <div>
                <b>最新版本</b>
                <pre>
                  {origin}
                  <ins>{latest.slice(origin.length)}</ins>
                </pre>
              </div>
            </div>
            <div className="actions">
              <B onClick={() => C(false)}>继续编辑草稿</B>
              <B
                onClick={() =>
                  approve('使用模拟新版本替换当前样本草稿？', () => {
                    write(latest);
                    C(false);
                  })
                }
              >
                使用最新版本
              </B>
              <B
                className="primary"
                onClick={() => {
                  write(text + latest.slice(origin.length));
                  C(false);
                  M(1);
                }}
              >
                追加新段落并检查
              </B>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
