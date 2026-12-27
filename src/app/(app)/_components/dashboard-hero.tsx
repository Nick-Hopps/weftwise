'use client';

import { FileText, Globe, NotebookPen, Search } from 'lucide-react';
import { useUIStore } from '@/stores/ui-store';
import { WeftwiseMark } from '@/components/shared/weftwise-mark';
import { useI18n } from '@/components/i18n-provider';
import { Button } from '@/components/ui/button';
import { DashboardIngestHero } from './dashboard-ingest-hero';

export function DashboardHero() {
  const { t } = useI18n();
  const search = useUIStore((s) => s.toggleCommandPalette);

  return (
    <section className="mx-auto flex min-h-full max-w-3xl flex-col items-center justify-center px-6 py-12 text-center">
      <div className="map-illustration relative mb-6 aspect-[2/1] w-full max-w-[440px]" aria-hidden>
        <svg viewBox="0 0 440 220" className="absolute inset-0 h-full w-full" fill="none">
          <ellipse cx="220" cy="110" rx="188" ry="94" stroke="rgb(var(--color-border-strong))" strokeDasharray="3 6" />
          <ellipse cx="220" cy="110" rx="128" ry="66" stroke="rgb(var(--color-border-strong))" />
          <path d="M75 53Q174 38 220 110T378 81M220 110Q151 107 120 183" stroke="rgb(var(--color-accent-primary) / .5)" strokeWidth="1.5"/>
          <circle cx="32" cy="110" r="5" fill="rgb(var(--map-in))"/>
          <circle cx="275" cy="200" r="5" fill="rgb(var(--map-out))"/>
          <circle cx="297" cy="57" r="4" fill="rgb(var(--map-both))"/>
          <circle cx="337" cy="137" r="4" fill="rgb(var(--map-in))"/>
        </svg>
        {[
          { Icon: FileText, x: 17, y: 24, direction: 'out' },
          { Icon: Globe, x: 86, y: 37, direction: 'in' },
          { Icon: NotebookPen, x: 27, y: 83, direction: 'both' },
        ].map(({ Icon, x, y, direction }) => (
          <span key={direction} className="absolute grid h-11 w-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-xl border border-border bg-surface text-[rgb(var(--node-color))] shadow-sm" data-direction={direction} style={{ left: x + '%', top: y + '%' }}>
            <Icon className="h-5 w-5" />
          </span>
        ))}
        <span className="absolute left-1/2 top-1/2 grid h-[74px] w-[74px] -translate-x-1/2 -translate-y-1/2 place-items-center rounded-[22px] border border-border bg-surface shadow-md">
          <WeftwiseMark size={49} />
        </span>
      </div>
      <h1 className="text-balance font-display text-3xl font-semibold tracking-tight sm:text-4xl">{t('explore.empty')}</h1>
      <p className="mb-7 mt-4 max-w-md text-sm leading-7 text-foreground-secondary sm:text-base">{t('explore.emptyBody')}</p>
      <DashboardIngestHero />
      <Button intent="ghost" className="mt-4 min-h-11 text-accent lg:min-h-0" onClick={search}>
        <Search className="h-4 w-4" />{t('explore.searchOthers')}
      </Button>
    </section>
  );
}
