import { hasVisibleProse, readingLine } from './reader-position';

const metrics = ['visible-body', 'reading-line', 'current-page'] as const;
type Metric = typeof metrics[number];
const nameOf = (metric: Metric) => `scholarlite.translation.${metric}`;

export function clearTranslationTiming() {
  for (const metric of metrics) performance.clearMeasures(nameOf(metric));
}

/**
 * Local paint opportunities, not provider timings or proof of physical display.
 * Only the current click is retained; no document, text, account or model IDs.
 * React commits wake this probe. It never polls while a provider is idle.
 */
export function beginTranslationTiming(root: HTMLElement, page: number, startedAt: number,
  path: 'cache' | 'restore' | 'pending' | 'request') {
  const section = root.querySelector<HTMLElement>(`.page-section[data-page="${page}"]`);
  if (!section) return null;
  const bounds = root.getBoundingClientRect();
  const line = readingLine(root);
  const target = [...section.querySelectorAll<HTMLElement>('.blk.p')].find(element => {
    const box = element.getBoundingClientRect();
    return box.bottom > line && box.top < bounds.bottom;
  });
  const recorded = new Set<Metric>();
  const record = (metric: Metric) => {
    if (recorded.has(metric)) return;
    performance.measure(nameOf(metric), { start: startedAt, end: performance.now(), detail: { path } });
    recorded.add(metric);
  };
  let frame = 0;
  let previous = new Set<HTMLElement>();
  let wasReady = false;
  let finished = false;
  const sample = () => {
    frame = 0;
    if (!section.isConnected || finished) return;
    const rect = section.getBoundingClientRect(), viewport = root.getBoundingClientRect();
    if (rect.bottom <= viewport.top || rect.top >= viewport.bottom) { finished = true; return; }
    let confirm = false;
    if (!recorded.has('visible-body') || (target && !recorded.has('reading-line'))) {
      const current = new Set<HTMLElement>();
      for (const block of section.querySelectorAll<HTMLElement>('.blk.p[data-language="chinese"]')) {
        if (recorded.has('visible-body') && block !== target) continue;
        if (!hasVisibleProse(block, viewport)) continue;
        current.add(block);
        if (previous.has(block)) {
          record('visible-body');
          if (block === target) record('reading-line');
        } else confirm = true;
      }
      previous = current;
    }
    const ready = section.dataset.language === 'chinese' && !!section.querySelector('[data-language="chinese"]');
    if (ready && wasReady) record('current-page');
    if (ready && !wasReady) confirm = true;
    wasReady = ready;
    if (confirm) frame = requestAnimationFrame(sample);
    else if (ready) finished = true;
  };
  const stop = () => { finished = true; cancelAnimationFrame(frame); };
  return {
    commit(visiblePage: number) {
      if (visiblePage !== page) { stop(); clearTranslationTiming(); }
      else if (!finished && !frame) frame = requestAnimationFrame(sample);
    },
    stop,
  };
}
