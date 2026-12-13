import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import type { Block, Paper } from '@shared/types';
import { usePaperSession } from '@/components/usePaperSession';
import { closed, released, runs, REFLOW_ENGINE_VERSION } from './session-fixture';

export async function exerciseSession() {
  const snapshots = new Map<string, Block[]>();
  const saves: string[] = [];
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
  check(runs[0]?.id === 'A', 'automatic analysis did not start');
  flushSync(() => { session.choosePaper('B'); session.choosePaper('A'); });
  await settle();
  check(runs[0].signal.aborted && runs[1]?.id === 'A', 'batched A → B → A reused a stale session');
  runs[0].onProgress(4, 4);
  runs[0].finish('obsolete');
  await settle();
  check(!saves.length && session.analyzing?.done === 0, 'stale progress or save');
  session.reanalyze();
  check(runs[1].signal.aborted, 'manual reanalysis did not cancel old automatic analysis');
  runs[1].reject(new Error('obsolete'));
  runs[2].finish('latest');
  await settle();
  check(saves.join() === 'latest' && session.blocks[0]?.analysisVersion === REFLOW_ENGINE_VERSION,
    'only the latest completed analysis may commit');
  check(messages.length === 1 && messages[0].includes('已重新解析'), 'obsolete error leaked');
  session.reanalyze();
  runs[3].reject(new Error('expected failure'));
  await settle();
  check(messages[1] === 'expected failure' && session.blocks[0].text === 'latest' && !session.analyzing,
    'failed reanalysis discarded the previous snapshot');
  session.reanalyze();
  flushSync(() => { session.choosePaper('C'); });
  await settle();
  check(runs[4].signal.aborted && session.blocks.length === 0 && runs[5]?.id === 'C', 'switch did not cancel pending run');
  root.unmount();
  runs[4].finish('late');
  runs[5].finish('after unmount');
  await settle();
  check(runs[5].signal.aborted && released.join() === 'A,A,C' && released.join() === closed.join(),
    'unmount did not abort or release PDF resources exactly once');
  check(saves.join() === 'latest' && messages.length === 2, 'late output after cancellation');
}
