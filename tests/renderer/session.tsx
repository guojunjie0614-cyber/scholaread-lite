import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import type { Block, Paper } from '@shared/types';
import { usePaperSession } from '@/components/usePaperSession';
import { closed, released, runs, REFLOW_ENGINE_VERSION } from './session-fixture';

export async function exerciseSession() {
  const snapshots = new Map<string, Block[]>();
  const saves: string[] = [];
  const positionReads: string[] = [];
  const messages: string[] = [];
  const notify = (text: string) => messages.push(text);
  Object.assign(window.lite, {
    blocks: {
      list: async (id: string) => snapshots.get(id) ?? [],
      save: async (id: string, blocks: Block[]) => {
        saves.push(blocks[0].text);
        snapshots.set(id, blocks);
      },
    },
    notes: { list: async () => [] },
    progress: { get: async (id: string) => {
      positionReads.push(id);
      const saved = { page: 3, mode: 'reflow', scroll: 2450 };
      if (id === 'legacy') return saved;
      return id === 'A' ? { ...saved, anchor: { pageFraction: .4 } } : null;
    } },
    papers: { opened: async () => ({}), update: async () => {} },
  });
  let session!: ReturnType<typeof usePaperSession>;
  function Probe() {
    const [, setPapers] = useState<Paper[]>([]);
    session = usePaperSession(setPapers, true, notify);
    return null;
  }
  const root = createRoot(document.getElementById('root')!);
  const settle = async () => {
    for (let i = 0; i < 3; i++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  };
  const check = (ok: boolean, message: string) => { if (!ok) throw new Error(message); };
  flushSync(() => root.render(<Probe />));
  flushSync(() => { session.choosePaper('A'); });
  await settle();
  check(runs[0]?.id === 'A' && runs[0].preview?.page === 3, 'automatic analysis did not prioritize the saved page');
  const draft: Block = { id: 'draft', paperId: 'A', page: 3, ord: 0, kind: 'p', text: 'Not yet verified' };
  runs[0].preview!.publish([draft]);
  runs[0].onProgress(3, 30);
  await settle();
  check(session.analyzing?.preview?.[0] === draft && !session.blocks.length && !saves.length,
    'preview leaked into committed blocks before the document was complete');
  flushSync(() => { session.choosePaper('B'); session.choosePaper('A'); });
  await settle();
  check(runs[0].signal.aborted && runs[1]?.id === 'A', 'batched A → B → A reused a stale session');
  runs[0].preview!.publish([draft]);
  runs[0].onProgress(30, 30);
  runs[0].finish('obsolete');
  await settle();
  check(!saves.length && session.analyzing?.done === 0 && !session.analyzing.preview, 'stale preview, progress or save');
  session.reanalyze();
  check(runs[1].signal.aborted, 'manual reanalysis did not cancel old automatic analysis');
  runs[1].reject(new Error('obsolete'));
  runs[2].finish('latest');
  await settle();
  check(saves.join() === 'latest' && session.blocks[0]?.analysisVersion === REFLOW_ENGINE_VERSION,
    'only the latest completed analysis may commit');
  check(messages.length === 1 && messages[0].includes('已重新解析'), 'obsolete error leaked');
  session.reanalyze();
  check(!runs[3].preview, 'manual reanalysis must keep the previous snapshot');
  runs[3].reject(new Error('expected failure'));
  await settle();
  check(messages[1] === 'expected failure' && session.blocks[0].text === 'latest' && !session.analyzing,
    'failed reanalysis discarded the previous snapshot');
  session.reanalyze();
  flushSync(() => { session.choosePaper('C'); });
  await settle();
  check(runs[4].signal.aborted && session.blocks.length === 0 && runs[5]?.id === 'C', 'switch did not cancel pending run');
  const revision = session.readerRevision;
  runs[5].preview!.publish([{ ...draft, paperId: 'C' }]);
  runs[5].onProgress(3, 30);
  await settle();
  check(!!session.analyzing?.preview && !session.blocks.length, 'first-open preview was not isolated');
  runs[5].finish('complete');
  await settle();
  check(session.readerRevision === revision && !session.analyzing && session.blocks[0]?.text === 'complete',
    'first-open promotion remounted the Reader or failed to publish atomically');
  flushSync(() => { session.choosePaper('A'); });
  await settle();
  check(!session.analyzing && session.blocks[0]?.text === 'latest' && runs.length === 6,
    'opening the complete current snapshot triggered unnecessary parsing');
  snapshots.set('D', [{ ...draft, paperId: 'D', text: 'old', analysisVersion: REFLOW_ENGINE_VERSION - 1 }]);
  flushSync(() => { session.choosePaper('D'); });
  await settle();
  check(runs[6]?.id === 'D' && !runs[6].preview && session.blocks[0]?.text === 'old',
    'automatic upgrade displaced an existing snapshot');
  flushSync(() => { session.choosePaper('legacy'); });
  await settle();
  check(runs[7]?.id === 'legacy' && !runs[7].preview, 'absolute offsets need document coordinates');
  flushSync(() => { session.choosePaper('short'); });
  await settle();
  check(runs[8]?.id === 'short' && !runs[8].preview && !positionReads.includes('short'),
    'short papers should not mount a preview or request a second position read');
  root.unmount();
  runs[4].finish('late');
  runs[6].finish('after switch');
  runs[7].finish('after switch');
  runs[8].finish('after unmount');
  await settle();
  check(runs.slice(6).every(run => run.signal.aborted) &&
    released.join() === 'A,A,C,A,D,legacy,short' && released.join() === closed.join(),
    'unmount did not abort or release PDF resources exactly once');
  check(saves.join() === 'latest,complete' && messages.length === 2, 'late output after cancellation');
}
