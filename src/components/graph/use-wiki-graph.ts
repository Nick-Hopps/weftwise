'use client';

/**
 * useWikiGraph —— 持有 cytoscape 实例的完整生命周期：
 * 拉取 /api/graph 数据 → 构建 cy → COSE 布局 → 启动力导向模拟 →
 * 主题/焦点高亮随依赖刷新 → 卸载时清理。
 * 容器间迁移（全屏切换）仍由 MiniGraphView 负责。
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import cytoscape from 'cytoscape';
import { useUIStore } from '@/stores/ui-store';
import { withSubjectParam } from '@/lib/subject-nav';
import { useApiFetch } from '@/lib/api-fetch';
import { readGraphTheme } from '@/lib/theme/read-theme-vars';
import { buildStylesheet, applyHighlight, type GraphMode } from './graph-stylesheet';
import {
  applyMasteryData,
  clearMasteryData,
  summarizeMastery,
  type MasteryBySlug,
  type MasteryDistribution,
} from './mastery-layer';
import { buildGraphElements } from './graph-data';
import { computeLayoutPreset, coseOptions, layoutKey, layoutSchedule, type LayoutSnapshot } from './graph-layout';
import { layoutInput, layoutOffThread, sameLayoutDimensions } from './layout-thread';
import { startForceSimulation, type SimulationHandle } from './force-simulation';

export interface GraphStats {
  nodes: number;
  edges: number;
  orphans: number;
  groups?: string[];
}

export function useWikiGraph(
  compactRef: React.RefObject<HTMLDivElement | null>,
  currentSlug?: string,
  view: 'page' | 'overview' = 'page',
  { onNavigate, initialLayout, closing = false }: {
    onNavigate?: () => void;
    initialLayout?: React.RefObject<LayoutSnapshot | null>;
    /** 首页全图关闭后只保留末帧，重开由 Explorer 换 key。阅读图迁移画布时不传。 */
    closing?: boolean;
  } = {},
) {
  const router = useRouter();
  const subjectSlug = useUIStore((s) => s.currentSubjectSlug);
  const darkMode = useUIStore((s) => s.darkMode);
  // 统一经 useApiFetch 注入 subjectId（/api/graph 非 subject-agnostic）。
  // 父组件 MiniGraphView 用 key={currentSubjectId} 在切主题时强制重挂，
  // 故本实例生命周期内 subjectId 恒定，subjectFetch 身份稳定，run-once effect 不受影响。
  const subjectFetch = useApiFetch();

  const cyRef = useRef<cytoscape.Core | null>(null);
  const simRef = useRef<SimulationHandle | null>(null);
  const stopOnExit = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (!closing) return;
    stopOnExit.current?.();
    // 已经开始的鼠标或触摸拖动由 Cytoscape 在窗口上继续处理，inert 不能中断。
    // 只锁住首页退场保留的实例，阅读图切换全屏时仍可拖动。
    const cy = cyRef.current;
    if (!cy) return;
    cy.autolock(true);
    cy.panningEnabled(false);
    cy.zoomingEnabled(false);
  }, [closing]);

  const [readyGraph, setReadyGraph] = useState<cytoscape.Core | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const [isEmpty, setIsEmpty] = useState(false);
  const [stats, setStats] = useState<GraphStats>({ nodes: 0, edges: 0, orphans: 0 });

  const [mode, setModeState] = useState<GraphMode>('structure');
  const [masteryDist, setMasteryDist] = useState<MasteryDistribution | null>(null);
  const [masteryError, setMasteryError] = useState<string | null>(null);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  /**
   * tap handler 注册在下面的 `[]` 一次性 effect 里，闭包会把挂载时的 `mode` **永久钉死**
   * ——切到掌握度模式后 tap 仍然跳转。本文件已经因为同类问题留过注释（数据 effect 的闭包
   * 把 `currentSlug` 钉在挂载时刻，所以焦点高亮才被拆到独立 effect）。同一个坑不踩第二次。
   */
  const modeRef = useRef<GraphMode>('structure');
  const masteryRequest = useRef<AbortController | null>(null);
  const navigateRef = useRef(onNavigate);
  useEffect(() => { navigateRef.current = onNavigate; }, [onNavigate]);
  const initialCenter = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    initialCenter.current = view === 'page' ? currentSlug : undefined;
  }, [view, currentSlug]);

  // 每次载入或主动重试建立一个实例。主题变化由父组件换 key，焦点与明暗切换只更新样式。
  useEffect(() => {
    if (closing) return; // 动态模块在退场期间才到达。
    const controller = new AbortController();
    const subjectId = useUIStore.getState().currentSubjectId;
    const { signal } = controller;
    let pendingLayout: cytoscape.Layouts | null = null;
    const stop = () => {
      if (signal.aborted) return;
      // stop 会同步触发 layoutstop，先标记失效，避免重新启动模拟。
      controller.abort();
      const layout = pendingLayout;
      layout?.stop();
      masteryRequest.current?.abort();
      if (simRef.current) {
        simRef.current.stop();
        simRef.current = null;
        return; // 已可见的画布留到退场结束。未显示的布局立即释放。
      }
      const cy = cyRef.current;
      cyRef.current = null;
      if (cy && layout) {
        // COSE.stop() 不撤销已排队的最后一帧，仍会批量提交坐标。
        // 先卸下画布和监听，保留空渲染器到这次提交结束，避免 endBatch 访问空指针。
        cy.unmount();
        requestAnimationFrame(() => cy.destroy());
      } else {
        cy?.destroy();
      }
    };
    stopOnExit.current = stop;
    const dispose = () => {
      stopOnExit.current = null;
      stop();
      cyRef.current?.destroy();
      cyRef.current = null;
    };
    setIsLoading(true);
    setReadyGraph(null);
    setLoadFailed(false);
    setIsEmpty(false);

    subjectFetch('/api/graph', { signal })
      .then((res) => {
        if (signal.aborted) return;
        if (!res.ok) throw new Error(`graph ${res.status}`);
        return res.json();
      })
      .then(async (data) => {
        if (signal.aborted) return;
        if (!compactRef.current) return;

        const { elements, stats } = buildGraphElements(data);
        setStats(stats);
        if (!elements.length) {
          setIsEmpty(true);
          setIsLoading(false);
          return;
        }

        const container = compactRef.current;
        const preset = computeLayoutPreset(stats.nodes, stats.edges);
        const schedule = layoutSchedule(stats.nodes, stats.edges);
        let key = initialLayout && schedule.animate
          ? layoutKey(subjectId, container.clientWidth, container.clientHeight, elements)
          : null;
        const saved = key && initialLayout?.current?.key === key ? initialLayout.current.xy : null;
        if (saved) {
          for (let i = 0; i < stats.nodes; i++) {
            elements[i].position = { x: saved[2 * i], y: saved[2 * i + 1] };
          }
        }
        const initialDark = useUIStore.getState().darkMode;
        const initialMode = modeRef.current;
        const cy = cytoscape({
          container,
          elements,
          // COSE 随机化前先读取节点包围盒，第一轮斥力仍依赖原来的网格起点。
          layout: saved ? { name: 'preset', fit: true, padding: preset.padding } : { name: 'grid', fit: false },
          style: buildStylesheet(readGraphTheme(), initialMode),
          minZoom: 0.25,
          maxZoom: 4,
          userZoomingEnabled: true,
          userPanningEnabled: true,
          boxSelectionEnabled: false,
          autoungrabify: false,
        });

        cyRef.current = cy;

        // Cytoscape 先移除旧画布，再通知迁移或销毁。提前记住本次渲染的图层，
        // 在退场末帧用完后将像素面积归零，避免多轮高分屏画布同时等候 GC。
        let layers: NodeListOf<HTMLCanvasElement> | undefined = container.querySelectorAll('canvas');
        const releaseLayers = () => {
          layers?.forEach(canvas => {
            if (!canvas.isConnected) canvas.width = 0;
          });
          layers = undefined;
        };
        cy.on('unmount destroy', releaseLayers);

        // 阅读小图进出全屏时，Cytoscape.mount 会重新安装构造时的样式。
        cy.on('mount', () => {
          releaseLayers();
          layers = cy.container()?.querySelectorAll('canvas');
          if (initialDark !== useUIStore.getState().darkMode || initialMode !== modeRef.current) {
            cy.style(buildStylesheet(readGraphTheme(), modeRef.current));
          }
        });

        cy.on('tap', 'node', (evt) => {
          if (signal.aborted) return;
          const slug = evt.target.id();
          // 掌握度模式的主要意图是**审计**而非导航：选中看证据，面板里另有「打开页面」。
          if (modeRef.current === 'mastery' || evt.target.hasClass?.('fullscreen-title')) {
            setSelectedSlug(slug);
            return;
          }
          masteryRequest.current?.abort();
          navigateRef.current?.();
          router.push(withSubjectParam('/wiki/' + slug, subjectSlug));
        });

        cy.on('mouseover', 'node', (evt) => {
          if (signal.aborted) return;
          evt.target.addClass('labelled');
          const host = evt.cy.container();
          if (host instanceof HTMLElement) host.style.cursor = 'pointer';
        });
        cy.on('mouseout', 'node', (evt) => {
          if (signal.aborted) return;
          evt.target.removeClass('labelled');
          const host = evt.cy.container();
          if (host instanceof HTMLElement) host.style.cursor = 'default';
        });

        const ready = () => {
          simRef.current = startForceSimulation(cy, {
            repulsion: preset.nodeRepulsion / 2.5,
            idealEdgeLen: preset.idealEdgeLength,
          });
          const slug = initialCenter.current;
          const target = slug ? cy.getElementById(slug) : undefined;
          if (target?.nonempty()) cy.center(target);
          setReadyGraph(cy);
          setIsLoading(false);
        };
        if (saved) return ready();

        // 小图的启动开销大于调度收益。大图只在首次布局时启用独立线程。
        if (stats.nodes >= 180 && typeof Worker !== 'undefined') {
          const input = layoutInput(cy);
          const xy = await layoutOffThread(input, signal);
          if (signal.aborted) return;
          if (xy) {
            cy.nodes().positions((_, i) => ({ x: xy[2 * i], y: xy[2 * i + 1] }));
            cy.fit(undefined, preset.padding);
            if (key && initialLayout) initialLayout.current = { key, xy };
            return ready();
          }
          // 回退 COSE 会重新读取尺寸，不能缓存与初始网格混用不同尺寸的结果。
          if (key && !sameLayoutDimensions(cy, input)) key = null;
        }
        const layout = cy.layout({
          ...coseOptions(preset),
          ...schedule,
          fit: true,
        });

        if (schedule.animate) pendingLayout = layout;
        layout.one('layoutstop', () => {
          pendingLayout = null;
          if (signal.aborted) return;
          if (key && initialLayout) {
            // 在持续模拟和拖动之前按节点顺序复制数值，避免保留可变的 position 对象。
            const xy = new Float64Array(stats.nodes * 2);
            for (let i = 0; i < stats.nodes; i++) {
              const { x, y } = cy.getElementById(elements[i].data.id!).position();
              xy[2 * i] = x;
              xy[2 * i + 1] = y;
            }
            if (xy.every(Number.isFinite)) initialLayout.current = { key, xy };
          }
          ready();
        });
        layout.run();
      })
      .catch(() => {
        if (signal.aborted) return;
        dispose();
        setLoadFailed(true);
        setIsLoading(false);
      });

    return dispose;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  // 创建实例时已读取当前主题。替换样式表会重新计算全部元素，选点只需更新高亮类。
  useEffect(() => {
    if (!closing) cyRef.current?.style(buildStylesheet(readGraphTheme(), mode));
  }, [darkMode, mode, closing]);

  // 布局可能跨帧。画布首次显示前使用最新焦点，避免先点亮挂载时的旧文章。
  const focusSlug = selectedSlug ?? currentSlug;
  const focusView = selectedSlug ? 'overview' : view;
  useLayoutEffect(() => {
    if (readyGraph && !closing) applyHighlight(readyGraph, focusSlug, focusView);
  }, [readyGraph, focusSlug, focusView, closing]);

  // 图层只在全屏可切换。关闭、切回结构或重试时使上一轮证据请求失效。
  const resetMode = useCallback(() => {
    masteryRequest.current?.abort();
    const cy = cyRef.current;
    if (cy) clearMasteryData(cy);
    modeRef.current = 'structure';
    setModeState('structure');
    setMasteryDist(null);
    setMasteryError(null);
    setSelectedSlug(null);
  }, []);

  const setMode = useCallback(async (next: GraphMode) => {
    const cy = cyRef.current;
    if (closing || !cy) return;
    if (next === 'structure') return resetMode();
    if (modeRef.current === 'mastery') return;

    masteryRequest.current?.abort();
    const controller = new AbortController();
    masteryRequest.current = controller;
    const { signal } = controller;
    try {
      const res = await subjectFetch('/api/mastery', { signal });
      if (signal.aborted) return;
      if (!res.ok) throw new Error(`mastery ${res.status}`);
      const { masteryBySlug } = (await res.json()) as { masteryBySlug: MasteryBySlug };
      if (signal.aborted) return;
      const nodeIds = cy.nodes().map((n) => n.id());
      applyMasteryData(cy, masteryBySlug ?? {});
      setMasteryDist(summarizeMastery(nodeIds, masteryBySlug ?? {}));
      setMasteryError(null);
      modeRef.current = 'mastery';
      setModeState('mastery');
    } catch (error) {
      if (signal.aborted) return;
      setMasteryError(error instanceof Error ? error.message : String(error));
    }
  }, [subjectFetch, resetMode, closing]);

  return {
    readyGraph, cyRef, simRef, isLoading, isEmpty, loadFailed, retry, stats,
    mode, setMode, resetMode,
    masteryDist, masteryError,
    selectedSlug, setSelectedSlug,
  };
}
