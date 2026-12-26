'use client';

import { useCallback, useEffect, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

type SearchParamValue = string | string[] | null;

/** Tags 两个视图共用的 URL 状态更新器，保留 Subject 与其他未知参数。 */
export function useTagSearchParams() {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const urlQuery = searchParams.get('q') ?? '';
  const [query, setQuery] = useState(urlQuery);

  useEffect(() => {
    // 浏览器前进、后退要回填搜索词，上一轮路由迟到的值不能覆盖正在输入的新字。
    if ((new URLSearchParams(window.location.search).get('q') ?? '') === urlQuery) setQuery(urlQuery);
  }, [urlQuery]);

  const updateSearchParams = useCallback((updates: Record<string, SearchParamValue>) => {
    if ('q' in updates) setQuery(typeof updates.q === 'string' ? updates.q : '');
    // 两页的筛选和排序都只读客户端缓存。连续操作以地址栏刚写入的参数为准，
    // 不等待上一轮 useSearchParams 渲染，也不为每次输入发起页面请求。
    const next = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(updates)) {
      next.delete(key);
      if (Array.isArray(value)) {
        for (const item of value) {
          if (item) next.append(key, item);
        }
      } else if (value) {
        next.set(key, value);
      }
    }
    const params = next.toString();
    const href = params ? `${pathname}?${params}` : pathname;
    try {
      window.history.replaceState(null, '', href);
    } catch {
      // Safari 等浏览器可能限制短时间内的历史写入次数。
      router.replace(href, { scroll: false });
    }
  }, [pathname, router]);

  return { searchParams, updateSearchParams, query };
}
