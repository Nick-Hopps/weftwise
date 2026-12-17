import React, { useState, useRef } from 'react';
import { I, B, Tabs, Modal, Empty, useDesk, cx } from './ui';
import { colors, routes, sources, neighbors } from './data';
import { stages } from './overlays';
import { Art } from './explore';
export function Shelf() {
  const { db, pref, changeSpace, space, all, view, toast, approve } = useDesk();
  const [q, Q] = useState(''),
    [target, T] = useState(view === 2 ? {} : null);
  const save = () => {
    const list = [...db.spaces];
    list[target.i ?? list.length] = {
      name: target.name.trim(),
      info: target.info || '',
      icon: target.icon || 'BookOpen',
      color: target.color ?? 0,
    };
    pref({ spaces: list });
    T(null);
    toast('主题已保存在样本中');
  };
  return (
    <div className="container shelf">
      <div className="bar">
        <h1>我的知识库</h1>
        <B i="Plus" className="primary" onClick={() => T({})}>
          新建主题
        </B>
      </div>
      <div className="bar filters">
        <div className="field">
          <I n="Search" />
          <input value={q} onChange={(e) => Q(e.target.value)} placeholder="搜索主题" />
        </div>
        <Tabs
          items={[<I n="LayoutGrid" key={1} />, <I n="List" key={2} />]}
          value={db.shelf}
          set={(shelf) => pref({ shelf })}
          label="书架或列表"
        />
      </div>
      <div className={cx('shelves', db.shelf && 'list')}>
        {db.spaces.map((s, i) => {
          if (!s?.name.includes(q)) return null;
          const items = all.filter((p) => p.space === i);
          return (
            <div className="shelf-item panel" key={i} style={{ '--art': colors[s.color] }}>
              <button onClick={() => changeSpace(i)}>
                <span className="subject-icon">
                  <I n={s.icon} s={24} />
                </span>
                <div className="grow">
                  <h2>
                    {s.name}
                    {space === i && <small>当前</small>}
                  </h2>
                  <p>{s.info || '尚未添加描述'}</p>
                </div>
                <small>
                  {items.length} 篇知识　·　{new Set(items.map((d) => d.source)).size} 份来源
                </small>
              </button>
              <B label={'管理' + s.name} i="Ellipsis" onClick={() => T({ ...s, i })} />
            </div>
          );
        })}
      </div>
      {!db.spaces.some((s) => s?.name.includes(q)) && (
        <Empty
          title="没有找到主题"
          hint="尝试更短的关键词。"
          action={<B onClick={() => Q('')}>清空搜索</B>}
        />
      )}
      {target && (
        <Modal title={target.i == null ? '新建主题' : '主题设置'} close={() => T(null)}>
          <div className="padded form">
            <label>
              主题名称
              <input
                data-focus
                placeholder="给知识空间命名"
                value={target.name || ''}
                onChange={(e) => T({ ...target, name: e.target.value })}
              />
            </label>
            <label>
              描述
              <textarea
                placeholder="这个主题包含什么？"
                value={target.info || ''}
                onChange={(e) => T({ ...target, info: e.target.value })}
              />
            </label>
            <div className="hstack">
              {['BrainCircuit', 'Orbit', 'Shapes', 'BookOpen', 'Feather', 'Music', 'Globe', 'Leaf'].map(
                (n) => (
                  <B
                    key={n}
                    i={n}
                    label={n}
                    active={(target.icon || 'BookOpen') === n}
                    onClick={() => T({ ...target, icon: n })}
                  />
                ),
              )}
            </div>
            <div className="hstack swatches">
              {colors.map((c, i) => (
                <button
                  key={i}
                  onClick={() => T({ ...target, color: i })}
                  style={{ background: c }}
                  aria-label={'颜色 ' + (i + 1)}
                >
                  {(target.color ?? 0) === i && <I n="Check" s={15} />}
                </button>
              ))}
            </div>
            <div className="actions">
              {target.i >= 4 && space !== target.i && (
                <B
                  className="danger"
                  onClick={() =>
                    approve('删除这个自建的演示主题？', () => {
                      pref({ spaces: db.spaces.map((s, i) => (i === target.i ? null : s)) });
                      T(null);
                    })
                  }
                >
                  删除自建主题
                </B>
              )}
              <B onClick={() => T(null)}>取消</B>
              <B className="primary" onClick={save} disabled={!target.name?.trim()}>
                保存主题
              </B>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
export function Ingest() {
  const { db, space, go, startTask, pref, toast } = useDesk();
  const [input, T] = useState(''),
    [file, F] = useState(''),
    [kind, K] = useState(0),
    [target, N] = useState(space),
    [over, O] = useState(false);
  const pick = useRef(),
    url = /^https?:\/\/\S+$/i.test(input.trim()),
    auto = file ? '文件' : url ? '网页链接' : input ? '文本' : '自动识别';
  function add(f) {
    if (f) {
      F(f.name);
      K(0);
      T('');
    }
  }
  const tasks = db.tasks
    .map((t, i) => ({ ...t, i }))
    .filter((t) => t.type === '采集' && (t.space ?? 0) === target);
  return (
    <div className="container ingest">
      <div className="intro">
        <span className="ingest-icon">
          <I n="BookPlus" s={27} />
        </span>
        <h1>添加新的知识</h1>
        <p>将资料交给织识，整理到你的知识库。</p>
      </div>
      <div
        className={cx('entry panel', over && 'over')}
        onDragOver={(e) => {
          e.preventDefault();
          O(true);
        }}
        onDragLeave={() => O(false)}
        onDrop={(e) => {
          e.preventDefault();
          O(false);
          add(e.dataTransfer.files[0]);
        }}
      >
        {file ? (
          <div className="file-preview">
            <I n="FileText" s={27} />
            {file}
            <B i="X" label="移除文件" onClick={() => F('')} />
          </div>
        ) : (
          <textarea
            rows={5}
            value={input}
            onPaste={(e) => add(e.clipboardData.files[0])}
            onChange={(e) => T(e.target.value)}
            placeholder="粘贴网页链接、输入文本或拖入一份文件…"
          />
        )}
        <div className="bar">
          <input
            type="file"
            hidden
            ref={pick}
            onChange={(e) => {
              add(e.target.files[0]);
              e.target.value = '';
            }}
          />
          <B i="Paperclip" onClick={() => pick.current.click()}>
            添加文件
          </B>
          <select aria-label="输入类型" value={kind} disabled={!!file} onChange={(e) => K(+e.target.value)}>
            <option value={0}>{auto}</option>
            <option value={1}>纯文本</option>
            <option value={2}>Markdown</option>
            <option value={3}>网页链接</option>
          </select>
          <span className="grow" />
          <select aria-label="采集目标主题" value={target} onChange={(e) => N(+e.target.value)}>
            {db.spaces.map(
              (s, i) =>
                s && (
                  <option value={i} key={i}>
                    {s.name}
                  </option>
                ),
            )}
          </select>
          <B
            i="ArrowUp"
            className="primary"
            label="开始模拟采集"
            disabled={(!file && !input.trim()) || (kind === 3 && !url)}
            onClick={() => {
              startTask(
                file || input.trim().split('\n')[0].slice(0, 52),
                '采集',
                target === 0 ? 3 : target === 1 ? 16 : target === 2 ? 19 : null,
                target,
              );
              T('');
              F('');
              K(0);
            }}
          />
        </div>
      </div>
      <small className="center">
        {kind === 3 && !url
          ? '请输入有效的 http 或 https 链接'
          : '离线演示 · 仅读取文件名，不上传资料或访问链接'}
      </small>
      <div className="bar section-title">
        <h2>最近采集</h2>
        <B className="text-btn" onClick={() => go('tasks')}>
          任务中心 <I n="ChevronRight" />
        </B>
      </div>
      {tasks.length ? (
        <div className="panel ingest-list">
          {tasks.map((t) => (
            <button key={t.i} onClick={() => go('tasks', undefined, { index: t.i })}>
              <I
                n={t.step === 5 ? 'CircleCheck' : 'LoaderCircle'}
                className={t.step === 5 ? 'ok' : 'accent'}
              />
              <div className="grow">
                <b>{t.title}</b>
                <small>{t.step === 5 ? t.info : stages[t.step] || '采集未完成'}</small>
              </div>
              <I n="ChevronRight" />
            </button>
          ))}
        </div>
      ) : (
        <p className="muted">这个主题尚无采集记录。</p>
      )}
    </div>
  );
}
export function Management() {
  const { page, pages, db, tag, go, view, patch, id, index, pref, space, toast } = useDesk();
  const [q, Q] = useState(''),
    [filter, F] = useState(0),
    [idx, S] = useState(tag ? [...new Set(pages.map((d) => d.tag))].indexOf(tag) : index),
    [mobileOpen, O] = useState(false),
    [confirming, C] = useState(false);
  const tasks = page === 'tasks',
    history = page === 'history',
    health = page === 'health',
    tags = page === 'tags',
    reading = history && view === 1;
  const groups = [...new Set(pages.map((d) => d.tag))];
  const issues = ['缺少关联页面', '需要核对的表述', '孤立段落'];
  const list = tasks
    ? db.tasks.map((t, i) => ({ ...t, i, sub: t.type + ' · ' + (stages[t.step] || '失败') }))
    : tags
      ? groups.map((g, i) => ({ title: g, sub: pages.filter((d) => d.tag === g).length + ' 篇知识', i }))
      : health
        ? pages
            .slice(0, 3)
            .map((d, i) => ({
              i,
              id: d.id,
              title: issues[i],
              sub: d.title,
              fixed: db.fixed.includes(d.id),
            }))
        : reading
          ? db.readOrder
              .map((i) => pages.find((p) => p.id === i))
              .filter(Boolean)
              .map((p, i) => ({
                ...p,
                i,
                sub:
                  db.progress[p.id] === 100
                    ? '已读'
                    : db.progress[p.id]
                      ? db.progress[p.id] + '%'
                      : '最近访问',
              }))
          : [...pages]
              .sort((a, b) => Number(b.id === id) - Number(a.id === id))
              .slice(0, 7)
              .map((p, i) => ({
                ...p,
                i,
                sub: (i % 2 ? '新建' : '更新') + ' · 12 月 ' + (16 - i) + ' 日',
              }));
  const filtered = list.filter(
    (t) =>
      (t.title + t.sub).toLowerCase().includes(q.toLowerCase()) &&
      (!filter ||
        (tasks
          ? filter === 1
            ? t.step < 5 && t.step >= 0
            : filter === 2
              ? t.step === 5
              : t.step < 0
          : filter === 1
            ? !t.fixed
            : t.fixed)),
  );
  const row = filtered.find((t) => t.i === idx) || filtered[0],
    target = pages.find((d) => d.id === row?.id);
  function select(i) {
    S(i);
    O(true);
  }
  function action() {
    if (health) {
      pref({ fixed: [...db.fixed, row.id] });
      toast('已模拟修复该问题');
    } else if (tasks) {
      pref({
        tasks: db.tasks.map((t, i) =>
          i === row.i ? { ...t, step: t.step < 0 ? 0 : -1, info: t.step < 0 ? '重试中' : '已取消' } : t,
        ),
      });
      toast('已更新任务状态');
    } else {
      pref({ edits: { ...db.edits, [row.id]: target.summary } });
      toast('已恢复到演示版本');
    }
    C(false);
  }
  return (
    <div className="container management">
      <div className="bar">
        <h1>{routes[page]}</h1>
        {health && (
          <B
            className="primary"
            i="Activity"
            onClick={() => {
              pref({ fixed: db.fixed.filter((i) => !pages.some((p) => p.id === i)) });
              F(0);
              toast('已重新加载体检样本');
            }}
          >
            开始体检
          </B>
        )}
        {tasks && (
          <B i="Plus" className="primary" onClick={() => go('ingest')}>
            新建采集
          </B>
        )}
      </div>
      <p className="dim">
        {health
          ? '复核示例问题，查看影响范围并逐项处理。'
          : tasks
            ? '跟踪所有主题的模拟任务，查看执行阶段和处理结果。'
            : history
              ? '回顾文章改动和最近浏览的内容。'
              : '从标签浏览主题内的知识页面。'}
      </p>
      <div className="bar filters">
        {history ? (
          <Tabs
            items={['版本历史', '阅读记录']}
            value={view}
            set={(view) => {
              patch({ view });
              S(0);
              Q('');
            }}
          />
        ) : !tags ? (
          <Tabs
            items={tasks ? ['全部', '进行中', '已完成', '失败'] : ['全部', '待处理', '已解决']}
            value={filter}
            set={F}
          />
        ) : (
          <b>{groups.length} 个标签</b>
        )}
        <div className="field">
          <I n="Search" />
          <input placeholder="搜索当前列表" value={q} onChange={(e) => Q(e.target.value)} />
        </div>
      </div>
      {!row ? (
        <Empty
          title="当前没有匹配记录"
          hint="尝试调整关键词或筛选条件。"
          action={
            <B
              onClick={() => {
                Q('');
                F(0);
              }}
            >
              清除筛选
            </B>
          }
        />
      ) : (
        <div className={cx('management-grid panel', mobileOpen && 'details-open')}>
          <div
            className="records"
            onKeyDown={(e) => {
              if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
              e.preventDefault();
              const j = filtered.indexOf(row) + (e.key === 'ArrowDown' ? 1 : -1);
              if (filtered[j]) {
                select(filtered[j].i);
                e.currentTarget.children[j].focus();
              }
            }}
          >
            {filtered.map((t) => (
              <button key={t.i} className={t === row ? 'chosen' : ''} onClick={() => select(t.i)}>
                <I
                  n={
                    tags
                      ? 'Hash'
                      : health
                        ? t.fixed
                          ? 'CheckCircle2'
                          : 'CircleAlert'
                        : tasks
                          ? 'ListChecks'
                          : 'FileClock'
                  }
                />
                <div className="grow">
                  <b>{t.title}</b>
                  <small>
                    {t.sub}
                    {t.fixed ? ' · 已解决' : ''}
                  </small>
                </div>
                <I n="ChevronRight" s={14} />
              </button>
            ))}
          </div>
          <div className="details">
            <B className="back-list" i="ArrowLeft" onClick={() => O(false)}>
              列表
            </B>
            <small>{row.sub}</small>
            <h2>{row.title}</h2>
            {tasks ? (
              <>
                <div className="timeline">
                  {stages.map((v, i) => (
                    <div
                      key={i}
                      className={cx(
                        'hstack',
                        row.step > i || row.step === 5 ? 'ok' : row.step === i ? 'accent' : 'muted',
                      )}
                    >
                      <I
                        n={
                          row.step > i || row.step === 5
                            ? 'CircleCheck'
                            : row.step === i
                              ? 'LoaderCircle'
                              : 'Circle'
                        }
                      />
                      {v}
                    </div>
                  ))}
                </div>
                <p>{row.info}</p>
                {row.step !== 5 ? (
                  <B className="outline" onClick={() => C(true)}>
                    {row.step < 0 ? '重试任务' : '取消任务'}
                  </B>
                ) : (
                  row.id != null && (
                    <B className="outline" onClick={() => go('article', row.id)}>
                      打开示例文章
                    </B>
                  )
                )}
              </>
            ) : tags ? (
              <div className="recent">
                {pages
                  .filter((d) => d.tag === row.title)
                  .map((d) => (
                    <button key={d.id} onClick={() => go('article', d.id)}>
                      <I n="FileText" />
                      {d.title}
                      <I n="ArrowUpRight" s={15} />
                    </button>
                  ))}
              </div>
            ) : (
              <>
                <p>{target.summary}</p>
                {health ? (
                  <div className="callout">
                    {row.fixed
                      ? '已在设计稿中模拟处理。'
                      : [
                          '可以补充一条指向相关概念的链接。',
                          '建议对照来源，确认此处定义是否适用于全部场景。',
                          '建议将该段落与前一节的例子联系起来。',
                        ][row.i]}
                  </div>
                ) : (
                  !reading && (
                    <>
                      <h4>版本差异 · 示例</h4>
                      <del>{target.title} 的基本定义。</del>
                      <ins>{target.example}</ins>
                    </>
                  )
                )}
                <div className="hstack">
                  <B className="outline" onClick={() => go('article', target.id, { restore: reading })}>
                    打开文章
                  </B>
                  {!reading && !row.fixed && (
                    <B className="tint" onClick={() => C(true)}>
                      {health ? '修复问题' : '恢复此版本'}
                    </B>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {confirming && (
        <Modal title="确认操作" close={() => C(false)}>
          <div className="padded">
            将对「{row.title}」执行模拟
            {health ? '修复' : tasks ? (row.step < 0 ? '重试' : '取消') : '版本恢复'}
            。仅修改浏览器内的样本。
            <div className="actions">
              <B onClick={() => C(false)}>返回</B>
              <B className="primary" onClick={action}>
                确认
              </B>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
