import React, { useState, useEffect, useRef } from 'react';
import { I, B, Tabs, Modal, Empty, Mark, useDesk, clamp, useDrag, cx } from './ui';
import { colors, shortcuts, neighbors } from './data';
export function SwitchSpace() {
  const { db, space, changeSpace, go, all } = useDesk(),
    [q, Q] = useState('');
  const visible = db.spaces.map((s, i) => ({ ...s, i })).filter((s) => s.name?.includes(q));
  return (
    <Modal title="切换主题" cls="switch-space">
      <div className="padded">
        <div className="field">
          <I n="Search" />
          <input
            data-focus
            placeholder="查找主题"
            value={q}
            onChange={(e) => Q(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && visible.length) changeSpace(visible[0].i);
            }}
          />
        </div>
        <div className="spacelist">
          {visible.map((s) => (
            <button key={s.i} onClick={() => changeSpace(s.i)}>
              <I n={s.icon} color={colors[s.color]} s={20} />
              <b>{s.name}</b>
              <small>{all.filter((d) => d.space === s.i).length} 篇</small>
              {s.i === space && <I n="Check" className="accent" />}
            </button>
          ))}
          {!visible.length && <p>暂时没有匹配的主题</p>}
        </div>
        <hr />
        <div className="bar">
          <B i="Plus" onClick={() => go('spaces', undefined, { view: 2 })}>
            新建主题
          </B>
          <B i="LayoutGrid" onClick={() => go('spaces')}>
            管理主题
          </B>
        </div>
      </div>
    </Modal>
  );
}
export function Search() {
  const { db, pages, go, all, q, patch, close, ask, space } = useDesk(),
    [scope, S] = useState(0),
    [idx, N] = useState(0);
  const query = q.trim().toLowerCase(),
    list = (scope ? pages : all)
      .filter((d) => [d.title, d.summary, d.example, d.tag].join(' ').toLowerCase().includes(query))
      .sort((a, b) =>
        query
          ? Number(b.title.includes(query)) - Number(a.title.includes(query))
          : db.readOrder.indexOf(b.id) === -1
            ? -1
            : db.readOrder.indexOf(a.id) === -1
              ? 1
              : db.readOrder.indexOf(a.id) - db.readOrder.indexOf(b.id),
      );
  const hits = query ? list : list.filter((d) => db.readOrder.includes(d.id)),
    hit = hits[idx];
  const mark = (t) => {
    const i = t.toLowerCase().indexOf(query);
    return i < 0 || !query ? (
      t
    ) : (
      <>
        {t.slice(0, i)}
        <mark style={{ '--mark': '#eac341' }}>{t.slice(i, i + q.trim().length)}</mark>
        {t.slice(i + q.trim().length)}
      </>
    );
  };
  function open(d, fresh = false) {
    if (!d) return;
    if (fresh && window.self === window.top) {
      window.open(location.href.split('#')[0] + '#doc-' + d.id, '_blank', 'noopener');
      return;
    }
    go('article', d.id, { highlight: q.trim(), restore: !query });
  }
  useEffect(() => {
    document.querySelector('.hits .chosen')?.scrollIntoView({ block: 'nearest' });
  }, [idx]);
  return (
    <Modal cls="search-modal">
      <div className="search-line">
        <I n="Search" s={21} />
        <input
          data-focus
          aria-label="搜索页面"
          placeholder="搜索标题、标签或正文…"
          value={q}
          onChange={(e) => {
            patch({ q: e.target.value });
            N(0);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') open(hit, e.metaKey || e.ctrlKey);
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              N(clamp(idx + (e.key === 'ArrowDown' ? 1 : -1), 0, Math.max(0, hits.length - 1)));
            }
          }}
        />
        <B onClick={close}>
          <kbd>Esc</kbd>
        </B>
      </div>
      <div className="results">
        <div className="hits">
          <Tabs
            items={['全部主题', '当前主题']}
            value={scope}
            set={(v) => {
              S(v);
              N(0);
            }}
          />
          <h4>{query ? '找到 ' + hits.length + ' 个结果' : '最近阅读'}</h4>
          {hits.map((d, i) => (
            <button
              className={idx === i ? 'chosen' : ''}
              key={d.id}
              onFocus={() => N(i)}
              onMouseEnter={() => N(i)}
              onClick={() => open(d)}
            >
              <I n="FileText" />
              <span>
                <b>{mark(d.title)}</b>
                <small>
                  {db.spaces[d.space].name}
                  {db.spaces[d.space].name !== d.tag ? ' · ' + d.tag : ''}
                </small>
              </span>
              {i === idx && <I n="CornerDownLeft" s={14} />}
            </button>
          ))}
          {!hit && (
            <div className="padded">
              <p>换个关键词，或试试其他主题。</p>
              <B i="Sparkles" className="tint" onClick={() => ask(q)}>
                向 AI 提问
              </B>
            </div>
          )}
        </div>
        <div className="search-preview">
          {hit ? (
            <>
              <div className="bar">
                <small>{db.spaces[hit.space].name}</small>
                <B i="ArrowUpRight" label="新标签页打开" onClick={() => open(hit, true)} />
              </div>
              <h2>{mark(hit.title)}</h2>
              <p>{mark(hit.summary)}</p>
              <h3>{hit.h}</h3>
              <p>{mark(hit.example)}</p>
              {hit.id === 3 && <div className="formula">Attention(Q, K, V) = softmax(QKᵀ / √dₖ)V</div>}
              <B className="outline" onClick={() => open(hit)}>
                打开文章 <I n="ArrowRight" />
              </B>
            </>
          ) : (
            <I n="BookOpen" s={36} />
          )}
        </div>
      </div>
      <div className="search-foot">
        <small>↑ ↓　选择</small>
        <small>↵　打开</small>
        <small>⌘ ↵　新标签页打开</small>
      </div>
    </Modal>
  );
}
const config = ['通用', '外观与阅读', '个性化', 'AI 与模型', '自动化', '联网搜索', '用量统计', '关于织识'];
const configIcons = [
  'SlidersHorizontal',
  'Palette',
  'UserRound',
  'Sparkles',
  'Zap',
  'Globe',
  'ChartColumn',
  'Info',
];
function Row({ label, hint, children }) {
  return (
    <div className="set-row bar">
      <div>
        <b>{label}</b>
        {hint && <small>{hint}</small>}
      </div>
      {children}
    </div>
  );
}
function Toggle({ value, set, label }) {
  return (
    <button
      className="toggle"
      aria-label={label}
      role="switch"
      aria-checked={!!value}
      onClick={() => set(!value)}
    >
      <i />
    </button>
  );
}
export function Settings() {
  const { db, pref, patch, configTab: i, close, modalOpen } = useDesk(),
    [q, Q] = useState(''),
    [saved, S] = useState(false),
    [model, M] = useState(db.settings.model || '默认模型');
  const store = (k, v) => pref({ settings: { ...db.settings, [k]: v } });
  const range = (k, min, max, step, unit = '') => (
    <div className="hstack">
      <input
        aria-label={k}
        type="range"
        min={min}
        max={max}
        step={step}
        value={db[k]}
        onChange={(e) => pref({ [k]: +e.target.value })}
      />
      <small>{db[k] + unit}</small>
    </div>
  );
  const flag = (k, label, hint) => (
    <Row label={label} hint={hint}>
      <Toggle label={label} value={db.settings[k]} set={(v) => store(k, v)} />
    </Row>
  );
  const labels = [
    '语言 快捷键 布局',
    '主题 字体 行距 字号 宽度 动效 深色',
    '读者 背景 偏好',
    '连接 模型 路由',
    '自动检查',
    '搜索服务',
    '费用 Token',
    '版本',
  ];
  const visible = config.map((s, n) => (s + labels[n]).toLowerCase().includes(q.toLowerCase()));
  const tab = visible[i] ? i : visible.indexOf(true);
  return (
    <Modal cls="settings" title="设置">
      <div className="setting-body">
        <div className="settings-nav">
          <div className="field">
            <I n="Search" s={15} />
            <input placeholder="搜索设置" value={q} onChange={(e) => Q(e.target.value)} />
          </div>
          {config.map(
            (s, n) =>
              visible[n] && (
                <B key={s} i={configIcons[n]} active={n === tab} onClick={() => patch({ configTab: n })}>
                  {s}
                </B>
              ),
          )}
        </div>
        <div className="settings-content">
          <h2>{config[tab] || '未找到相关设置'}</h2>
          {tab === 0 && (
            <>
              <Row label="设计稿语言" hint="本次示例使用简体中文">
                简体中文
              </Row>
              <Row label="快捷键">
                <B className="outline" onClick={() => modalOpen('keys')}>
                  查看快捷键
                </B>
              </Row>
              <Row label="恢复默认布局" hint="保留样本内容与阅读记录">
                <B
                  className="outline"
                  onClick={() => {
                    pref({
                      left: 256,
                      right: 304,
                      collapsed: false,
                      rail: null,
                      ratio: 50,
                      box: { w: 398, h: 506 },
                    });
                    patch({ mode: 0, ai: '', split: false });
                    close();
                  }}
                >
                  恢复布局
                </B>
              </Row>
            </>
          )}
          {tab === 1 && (
            <>
              <div className="themes">
                {['浅色', '深色', '跟随系统'].map((v, j) => (
                  <button
                    key={j}
                    onClick={() => pref({ theme: j })}
                    className={db.theme === j ? 'chosen' : ''}
                  >
                    <div>
                      <span />
                      <div>
                        <i />
                        <i />
                        <i />
                      </div>
                    </div>
                    {v}
                  </button>
                ))}
              </div>
              <Row label="正文字体">
                <Tabs items={['宋体', '黑体']} value={db.font} set={(font) => pref({ font })} />
              </Row>
              <Row label="正文字号">{range('size', 15, 23, 1, 'px')}</Row>
              <Row label="行距">{range('leading', 1.5, 2.2, 0.1)}</Row>
              <Row label="正文宽度">{range('measure', 600, 840, 20, 'px')}</Row>
              <div className="type-preview">
                <b>阅读预览</b>
                <p>
                  注意力机制（Attention）让模型在不同位置之间分配权重，找到与当前任务有关的线索。
                  <br />
                  αᵢ = softmax(q · kᵢ / √d)
                </p>
              </div>
              <Row label="减少动效" hint="同时尊重设备的减弱动态效果偏好">
                <Toggle label="减少动效" value={db.motion} set={(motion) => pref({ motion })} />
              </Row>
            </>
          )}
          {tab === 2 && (
            <>
              <Row label="读者背景" hint="保存在本地样本，仅供试填。" />
              <textarea
                rows={6}
                placeholder="例如，熟悉 Python，正在学习线性代数。"
                value={db.settings.bio || ''}
                onChange={(e) => store('bio', e.target.value)}
              />
            </>
          )}
          {tab === 3 && (
            <>
              <Row label="示例连接" hint="不会连接真实模型">
                <I n="Cable" />
              </Row>
              <Row label="写作模型">
                <select
                  value={model}
                  onChange={(e) => {
                    M(e.target.value);
                    S(false);
                  }}
                >
                  {['默认模型', '轻量模型', '推理模型'].map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              </Row>
              <details>
                <summary>高级参数</summary>
                <Row label="上下文窗口">32k</Row>
                <Row label="路由">沿用主题默认值</Row>
              </details>
              <div className="actions">
                <B
                  className="primary"
                  onClick={() => {
                    store('model', model);
                    S(true);
                  }}
                >
                  {saved ? '已保存' : '保存配置'}
                </B>
              </div>
            </>
          )}
          {tab === 4 && (
            <>
              {flag('verify', '采集时自动检查', '仅演示自动化偏好')}
              {flag('cover', '自动生成配图', '不执行真实任务')}
            </>
          )}
          {tab === 5 && (
            <>
              {flag('web', '启用联网搜索', '设计稿仅记录开关，不连接外部服务')}
              <Row label="搜索服务">示例服务</Row>
            </>
          )}
          {tab === 6 && (
            <>
              <p className="muted">过去 7 天 · 模拟数据</p>
              {[
                ['写作', '12 次', '36,092'],
                ['问答', '18 次', '10,321'],
                ['核查', '5 次', '8,535'],
              ].map(([k, v, n]) => (
                <Row key={k} label={k} hint={v}>
                  {n} tokens
                </Row>
              ))}
            </>
          )}
          {tab === 7 && (
            <div className="about">
              <Mark />
              <h2>织识 weftwise</h2>
              <p>桌面交互设计稿 · 2026.12</p>
              <p>所有示例只在浏览器本地运行。</p>
              <B className="outline" onClick={() => modalOpen('guide')}>
                设计导览
              </B>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
export function Shortcuts() {
  const { modalOpen } = useDesk();
  return (
    <Modal title="快捷键">
      <div className="padded">
        {shortcuts.map(([key, x]) => (
          <div className="bar shortcut" key={key}>
            <span>{x}</span>
            <kbd>{key}</kbd>
          </div>
        ))}
        <small>Windows / Linux 使用 Ctrl。部分按键可能由浏览器占用。</small>
        <B className="text-btn" onClick={() => modalOpen('guide')}>
          查看设计导览
        </B>
      </div>
    </Modal>
  );
}
export function Guide() {
  const { go, patch, modalOpen, changeSpace, ask, reset, pref, db, close, approve } = useDesk();
  const guide = [
    [
      '工作台与主题',
      'LayoutDashboard',
      [
        ['探索首页', () => changeSpace(0)],
        ['主题书架', () => go('spaces')],
        ['空主题', () => changeSpace(3)],
        ['标签', () => go('tags')],
      ],
    ],
    [
      '阅读与学习',
      'BookOpen',
      [
        ['样章开头', () => go('article', 3, { ai: '', quote: '' })],
        ['阅读模式', () => go('article', 3, { mode: 1 })],
        ['专注模式', () => go('article', 3, { mode: 2 })],
        [
          '正文更新',
          () => {
            pref({ updates: [...new Set([...db.updates, 1])] });
            go('article', 1);
          },
        ],
      ],
    ],
    [
      '探索与查证',
      'Network',
      [
        ['知识图谱', () => go('map', 3, { space: 0, focus: 3 })],
        ['双栏搜索', () => patch({ modal: 'search', q: '注意力机制' })],
        ['对照原文', () => go('article', 3, { split: true })],
        [
          'AI 助手',
          () => go('article', 3, { ai: 'dock', quote: '模型如何从一句话中找到最相关的上下文？' }),
        ],
      ],
    ],
    [
      '写作与采集',
      'SquarePen',
      [
        ['编辑文章', () => go('editor', 3, { ai: '' })],
        ['冲突对比', () => go('editor', 3, { compare: true })],
        ['智能采集', () => go('ingest')],
        ['任务中心', () => go('tasks')],
      ],
    ],
    [
      '界面反馈',
      'Activity',
      [
        ['首次加载', () => go('home', 3, { space: 0, exampleState: 'loading' })],
        ['异常与重试', () => go('home', 3, { space: 0, exampleState: 'error' })],
        [
          '未读起点',
          () =>
            approve('将演示库的阅读进度和更新提醒清零？可通过恢复初始样本重新体验已读状态。', () => {
              pref({ readOrder: [], updates: [], progress: {}, positions: {} });
              go('home', 3, { space: 0 });
            }),
        ],
      ],
    ],
    [
      '管理与偏好',
      'SlidersHorizontal',
      [
        ['体检', () => go('health')],
        ['历史', () => go('history')],
        ['外观与阅读', () => patch({ modal: 'settings', configTab: 1 })],
        ['快捷键', () => modalOpen('keys')],
      ],
    ],
  ];
  return (
    <Modal title="设计导览" cls="guide-modal">
      <div className="padded">
        <p className="dim">试着拖动两侧分隔线、点选图谱节点，或在样章段落内划词。按 Esc 逐层退出。</p>
        {guide.map(([title, icon, items]) => (
          <div className="guide-row" key={title}>
            <b className="hstack">
              <I n={icon} s={16} />
              {title}
            </b>
            <div>
              {items.map(([label, fn]) => (
                <B key={label} onClick={fn}>
                  {label}
                </B>
              ))}
            </div>
          </div>
        ))}
        <small>
          离线交互样本 · 进度、任务、AI
          回答、资料内容和版本差异均用于演示。偏好和草稿只保存在当前浏览器。没有连接真实知识库。
        </small>
        <div className="bar">
          <B i="RotateCcw" onClick={() => approve('清除设计稿中的本地更改并恢复示例？', reset)}>
            恢复初始样本
          </B>
          <B className="primary" onClick={close}>
            继续体验
          </B>
        </div>
      </div>
    </Modal>
  );
}
export const stages = ['等待处理', '解析资料', '规划知识结构', '撰写知识页面', '整理关联关系', '已完成'];
export function TaskPopover() {
  const { db, go } = useDesk();
  return (
    <div className="task-pop">
      <div className="bar">
        <h3>任务中心</h3>
        <small>模拟任务</small>
      </div>
      {db.tasks.slice(0, 5).map((t, i) => (
        <button className="task-line" key={i} onClick={() => go('tasks', undefined, { index: i })}>
          <I
            n={t.step === 5 ? 'CheckCircle2' : t.step < 0 ? 'AlertCircle' : 'Loader'}
            className={t.step === 5 ? 'ok' : t.step < 0 ? 'warn' : 'accent'}
          />
          <div>
            <b>{t.title}</b>
            <small>
              {stages[t.step] || '失败'} · {t.info}
            </small>
          </div>
        </button>
      ))}
      <B className="tint" onClick={() => go('tasks')}>
        查看全部任务 <I n="ArrowRight" />
      </B>
    </div>
  );
}
export function AI() {
  const {
    db,
    pref,
    space,
    work,
    doc,
    article,
    edit,
    split,
    go,
    ai,
    dock,
    width,
    height,
    mobile,
    patch,
    quote,
    anchor,
    quoteSource,
    approve,
  } = useDesk();
  const drag = useDrag(),
    [include, H] = useState(true),
    [stream, T] = useState(''),
    [busy, P] = useState(false),
    interval = useRef(),
    end = useRef();
  const messages = db.conversations[space] || [],
    text = db.texts[space] || '',
    box = db.box;
  const w = mobile ? width : Math.min(box.w, width - 24),
    h = mobile ? Math.round(height * 0.85) : Math.min(box.h, height - 36);
  const x = clamp(anchor?.x ?? box.x ?? width - w - 42, 12, width - w - 12),
    y = clamp(anchor?.y ?? box.y ?? height - h - 38, 12, height - h - 12);
  function type(text) {
    pref((v) => ({ texts: { ...v.texts, [space]: text } }));
  }
  useEffect(() => () => clearInterval(interval.current), []);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [stream, ai, messages.length]);
  function record(item) {
    pref((v) => ({
      conversations: { ...v.conversations, [space]: [...(v.conversations[space] || []), item] },
    }));
  }
  function stop() {
    clearInterval(interval.current);
    P(false);
    if (stream) record({ text: stream + ' …' });
    T('');
  }
  function send(question) {
    if (!question.trim() || busy) return;
    const ref = include && article ? doc : null;
    record({ mine: true, text: question, ref: ref?.title, quote });
    type('');
    patch({ quote: '' });
    const response =
      ref?.id === 3
        ? '可以把注意力想成一次查书。查询是你想知道的问题，键是书的索引，值是书里的内容。\n\n比如“它很困”中的“它”，更可能指向“小猫”。当查询与“小猫”的键更匹配时，模型就会给它的值分配更高的权重。'
        : ref
          ? ref.summary + '\n\n举个例子，' + ref.example
          : '这是离线样本回答。你可以打开文章，引用选中的一段文字，再切换悬浮与停靠视图查看对话如何保留。';
    let i = 0;
    P(true);
    interval.current = setInterval(() => {
      i += 2;
      T(response.slice(0, i));
      if (i >= response.length) {
        clearInterval(interval.current);
        P(false);
        T('');
        record({ text: response, id: ref?.id });
      }
    }, 38);
  }
  const min = () => patch({ ai: 'min' });
  const resize = (dx, dy) =>
    pref({ box: { x, y, w: clamp(w + dx, 332, width - x - 12), h: clamp(h + dy, 350, height - y - 12) } });
  if (ai === 'min')
    return (
      <B className="min-ai" i="Sparkles" onClick={() => patch({ ai: 'float' })}>
        {busy ? '正在回答…' : '恢复对话'}
      </B>
    );
  return (
    <>
      {mobile && <div className="scrim" onClick={min} />}
      <section
        className={cx('chat', dock && 'dock', mobile && 'phone')}
        style={
          !dock ? { width: w, height: h, left: mobile ? 0 : x, top: mobile ? height - h : y } : undefined
        }
      >
        <div
          className="chat-head bar"
          onPointerDown={(e) => {
            if (dock || mobile || e.target.closest('button')) return;
            patch({ anchor: null });
            drag(e, (dx, dy) =>
              pref({
                box: {
                  ...box,
                  x: clamp(x + dx, 12, width - w - 12),
                  y: clamp(y + dy, 12, height - h - 12),
                },
              }),
            );
          }}
        >
          <b>
            <I n="Sparkles" /> 问 AI
          </b>
          <small className="grow truncate">{work.name}</small>
          <div className="hstack">
            <B
              i="MessageSquarePlus"
              disabled={busy}
              label="新对话"
              onClick={() =>
                approve('清空当前主题的演示会话并开始新对话？', () => {
                  pref({ conversations: { ...db.conversations, [space]: [] } });
                  patch({ quote: '' });
                  type('');
                })
              }
            />
            {width >= 1280 && !edit && !split && (
              <B
                i={dock ? 'PanelsTopLeft' : 'PanelRightOpen'}
                label={dock ? '切换悬浮' : '停靠右侧'}
                onClick={() => patch({ ai: dock ? 'float' : 'dock' })}
              />
            )}
            <B i="Minus" label="最小化" onClick={min} />
            <B
              i="X"
              label="关闭对话"
              onClick={() => {
                if (busy) stop();
                patch({ ai: '', quote: '' });
              }}
            />
          </div>
        </div>
        <div className="messages">
          {!messages.length && (
            <div className="chat-intro">
              <I n="Sparkles" s={24} />
              <h3>想深入了解什么？</h3>
              <p>围绕当前资料提问，或选中一段话继续讨论。</p>
              <button onClick={() => send('请用一个例子解释这个概念')}>
                用一个例子解释 <I n="ArrowUpRight" s={14} />
              </button>
            </div>
          )}
          {messages.map((m, i) => (
            <div key={i} className={m.mine ? 'mine' : 'answer'}>
              {m.ref && <small>{m.ref}</small>}
              {m.quote && <blockquote>{m.quote}</blockquote>}
              {m.text}
              {m.id != null && (
                <B i="BookOpen" onClick={() => go('article', m.id, { ai: 'float' })}>
                  查看引用
                </B>
              )}
            </div>
          ))}
          {busy && <div className="answer">{stream}▍</div>}
          <div ref={end} />
        </div>
        <div className="composer">
          {article &&
            (include ? (
              <B i="FileText" size={13} onClick={() => H(false)}>
                {doc.title} <I n="X" s={13} />
              </B>
            ) : (
              <B i="Plus" onClick={() => H(true)}>
                附加当前文章
              </B>
            ))}
          {quote && (
            <div className="bar">
              <blockquote>
                {quoteSource && <b>{quoteSource} · </b>}
                {quote}
              </blockquote>
              <B i="X" label="移除引用" onClick={() => patch({ quote: '' })} />
            </div>
          )}
          <textarea
            aria-label="提问"
            rows="2"
            placeholder="输入问题…"
            value={text}
            onChange={(e) => type(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send(text);
              }
            }}
          />
          <div className="bar">
            <small>离线演示 · 预设回答</small>
            <B
              className="primary"
              i={busy ? 'Square' : 'ArrowUp'}
              label={busy ? '停止' : '发送'}
              disabled={!busy && !text.trim()}
              onClick={() => (busy ? stop() : send(text))}
            />
          </div>
        </div>
        {!dock && !mobile && <span className="grip" onPointerDown={(e) => drag(e, resize)} />}
      </section>
    </>
  );
}
