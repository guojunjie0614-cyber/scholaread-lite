import { useMemo } from 'react';
import { resolveAnswerSource, type AnswerEvidence } from '@shared/answer-evidence';
import { isReadingContent } from '@shared/reading-content';
import type { Block, Paper } from '@shared/types';
import './answer-sources.css';

export interface SourceNavigation {
  paper: Pick<Paper, 'id' | 'pageCount'>;
  blocks: Block[];
  onSource(page: number, blockId?: string): void;
}

/** Both views navigate only through trusted local coordinates, never a model-supplied URL. */
export function AnswerSources({ evidence, paper, blocks, onSource }: SourceNavigation & { evidence: AnswerEvidence }) {
  const links = useMemo(() => evidence.sources.map(source => {
    const available = source.paperId === paper.id && source.page >= 1 && source.page <= (paper.pageCount ?? Infinity);
    const target = available ? resolveAnswerSource(source, blocks) : undefined;
    return { source, available, target: target && isReadingContent(target) ? target : undefined };
  }), [evidence, paper.id, paper.pageCount, blocks]);
  return <div className="answer-evidence">
    <small>{links.length ? '原文摘录 · 结论需自行核对' : '未提供可核对的出处'}
      {evidence.rejected > 0 && ' · 有引用未匹配'}</small>
    {links.map(({ source, available, target }, index) =>
      <div key={index} className="source-row">
        <button type="button" className="source-link" disabled={!available}
          title={source.quote} onClick={() => onSource(source.page, target?.id)}>
          <span>第 {source.page} 页 · {target ? '定位原段' : available ? '位置待核对，仅打开原页' : '原页不可用'}</span>
          <span>{source.quote}</span>
        </button>
        {target && <button className="source-original" type="button" aria-label={`查看第 ${source.page} 页原页`}
          onClick={() => onSource(source.page)}>原页</button>}
      </div>)}
  </div>;
}
