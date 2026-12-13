import { notes } from '../db.js';
import type { ChatState } from '../../shared/chat-types.js';
import type { Note } from '../../shared/types.js';

/** The IPC caller supplies only a message ID. Never promote renderer-provided quotes or pages. */
export function saveAnswerNote(state: ChatState, messageId: string, displayText?: string): Note {
  const message = state.messages.find(item => item.id === messageId);
  if (message?.role !== 'assistant' || message.status !== 'complete' || message.conversationId !== state.conversation.id)
    throw new Error('只能保存当前对话中完整的回答。');
  // OpenUI panels have a readable copy projection. The citation snapshots always
  // come from the persisted answer, never the projection or the question.
  const body = typeof displayText === 'string' && displayText.trim() && /(?:```|~~~)openui\b/i.test(message.text)
    ? displayText : message.text;
  if (!body.trim() || body.length > 1000000) throw new Error('回答为空或过长，无法保存。');
  return notes.create({ paperId: state.conversation.paperId, body, kind: 'note', color: 'blue' }, message.evidence ?? { sources: [], rejected: 0 });
}
