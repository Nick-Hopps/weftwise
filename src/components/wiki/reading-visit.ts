import {
  READING_MIN_VISIT_MS,
  READ_DWELL_MS,
  READ_PROGRESS_THRESHOLD,
  type ReadingDetail,
  type ReadingLocation,
  type ReadingWrite,
} from '@/lib/contracts';

/** 一次打开文章的本地状态。切换对照列不重置计时，服务端的历史峰值不计入本次重读。 */
export class ReadingVisit {
  private shownAt: number | null = null;
  private elapsed = 0;
  private current?: ReadingDetail;
  private location?: ReadingLocation;
  private peak = 0;
  private fits = false;
  private dirty = false;
  private blocked = false;
  private waitForMove = false;
  private pending?: ReadingWrite;

  constructor(
    private slug: string,
    private bodyVersion: string,
  ) {}

  get paused() {
    return this.shownAt === null;
  }

  visible(shown: boolean, now: number) {
    if (shown && this.shownAt === null) this.shownAt = now;
    if (!shown && this.shownAt !== null) {
      this.elapsed += Math.max(0, now - this.shownAt);
      this.shownAt = null;
    }
  }

  observe(location: ReadingLocation, body: { scrollable: boolean; progress: number }, moved: boolean) {
    if (this.shownAt === null) return;
    this.fits = !body.scrollable;
    if (moved || !this.location) this.location = location;
    if (!moved) return;
    this.dirty = true;
    this.blocked = false;
    this.waitForMove = false;
    if (body.scrollable) this.peak = Math.max(this.peak, body.progress);
  }

  receive(detail: ReadingDetail) {
    if (this.pending) return;
    if (this.current && this.current.record?.revision !== detail.record?.revision) {
      this.conflicted(detail);
    } else this.current = detail;
  }

  take(now: number): ReadingWrite | null {
    if (
      !this.location ||
      this.pending ||
      this.blocked ||
      this.waitForMove ||
      this.current?.bodyVersion !== this.bodyVersion
    )
      return null;
    const visibleMs = Math.floor(this.elapsed + (this.shownAt === null ? 0 : Math.max(0, now - this.shownAt)));
    if (visibleMs < READING_MIN_VISIT_MS) return null;
    const { record } = this.current;
    const peak = this.fits && visibleMs >= READ_DWELL_MS ? 100 : this.peak;
    const readNow = visibleMs >= READ_DWELL_MS && peak >= READ_PROGRESS_THRESHOLD;
    if (!this.dirty && !(readNow && (record?.furthest !== 100 || record.hasUpdate))) return null;
    this.dirty = false;
    return (this.pending = {
      action: 'save',
      slug: this.slug,
      bodyVersion: this.bodyVersion,
      revision: record?.revision ?? null,
      peak,
      location: this.location,
      visibleMs,
    });
  }

  confirm(): ReadingWrite | null {
    const record = this.current?.record;
    if (this.pending || !record?.hasUpdate || this.current?.bodyVersion !== this.bodyVersion) return null;
    return (this.pending = {
      action: 'acknowledge',
      slug: this.slug,
      revision: record.revision,
      bodyVersion: this.bodyVersion,
    });
  }

  saved(detail: ReadingDetail) {
    this.pending = undefined;
    this.current = detail;
    this.blocked = false;
  }

  conflicted(detail: ReadingDetail) {
    this.saved(detail);
    this.dirty = false;
    this.peak = 0;
    this.waitForMove = true;
  }

  failed() {
    if (this.pending?.action === 'save') {
      this.blocked = true;
      this.dirty = true;
    }
    this.pending = undefined;
  }

  retry() {
    this.blocked = false;
  }
}
