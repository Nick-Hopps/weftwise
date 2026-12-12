'use client';

import { useMotionPresence } from '@/hooks/use-motion-presence';
import { useState, useRef, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { apiFetch } from '@/lib/api-fetch';
import { useCurrentSubject } from '@/hooks/use-current-subject';
import { useI18n } from '@/components/i18n-provider';
import WikiLinkPeek, { type WikiLinkPeekPreview } from './wiki-link-peek';

interface WikiLinkProps {
  href: string;
  slug: string;
  /** Subject slug when the link explicitly targets a different subject. */
  subjectSlug?: string;
  children?: React.ReactNode;
  broken?: boolean;
}

type PagePreview = WikiLinkPeekPreview;

// Simple in-memory cache to avoid redundant fetches.
// Keyed by `<subjectSlug>:<slug>` so same-slug pages from different subjects
// don't collide — including same-subject links, which fall back to the active
// subject slug rather than the bare slug.
const previewCache = new Map<string, PagePreview | null>();

function previewCacheKey(slug: string, subjectSlug: string): string {
  return `${subjectSlug}:${slug}`;
}

export default function WikiLink({
  href,
  slug,
  subjectSlug,
  children,
  broken = false,
}: WikiLinkProps) {
  const { t } = useI18n();
  const [preview, setPreview] = useState<PagePreview | null>(null);
  const [showPeek, setShowPeek] = useState(false);
  const [loading, setLoading] = useState(false);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const fetchTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const { slug: currentSubjectSlug } = useCurrentSubject();

  const peek = useMotionPresence(showPeek);
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    setShowPeek(false);
    setPreview(null);
    return () => {
      clearTimeout(fetchTimerRef.current);
      clearTimeout(hideTimerRef.current);
      request.current?.abort();
    };
  }, [slug, subjectSlug, currentSubjectSlug, broken]);

  const fetchPreview = useCallback(async () => {
    if (broken) return;

    const effectiveSubjectSlug = subjectSlug ?? currentSubjectSlug;
    const cacheKey = previewCacheKey(slug, effectiveSubjectSlug);

    if (previewCache.has(cacheKey)) {
      setLoading(false);
      setPreview(previewCache.get(cacheKey) ?? null);
      setShowPeek(true);
      return;
    }

    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setLoading(true);
    setShowPeek(true);
    try {
      const previewPath =
        `/api/pages/${slug}?s=${encodeURIComponent(effectiveSubjectSlug)}`;
      const res = await apiFetch(previewPath, { signal });
      if (signal.aborted) return;
      if (!res.ok) {
        previewCache.set(cacheKey, null);
        setPreview(null);
      } else {
        const data = await res.json();
        if (signal.aborted) return;
        const p: PagePreview = {
          title: data.title ?? slug,
          summary: data.summary ?? '',
        };
        previewCache.set(cacheKey, p);
        setPreview(p);
      }
    } catch {
      if (signal.aborted) return;
      setPreview(null);
      previewCache.set(cacheKey, null);
    } finally {
      if (request.current === controller) request.current = null;
      if (!signal.aborted) {
        setLoading(false);
        setShowPeek(true);
      }
    }
  }, [slug, subjectSlug, currentSubjectSlug, broken]);

  const handleMouseEnter = () => {
    clearTimeout(hideTimerRef.current);
    fetchTimerRef.current = setTimeout(fetchPreview, 300);
  };

  const handleMouseLeave = () => {
    clearTimeout(fetchTimerRef.current);
    clearTimeout(hideTimerRef.current);
    request.current?.abort();
    hideTimerRef.current = setTimeout(() => setShowPeek(false), 200);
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
      className="relative inline-block"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      <Link
        href={href}
        data-wiki-slug={slug}
        className="text-link underline decoration-1 underline-offset-4 decoration-link/40 hover:text-link-hover hover:decoration-link-hover transition-colors duration-fast"
      >
        {children}
      </Link>

      {peek.present && (
        <WikiLinkPeek
          motion={peek.props}
          loading={loading}
          preview={preview}
          noPreviewLabel={t('wiki.link.noPreview')}
          onMouseEnter={() => { if (hideTimerRef.current) clearTimeout(hideTimerRef.current); }}
          onMouseLeave={handleMouseLeave}
        />
      )}
    </span>
  );
}
