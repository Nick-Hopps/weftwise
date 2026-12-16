'use client';

import { useMotionPresence } from '@/hooks/use-motion-presence';
import { useState, useRef, useEffect, useCallback, useId } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { apiFetch } from '@/lib/api-fetch';
import { withSubjectParam } from '@/lib/subject-nav';
import { useCurrentSubject } from '@/hooks/use-current-subject';
import { useI18n } from '@/components/i18n-provider';
import WikiLinkPeek, { type WikiLinkPeekPreview } from './wiki-link-peek';

interface WikiLinkProps {
  href: string;
  slug: string;
  subjectSlug?: string;
  children?: React.ReactNode;
  broken?: boolean;
}

interface Peek {
  key: string;
  anchor: DOMRect;
  preview: WikiLinkPeekPreview | null;
  loading: boolean;
  missing?: boolean;
}

const previews = new Map<string, { preview: WikiLinkPeekPreview; until: number }>();

export default function WikiLink({ href, slug, subjectSlug, children, broken = false }: WikiLinkProps) {
  const { t } = useI18n();
  const { slug: current, id } = useCurrentSubject();
  const subject = subjectSlug ?? current;
  const key = JSON.stringify([id, current, subject, slug]);
  const label = useId();
  const target = useRef<HTMLAnchorElement>(null);
  const [active, setActive] = useState<Peek | null>(null);
  const peek = useMotionPresence(active);
  const hiding = useRef<ReturnType<typeof setTimeout>>(undefined);
  const waiting = useRef<ReturnType<typeof setTimeout>>(undefined);
  const request = useRef<AbortController | null>(null);

  const cancel = useCallback(() => {
    clearTimeout(waiting.current);
    clearTimeout(hiding.current);
    request.current?.abort();
    request.current = null;
  }, []);
  const close = useCallback(() => {
    cancel();
    setActive(null);
  }, [cancel]);

  useEffect(() => {
    close();
    return cancel;
  }, [key, broken, close, cancel]);

  useEffect(() => {
    if (!active) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      close();
    };
    document.addEventListener('keydown', escape);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('keydown', escape);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [active, close]);

  const show = async () => {
    cancel();
    if (!target.current || broken) return;
    const anchor = target.current.getBoundingClientRect();
    const cached = previews.get(key);
    if (cached && cached.until > Date.now()) {
      setActive({ key, anchor, preview: cached.preview, loading: false });
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setActive({ key, anchor, preview: null, loading: true });
    try {
      // 跨主题预览保留链接自己的主题，不能追加当前工作区的 subjectId。
      const url = withSubjectParam('/api/pages/' + slug + '?view=preview', subject);
      const res = await apiFetch(url, { signal });
      if (signal.aborted) return;
      if (!res.ok) {
        setActive({ key, anchor, preview: null, missing: res.status === 404, loading: false });
        return;
      }
      const preview = (await res.json()) as WikiLinkPeekPreview;
      if (signal.aborted) return;
      previews.set(key, { preview, until: Date.now() + 30_000 });
      if (previews.size > 100) previews.delete(previews.keys().next().value!);
      setActive({ key, anchor, preview, loading: false });
    } catch {
      if (!signal.aborted) setActive({ key, anchor, preview: null, loading: false });
    } finally {
      if (request.current === controller) request.current = null;
    }
  };

  const leave = () => {
    cancel();
    if (active?.loading) setActive(null);
    else hiding.current = setTimeout(close, 150);
  };

  if (broken) {
    return (
      <span
        title={t('wiki.link.notFound')}
        className="text-danger underline decoration-dashed underline-offset-4 cursor-help"
      >
        {children}
      </span>
    );
  }

  return (
    <span
      onMouseEnter={() => {
        clearTimeout(hiding.current);
        clearTimeout(waiting.current);
        if (!active) waiting.current = setTimeout(show, 350);
      }}
      onMouseLeave={leave}
    >
      <Link
        ref={target}
        href={href}
        prefetch={false}
        aria-describedby={active?.key === key ? label : undefined}
        data-wiki-slug={slug}
        onFocus={() => {
          if (!active) void show();
        }}
        onBlur={close}
        onClick={close}
        className="text-link underline decoration-1 underline-offset-4 decoration-link/40 hover:text-link-hover hover:decoration-link-hover transition-colors duration-fast"
      >
        {children}
      </Link>
      {peek.present?.key === key &&
        createPortal(
          <WikiLinkPeek
            id={label}
            motion={peek.props}
            anchor={peek.present.anchor}
            loading={peek.present.loading}
            preview={peek.present.preview}
            noPreviewLabel={t(peek.present.missing ? 'wiki.link.notFound' : 'wiki.link.noPreview')}
            onMouseEnter={() => clearTimeout(hiding.current)}
            onMouseLeave={leave}
          />,
          document.body,
        )}
    </span>
  );
}
