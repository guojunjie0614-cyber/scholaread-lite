import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { NotesPanel } from '@/components/NotesPanel';
import { ChatPanel } from '@/chat/ChatPanel';
import type { ChatRequest, ChatSendInput, ChatState } from '@shared/chat-types';
import type { Block, Note } from '@shared/types';

/** Exercise the real reading side panel without invoking a provider or reading a profile. */
export async function exerciseAnswerLinks() {
  const root = createRoot(document.getElementById('root')!);
  const check = (value: unknown, label: string) => { if (!value) throw new Error(label); };
  const settle = async () => {
    for (let i = 0; i < 4; i++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  };
  const click = async (selector: string) => {
    const el = document.querySelector<HTMLButtonElement>(selector);
    check(el && !el.disabled, 'missing control: ' + selector);
    el!.click();
    await settle();
  };
  const paper = { id: 'paper', pageCount: 3 };
  const block: Block = { id: 'new-id', paperId: paper.id, page: 2, kind: 'p', text: 'An estimate under load.', ord: 0 };
  const conversation = { id: 'conversation', title: 'Example', paperId: paper.id, providerId: 'codex' as const,
    contextMode: 'paper' as const, createdAt: '', updatedAt: '', model: '' };
  const source = { paperId: paper.id, page: 2, kind: block.kind, blockId: 'old-id', quote: block.text, before: '', after: '' };
  const answer = { role: 'assistant' as const, id: 'answer', conversationId: conversation.id, text: 'See [link](https://invalid.example/).',
    status: 'complete' as const, createdAt: '', references: [], attachments: [], messageReferences: [], evidence: { sources: [source], rejected: 1 } };
  const state: ChatState = { conversation, running: false, messages: [] };
  const sent: ChatSendInput[] = [];
  const saved: Note[] = [];
  const jumps: string[] = [];
  Object.assign(window.lite, {
    chat: {
      providers: async () => [{ id: 'codex', label: 'Fake', available: true, images: true, config: {} }],
      list: async () => [conversation], catalog: async () => ({ models: [] }), get: async () => state,
      onEvent: () => () => {},
      send: async (input: ChatSendInput) => { sent.push(input); state.messages = [answer]; },
      saveNote: async (conversationId: string, messageId: string) => {
        check(conversationId === conversation.id && messageId === answer.id, 'save did not identify the answer');
        return { id: 'note', paperId: paper.id, body: answer.text, evidence: answer.evidence, createdAt: '2026-01-01' };
      },
    },
  });
  const noop = () => {};
  const onSource = (page: number, id?: string) => jumps.push(page + ':' + (id ?? 'original'));
  const ref = { id: 'excerpt', paperId: paper.id, title: 'paper', page: 2, blockIds: [block.id], quote: 'estimate' };
  const show = (request: ChatRequest | null = null) => flushSync(() => root.render(
    <ChatPanel paper={paper} blocks={[block]} request={request} onRequestHandled={noop}
      onError={message => { throw new Error(message); }} onSaveNote={note => saved.push(note)}
      onJump={noop} onSource={onSource} />));
  show();
  await settle();
  check(document.querySelector('button.chat-scope')?.textContent === '仅附加材料', 'full paper silently selected');
  await click('.chat-empty button');
  check(document.querySelector('button.chat-scope')?.textContent === '论文全文', 'summary did not disclose full-paper context');
  show({ id: 'quick', paperId: paper.id, text: 'Explain this', autoSend: true, reference: ref });
  await settle();
  check(sent[0]?.scope === 'selection' && sent[0]?.references?.length === 1 && sent[0].text === 'Explain this', 'quick send inherited the full draft');
  check(document.querySelector('textarea')?.value.startsWith('请概括'), 'quick send lost unrelated draft text');
  check(!document.querySelector('.chat-answer-body a'), 'model-provided URL became actionable');
  check(document.querySelector('.answer-evidence')?.textContent?.includes('有引用未匹配'), 'invalid citation not distinguished');
  await click('.answer-evidence .source-link');
  await click('.answer-evidence .source-original');
  await click('button[aria-label="回答选项"]');
  await click('[role="menu"][aria-label="回答选项"] button');
  check(saved.length === 1 && saved[0].evidence?.sources.length === 1, 'save lost sources');
  const notes = (blocks: Block[]) => flushSync(() => root.render(<NotesPanel notes={saved} paper={paper} blocks={blocks}
    onSource={onSource} onJump={noop} onUpdate={noop} onRemove={noop} tab="notes" onTabChange={noop} chat={null} />));
  notes([block]);
  await click('.note-item .source-link');
  notes([block, { ...block, id: 'duplicate' }]);
  check(document.querySelector('.note-item .source-link')?.textContent?.includes('位置待核对'), 'ambiguous note claimed an exact match');
  await click('.note-item .source-link');
  check(jumps.join() === '2:new-id,2:original,2:new-id,2:original', 'source or original-page navigation used a stale target');
  root.unmount();
}
