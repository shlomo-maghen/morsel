import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ArticleAlternative,
  ArticleInfo,
  LessonDepth,
  MorselItem,
  StreamPhase,
  TreeChatTurn,
  TreeQuestionBranch,
} from '../types';
import type { AskOnSentenceParams, UseQuestionTreeResult } from '../hooks/useQuestionTree';
import { splitIntoSentences } from '../utils/sentences';
import { DEPTH_OPTIONS } from './DepthPicker';

const QUICK_STARTERS = ['Explain simpler', 'Give an example', 'Why does this happen?'];

interface MorselTreeProps {
  topic: string;
  phase: StreamPhase;
  article: ArticleInfo | null;
  safeArticleUrl: string | null;
  relatedArticles: ArticleAlternative[];
  morsels: MorselItem[];
  depth: LessonDepth;
  tree: UseQuestionTreeResult;
  onSelectRelated: (title: string, pageId: number) => void;
  onNewTopic: (nextTopic: string) => void;
  onScrollProgress: (percent: number) => void;
}

function countDescendantBranches(
  branchId: string,
  childBranchIdsBySentence: Record<string, string[]>,
): number {
  let count = 0;
  const prefix = `${branchId}:`;
  for (const [sentenceKey, childIds] of Object.entries(childBranchIdsBySentence)) {
    if (sentenceKey.startsWith(prefix)) {
      for (const cid of childIds) {
        count += 1 + countDescendantBranches(cid, childBranchIdsBySentence);
      }
    }
  }
  return count;
}

interface InlineQuestionComposerProps {
  onSubmit: (question: string) => void;
  onCancel: () => void;
}

function InlineQuestionComposer({ onSubmit, onCancel }: InlineQuestionComposerProps) {
  const [question, setQuestion] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = question.trim();
    if (!trimmed) return;
    onSubmit(trimmed);
  };

  return (
    <div className="tree-composer">
      <form className="tree-composer__form" onSubmit={handleSubmit}>
        <input
          ref={inputRef}
          type="text"
          className="tree-composer__input"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              onCancel();
            }
          }}
          placeholder="Ask a question about this sentence…"
          aria-label="Ask a question about this sentence"
        />
        <button
          type="submit"
          className="tree-composer__submit"
          disabled={!question.trim()}
          aria-label="Send question"
        >
          Ask →
        </button>
        <button
          type="button"
          className="tree-composer__cancel"
          onClick={onCancel}
          aria-label="Cancel question"
          title="Cancel (Esc)"
        >
          ✕
        </button>
      </form>
      <div className="tree-composer__starters">
        {QUICK_STARTERS.map((starter) => (
          <button
            key={starter}
            type="button"
            className="tree-starter-chip"
            onClick={() => onSubmit(starter)}
          >
            {starter}
          </button>
        ))}
      </div>
    </div>
  );
}

interface TreeSentenceBlockProps {
  sentenceId: string;
  text: string;
  parentBranchId: string | null;
  parentTurnId: string | null;
  rootMorselIndex?: number;
  depth: number;
  canAsk: boolean;
  isStreamingSentence?: boolean;
  activeComposerId: string | null;
  autoFocusBranchId: string | null;
  onOpenComposer: (sentenceId: string) => void;
  onCloseComposer: () => void;
  onFocusBranch: (branchId: string) => void;
  onAsk: (params: AskOnSentenceParams) => string | null;
  onContinueBranch: (branchId: string, question: string) => void;
  branchesById: Record<string, TreeQuestionBranch>;
  childBranchIdsBySentence: Record<string, string[]>;
  onToggleCollapse: (branchId: string) => void;
  onRetryTurn: (branchId: string, turnId: string) => void;
  onRemoveBranch: (branchId: string) => void;
}

function TreeSentenceBlock({
  sentenceId,
  text,
  parentBranchId,
  parentTurnId,
  rootMorselIndex,
  depth,
  canAsk,
  isStreamingSentence = false,
  activeComposerId,
  autoFocusBranchId,
  onOpenComposer,
  onCloseComposer,
  onFocusBranch,
  onAsk,
  onContinueBranch,
  branchesById,
  childBranchIdsBySentence,
  onToggleCollapse,
  onRetryTurn,
  onRemoveBranch,
}: TreeSentenceBlockProps) {
  const childIds = childBranchIdsBySentence[sentenceId] ?? [];
  const isComposing = activeComposerId === sentenceId;

  const handleSubmitQuestion = (question: string) => {
    onCloseComposer();
    const createdBranchId = onAsk({
      parentSentenceId: sentenceId,
      parentBranchId,
      parentTurnId,
      parentSentenceText: text,
      rootMorselIndex,
      question,
    });
    if (createdBranchId) {
      onFocusBranch(createdBranchId);
    }
  };

  return (
    <div
      className={`tree-sentence-block ${
        depth === 0 ? 'tree-sentence-block--root' : 'tree-sentence-block--reply'
      }`}
    >
      {/* Unit isolates hover so hovering a nested child branch won't reveal ancestor ? triggers */}
      <div className={`tree-sentence-unit ${isComposing ? 'tree-sentence-unit--composing' : ''}`}>
        <div className="tree-sentence-row">
          {depth === 0 && rootMorselIndex !== undefined && (
            <span className="tree-sentence-index">
              {String(rootMorselIndex + 1).padStart(2, '0')}
            </span>
          )}
          <p
            className={
              depth === 0
                ? 'tree-sentence-text tree-sentence-text--root'
                : 'tree-sentence-text tree-sentence-text--reply'
            }
          >
            {text}
            {isStreamingSentence && <span className="tree-streaming-cursor" aria-hidden="true" />}
          </p>
        </div>

        {/* Space between sentences: shows hover '?' trigger or the open ask-question box */}
        <div className="tree-slot">
          {isComposing ? (
            <InlineQuestionComposer onSubmit={handleSubmitQuestion} onCancel={onCloseComposer} />
          ) : (
            canAsk && (
              <button
                type="button"
                className="tree-ask-trigger"
                onClick={() => onOpenComposer(sentenceId)}
                aria-label="Ask a question about this sentence"
                title="Ask a question"
              >
                ?
              </button>
            )
          )}
        </div>
      </div>

      {/* Child question branches attached to this sentence */}
      {childIds.length > 0 && (
        <div
          className="tree-children"
          role="group"
          aria-label="Follow-up conversations"
        >
          {childIds.map((branchId) => {
            const branch = branchesById[branchId];
            if (!branch) return null;
            return (
              <TreeBranchNode
                key={branch.id}
                branch={branch}
                depth={depth + 1}
                activeComposerId={activeComposerId}
                autoFocusBranchId={autoFocusBranchId}
                onOpenComposer={onOpenComposer}
                onCloseComposer={onCloseComposer}
                onFocusBranch={onFocusBranch}
                onAsk={onAsk}
                onContinueBranch={onContinueBranch}
                branchesById={branchesById}
                childBranchIdsBySentence={childBranchIdsBySentence}
                onToggleCollapse={onToggleCollapse}
                onRetryTurn={onRetryTurn}
                onRemoveBranch={onRemoveBranch}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

interface TreeTurnBodyProps {
  branchId: string;
  turn: TreeChatTurn;
  turnIndex: number;
  depth: number;
  activeComposerId: string | null;
  autoFocusBranchId: string | null;
  onOpenComposer: (sentenceId: string) => void;
  onCloseComposer: () => void;
  onFocusBranch: (branchId: string) => void;
  onAsk: (params: AskOnSentenceParams) => string | null;
  onContinueBranch: (branchId: string, question: string) => void;
  branchesById: Record<string, TreeQuestionBranch>;
  childBranchIdsBySentence: Record<string, string[]>;
  onToggleCollapse: (branchId: string) => void;
  onRetryTurn: (branchId: string, turnId: string) => void;
  onRemoveBranch: (branchId: string) => void;
}

function TreeTurnBody({
  branchId,
  turn,
  turnIndex,
  depth,
  activeComposerId,
  autoFocusBranchId,
  onOpenComposer,
  onCloseComposer,
  onFocusBranch,
  onAsk,
  onContinueBranch,
  branchesById,
  childBranchIdsBySentence,
  onToggleCollapse,
  onRetryTurn,
  onRemoveBranch,
}: TreeTurnBodyProps) {
  const sentences = useMemo(() => splitIntoSentences(turn.rawAnswer), [turn.rawAnswer]);

  return (
    <div className={`tree-turn ${turnIndex > 0 ? 'tree-turn--followup' : ''}`}>
      {turnIndex > 0 && (
        <div className="tree-turn__question">
          <span className="tree-branch__q-badge" aria-hidden="true">
            Q
          </span>
          <span className="tree-turn__question-text">{turn.question}</span>
        </div>
      )}

      {turn.isStreaming && sentences.length === 0 && (
        <p className="tree-branch__thinking">Thinking…</p>
      )}

      {sentences.map((sentenceText, sIdx) => {
        const sentenceId = `${branchId}:t:${turn.id}:s:${sIdx}`;
        const isLast = sIdx === sentences.length - 1;
        return (
          <TreeSentenceBlock
            key={sentenceId}
            sentenceId={sentenceId}
            text={sentenceText}
            parentBranchId={branchId}
            parentTurnId={turn.id}
            depth={depth}
            canAsk={!turn.isStreaming}
            isStreamingSentence={turn.isStreaming && isLast}
            activeComposerId={activeComposerId}
            autoFocusBranchId={autoFocusBranchId}
            onOpenComposer={onOpenComposer}
            onCloseComposer={onCloseComposer}
            onFocusBranch={onFocusBranch}
            onAsk={onAsk}
            onContinueBranch={onContinueBranch}
            branchesById={branchesById}
            childBranchIdsBySentence={childBranchIdsBySentence}
            onToggleCollapse={onToggleCollapse}
            onRetryTurn={onRetryTurn}
            onRemoveBranch={onRemoveBranch}
          />
        );
      })}

      {turn.error && (
        <div className="tree-branch__error" role="alert">
          <span>{turn.error}</span>
          <button
            type="button"
            className="ghost-btn"
            onClick={() => onRetryTurn(branchId, turn.id)}
          >
            Retry
          </button>
        </div>
      )}
    </div>
  );
}

interface TreeBranchNodeProps {
  branch: TreeQuestionBranch;
  depth: number;
  activeComposerId: string | null;
  autoFocusBranchId: string | null;
  onOpenComposer: (sentenceId: string) => void;
  onCloseComposer: () => void;
  onFocusBranch: (branchId: string) => void;
  onAsk: (params: AskOnSentenceParams) => string | null;
  onContinueBranch: (branchId: string, question: string) => void;
  branchesById: Record<string, TreeQuestionBranch>;
  childBranchIdsBySentence: Record<string, string[]>;
  onToggleCollapse: (branchId: string) => void;
  onRetryTurn: (branchId: string, turnId: string) => void;
  onRemoveBranch: (branchId: string) => void;
}

function TreeBranchNode({
  branch,
  depth,
  activeComposerId,
  autoFocusBranchId,
  onOpenComposer,
  onCloseComposer,
  onFocusBranch,
  onAsk,
  onContinueBranch,
  branchesById,
  childBranchIdsBySentence,
  onToggleCollapse,
  onRetryTurn,
  onRemoveBranch,
}: TreeBranchNodeProps) {
  const [followUpInput, setFollowUpInput] = useState('');
  const chatInputRef = useRef<HTMLInputElement>(null);

  const firstTurn = branch.turns[0];
  const isBranchStreaming = branch.turns.some((t) => t.isStreaming);
  const hasError = branch.turns.some((t) => Boolean(t.error));

  const firstTurnSentenceCount = useMemo(
    () => (firstTurn ? splitIntoSentences(firstTurn.rawAnswer).length : 0),
    [firstTurn],
  );

  const nestedCount = useMemo(
    () => (branch.collapsed ? countDescendantBranches(branch.id, childBranchIdsBySentence) : 0),
    [branch.collapsed, branch.id, childBranchIdsBySentence],
  );

  // Move cursor into this branch's chat input immediately after creating it
  useEffect(() => {
    if (autoFocusBranchId === branch.id && !branch.collapsed) {
      chatInputRef.current?.focus();
    }
  }, [autoFocusBranchId, branch.id, branch.collapsed]);

  const handleFollowUpSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = followUpInput.trim();
    if (!trimmed || isBranchStreaming) return;
    setFollowUpInput('');
    onContinueBranch(branch.id, trimmed);
    chatInputRef.current?.focus();
  };

  let summaryLabel = '';
  if (isBranchStreaming) {
    summaryLabel = 'Answering…';
  } else if (hasError) {
    summaryLabel = 'Error';
  } else if (branch.turns.length > 1) {
    summaryLabel = `${branch.turns.length} turns${nestedCount > 0 ? ` · ${nestedCount} nested` : ''}`;
  } else if (firstTurnSentenceCount > 0) {
    summaryLabel = `${firstTurnSentenceCount} ${
      firstTurnSentenceCount === 1 ? 'sentence' : 'sentences'
    }${nestedCount > 0 ? ` · ${nestedCount} nested` : ''}`;
  }

  return (
    <div className={`tree-branch ${branch.collapsed ? 'tree-branch--collapsed' : ''}`}>
      <div className="tree-branch__header">
        <button
          type="button"
          className="tree-branch__toggle"
          onClick={() => onToggleCollapse(branch.id)}
          aria-expanded={!branch.collapsed}
          title={branch.collapsed ? 'Expand conversation' : 'Collapse conversation'}
        >
          <span className="tree-branch__chevron" aria-hidden="true">
            {branch.collapsed ? '▸' : '▾'}
          </span>
          <span className="tree-branch__q-badge" aria-hidden="true">
            Q
          </span>
          <span className="tree-branch__question">{firstTurn?.question ?? ''}</span>
          {(branch.collapsed || isBranchStreaming || hasError) && summaryLabel && (
            <span
              className={`tree-branch__meta ${
                isBranchStreaming ? 'tree-branch__meta--streaming' : ''
              } ${hasError ? 'tree-branch__meta--error' : ''}`}
            >
              {summaryLabel}
            </span>
          )}
        </button>

        <div className="tree-branch__actions">
          <button
            type="button"
            className="tree-branch__action-btn tree-branch__action-btn--icon"
            onClick={() => onRemoveBranch(branch.id)}
            aria-label={isBranchStreaming ? 'Cancel conversation' : 'Remove conversation'}
            title={isBranchStreaming ? 'Cancel' : 'Remove'}
          >
            ✕
          </button>
        </div>
      </div>

      {!branch.collapsed && (
        <div className="tree-branch__body">
          {branch.turns.map((turn, tIdx) => (
            <TreeTurnBody
              key={turn.id}
              branchId={branch.id}
              turn={turn}
              turnIndex={tIdx}
              depth={depth}
              activeComposerId={activeComposerId}
              autoFocusBranchId={autoFocusBranchId}
              onOpenComposer={onOpenComposer}
              onCloseComposer={onCloseComposer}
              onFocusBranch={onFocusBranch}
              onAsk={onAsk}
              onContinueBranch={onContinueBranch}
              branchesById={branchesById}
              childBranchIdsBySentence={childBranchIdsBySentence}
              onToggleCollapse={onToggleCollapse}
              onRetryTurn={onRetryTurn}
              onRemoveBranch={onRemoveBranch}
            />
          ))}

          {/* Persistent chat input at the bottom of the conversation; kept enabled so cursor never drops */}
          <form className="tree-chat-form" onSubmit={handleFollowUpSubmit}>
            <input
              ref={chatInputRef}
              type="text"
              className="tree-chat-form__input"
              value={followUpInput}
              onChange={(e) => setFollowUpInput(e.target.value)}
              placeholder={
                isBranchStreaming ? 'Answering… (type a follow-up)' : 'Ask a follow-up…'
              }
              aria-label="Ask a follow-up question"
            />
            <button
              type="submit"
              className="tree-chat-form__submit"
              disabled={isBranchStreaming || !followUpInput.trim()}
              aria-label="Send follow-up"
            >
              →
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

export function MorselTree({
  topic,
  phase,
  article,
  safeArticleUrl,
  relatedArticles,
  morsels,
  depth,
  tree,
  onSelectRelated,
  onNewTopic,
  onScrollProgress,
}: MorselTreeProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [activeComposerId, setActiveComposerId] = useState<string | null>(null);
  const [autoFocusBranchId, setAutoFocusBranchId] = useState<string | null>(null);
  const [nextQuery, setNextQuery] = useState('');

  const isStreaming = phase === 'searching' || phase === 'generating';
  const allBranches = Object.values(tree.branchesById);
  const hasAnyExpanded = allBranches.some((b) => !b.collapsed);

  // Reset open composer & focus target when switching articles
  useEffect(() => {
    setActiveComposerId(null);
    setAutoFocusBranchId(null);
  }, [article?.pageid, topic]);

  const handleOpenComposer = (sentenceId: string) => {
    setAutoFocusBranchId(null);
    setActiveComposerId(sentenceId);
  };

  // Track scroll progress for the top progress bar
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const updateProgress = () => {
      const maxScroll = el.scrollHeight - el.clientHeight;
      if (maxScroll <= 0) {
        onScrollProgress(morsels.length > 0 ? 100 : 0);
        return;
      }
      const pct = Math.min(100, Math.max(0, (el.scrollTop / maxScroll) * 100));
      onScrollProgress(pct);
    };

    updateProgress();
    el.addEventListener('scroll', updateProgress, { passive: true });
    window.addEventListener('resize', updateProgress);
    return () => {
      el.removeEventListener('scroll', updateProgress);
      window.removeEventListener('resize', updateProgress);
    };
  }, [morsels.length, tree.totalBranches, onScrollProgress]);

  const handleNextTopicSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = nextQuery.trim();
    if (!trimmed) return;
    setNextQuery('');
    onNewTopic(trimmed);
  };

  const exploreList =
    relatedArticles.length > 0 ? relatedArticles : (article?.alternatives ?? []);

  return (
    <main
      ref={scrollRef}
      className="morsel-tree-scroll"
      aria-label={`Tree view of ${article?.title ?? topic}`}
    >
      <div className="morsel-tree">
        <header className="tree-doc-header">
          <div className="tree-doc-header__meta">
            <span>
              {morsels.length} {morsels.length === 1 ? 'sentence' : 'sentences'}
              {isStreaming ? '+' : ''}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {DEPTH_OPTIONS.find((d) => d.value === (article?.depth ?? depth))?.label ?? 'Medium'}
            </span>
            {tree.totalBranches > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  {tree.totalBranches}{' '}
                  {tree.totalBranches === 1 ? 'conversation' : 'conversations'}
                </span>
              </>
            )}
          </div>
          <h1 className="tree-doc-header__title">{article?.title ?? topic}</h1>
          {article?.description && (
            <p className="tree-doc-header__desc">{article.description}</p>
          )}
          {tree.totalBranches > 0 && (
            <div className="tree-doc-header__controls">
              <button
                type="button"
                className="ghost-btn tree-collapse-all-btn"
                onClick={() => tree.setAllCollapsed(hasAnyExpanded)}
              >
                {hasAnyExpanded ? 'Collapse all conversations' : 'Expand all conversations'}
              </button>
            </div>
          )}
        </header>

        <section className="tree-root-list" aria-label="Lesson sentences">
          {morsels.map((morsel, idx) => (
            <TreeSentenceBlock
              key={morsel.index}
              sentenceId={`root:${morsel.index}`}
              text={morsel.text}
              parentBranchId={null}
              parentTurnId={null}
              rootMorselIndex={idx}
              depth={0}
              canAsk={Boolean(article)}
              activeComposerId={activeComposerId}
              autoFocusBranchId={autoFocusBranchId}
              onOpenComposer={handleOpenComposer}
              onCloseComposer={() => setActiveComposerId(null)}
              onFocusBranch={setAutoFocusBranchId}
              onAsk={tree.askOnSentence}
              onContinueBranch={tree.continueBranch}
              branchesById={tree.branchesById}
              childBranchIdsBySentence={tree.childBranchIdsBySentence}
              onToggleCollapse={tree.toggleCollapse}
              onRetryTurn={tree.retryTurn}
              onRemoveBranch={tree.removeBranch}
            />
          ))}
        </section>

        {isStreaming && morsels.length > 0 && (
          <div className="tree-pending">
            <div className="breathing-dot" aria-hidden="true" />
            <span>Preparing next sentence…</span>
          </div>
        )}

        {phase === 'done' && morsels.length > 0 && (
          <section className="tree-end-section">
            <div className="end-card end-card--visible">
              <span className="morsel-index">
                Finished · {morsels.length} {morsels.length === 1 ? 'morsel' : 'morsels'} ·{' '}
                {DEPTH_OPTIONS.find((d) => d.value === (article?.depth ?? depth))?.label ??
                  'Medium'}
              </span>
              <h2 className="end-title">{article?.title ?? topic}</h2>
              {article?.description && <p className="end-desc">{article.description}</p>}

              {article && safeArticleUrl && (
                <a
                  href={safeArticleUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="wiki-cta"
                >
                  Read the full article on Wikipedia ↗
                </a>
              )}

              {exploreList.length > 0 && (
                <div className="related-section">
                  <div className="related-label">Related articles</div>
                  <div className="related-grid">
                    {exploreList.map((rel) => (
                      <button
                        key={rel.pageid}
                        type="button"
                        className="related-card"
                        onClick={() => onSelectRelated(rel.title, rel.pageid)}
                      >
                        <div className="related-card__top">
                          <span className="related-card__title">{rel.title}</span>
                          <span className="related-card__arrow" aria-hidden="true">
                            →
                          </span>
                        </div>
                        {rel.description && (
                          <span className="related-card__desc">{rel.description}</span>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <form className="next-topic-form" onSubmit={handleNextTopicSubmit}>
                <input
                  type="text"
                  className="topic-input topic-input--compact"
                  value={nextQuery}
                  onChange={(e) => setNextQuery(e.target.value)}
                  placeholder="What do you want to learn next?"
                  aria-label="What do you want to learn next?"
                />
                <button
                  type="submit"
                  className="topic-submit topic-submit--compact"
                  disabled={!nextQuery.trim()}
                >
                  →
                </button>
              </form>
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
