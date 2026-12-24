import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import type {
  ArticleAlternative,
  ArticleInfo,
  LessonDepth,
  MorselItem,
  OllamaHealth,
  StreamError,
  StreamPhase,
  ViewMode,
} from '../types';
import { useQuestionTree } from '../hooks/useQuestionTree';
import { DEPTH_OPTIONS, DepthPicker } from './DepthPicker';
import { FollowUpDrawer } from './FollowUpDrawer';
import { ModelPicker } from './ModelPicker';
import { MorselTree } from './MorselTree';
import { ViewModePicker } from './ViewModePicker';

interface MorselFeedProps {
  topic: string;
  phase: StreamPhase;
  statusMessage: string;
  article: ArticleInfo | null;
  relatedArticles: ArticleAlternative[];
  morsels: MorselItem[];
  error: StreamError | null;
  health: OllamaHealth | null;
  selectedModel: string;
  onSelectModel: (model: string) => void;
  depth: LessonDepth;
  onSelectDepth: (depth: LessonDepth) => void;
  viewMode: ViewMode;
  onSelectViewMode: (mode: ViewMode) => void;
  onRefreshHealth: () => void;
  onBackHome: () => void;
  onSwitchArticle: (pageId: number) => void;
  onSelectRelated: (title: string, pageId: number) => void;
  onNewTopic: (nextTopic: string) => void;
  onRetry: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
}

function getSafeHttpsUrl(raw?: string): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function MorselFeed({
  topic,
  phase,
  statusMessage,
  article,
  relatedArticles,
  morsels,
  error,
  health,
  selectedModel,
  onSelectModel,
  depth,
  onSelectDepth,
  viewMode,
  onSelectViewMode,
  onRefreshHealth,
  onBackHome,
  onSwitchArticle,
  onSelectRelated,
  onNewTopic,
  onRetry,
  theme,
  onToggleTheme,
}: MorselFeedProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const slideRefs = useRef<Array<HTMLElement | null>>([]);
  const [activeSlide, setActiveSlide] = useState(0);
  const [hasScrolled, setHasScrolled] = useState(false);
  const [altMenuOpen, setAltMenuOpen] = useState(false);
  const [followUpOpen, setFollowUpOpen] = useState(false);
  const [nextQuery, setNextQuery] = useState('');
  const [treeScrollProgress, setTreeScrollProgress] = useState(0);

  const tree = useQuestionTree(article, selectedModel);

  const isStreaming = phase === 'searching' || phase === 'generating';
  const showPendingTail = isStreaming && morsels.length > 0;
  const showEndSlide = phase === 'done' && morsels.length > 0;
  const totalSlides = morsels.length + (showPendingTail || showEndSlide ? 1 : 0);
  const activeMorsel = activeSlide < morsels.length ? morsels[activeSlide] : null;

  const safeArticleUrl = getSafeHttpsUrl(article?.url);

  // Close follow-up drawer when switching to tree mode
  useEffect(() => {
    if (viewMode === 'tree') {
      setFollowUpOpen(false);
    }
  }, [viewMode]);

  // Reset scroll position when a brand-new article/topic starts
  useEffect(() => {
    if (morsels.length === 0) {
      setActiveSlide(0);
      setHasScrolled(false);
      setAltMenuOpen(false);
      setFollowUpOpen(false);
      setTreeScrollProgress(0);
      if (containerRef.current) {
        containerRef.current.scrollTop = 0;
      }
    }
  }, [topic, article?.pageid, morsels.length]);

  // Track which slide is currently centered in the snap container
  useEffect(() => {
    if (viewMode !== 'feed') return;
    const root = containerRef.current;
    if (!root || totalSlides === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.55) {
            const idx = Number((entry.target as HTMLElement).dataset.slideIndex);
            if (!Number.isNaN(idx)) {
              setActiveSlide(idx);
              if (idx > 0) setHasScrolled(true);
            }
          }
        }
      },
      { root, threshold: [0.55, 0.75] },
    );

    const nodes = slideRefs.current.slice(0, totalSlides);
    for (const node of nodes) {
      if (node) observer.observe(node);
    }

    return () => observer.disconnect();
  }, [totalSlides, viewMode]);

  const scrollToSlide = useCallback(
    (index: number) => {
      const clamped = Math.max(0, Math.min(index, totalSlides - 1));
      const target = slideRefs.current[clamped];
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    },
    [totalSlides],
  );

  // Keyboard navigation: arrows, j/k, Space, ?, Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        if (e.key === 'Escape') {
          if (followUpOpen) {
            setFollowUpOpen(false);
          } else {
            (e.target as HTMLElement).blur();
          }
        }
        return;
      }

      if (e.key === 'Escape') {
        if (followUpOpen) {
          setFollowUpOpen(false);
        } else if (altMenuOpen) {
          setAltMenuOpen(false);
        } else {
          onBackHome();
        }
        return;
      }

      if (followUpOpen || viewMode === 'tree') return;

      if (e.key === '?' && article) {
        e.preventDefault();
        setFollowUpOpen(true);
        return;
      }

      if (totalSlides <= 1) return;

      if (e.key === 'ArrowDown' || e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === 'j' || e.key === ' ') {
        e.preventDefault();
        scrollToSlide(activeSlide + 1);
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft' || e.key === 'PageUp' || e.key === 'k') {
        e.preventDefault();
        scrollToSlide(activeSlide - 1);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeSlide, altMenuOpen, article, followUpOpen, onBackHome, scrollToSlide, totalSlides, viewMode]);

  const handleNextTopicSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = nextQuery.trim();
    if (!trimmed) return;
    setNextQuery('');
    onNewTopic(trimmed);
  };

  // Progress bar percentage
  const progressPercent =
    morsels.length === 0
      ? 0
      : viewMode === 'tree'
        ? treeScrollProgress
        : Math.min(100, ((Math.min(activeSlide + 1, morsels.length)) / morsels.length) * 100);

  const counterText =
    morsels.length === 0
      ? ''
      : viewMode === 'tree'
        ? `${morsels.length}${isStreaming ? '+' : ''}`
        : activeSlide >= morsels.length
          ? `${morsels.length} / ${morsels.length}`
          : `${String(activeSlide + 1).padStart(2, '0')} / ${isStreaming ? `${morsels.length}+` : String(morsels.length).padStart(2, '0')}`;

  return (
    <div className="reader-shell">
      <div className="progress-track" aria-hidden="true">
        <div className="progress-fill" style={{ width: `${progressPercent}%` }} />
      </div>

      <header className="top-bar top-bar--floating">
        <div className="top-bar__left">
          <button type="button" className="ghost-btn" onClick={onBackHome}>
            ← New topic
          </button>
        </div>

        <div className="top-bar__center">
          {article && (
            <div className="wiki-source-group">
              {safeArticleUrl ? (
                <a
                  href={safeArticleUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="wiki-link"
                  title={`Open "${article.title}" on Wikipedia`}
                >
                  <span className="wiki-link__label">Wikipedia</span>
                  <span className="wiki-link__title">{article.title}</span>
                  <span className="wiki-link__arrow" aria-hidden="true">
                    ↗
                  </span>
                </a>
              ) : (
                <span className="wiki-link">
                  <span className="wiki-link__label">Wikipedia</span>
                  <span className="wiki-link__title">{article.title}</span>
                </span>
              )}

              {article.alternatives.length > 0 && (
                <div className="alt-dropdown">
                  <button
                    type="button"
                    className="alt-trigger"
                    onClick={() => setAltMenuOpen((open) => !open)}
                    aria-expanded={altMenuOpen}
                    title="Switch Wikipedia article"
                  >
                    ▾
                  </button>
                  {altMenuOpen && (
                    <div className="alt-menu" role="menu">
                      <div className="alt-menu__header">Related articles</div>
                      {article.alternatives.map((alt) => (
                        <button
                          key={alt.pageid}
                          type="button"
                          className="alt-menu__item"
                          role="menuitem"
                          onClick={() => {
                            setAltMenuOpen(false);
                            onSwitchArticle(alt.pageid);
                          }}
                        >
                          <span className="alt-menu__title">{alt.title}</span>
                          {alt.description && (
                            <span className="alt-menu__desc">{alt.description}</span>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="top-bar__depth">
          <DepthPicker value={depth} onChange={onSelectDepth} compact />
          <ViewModePicker value={viewMode} onChange={onSelectViewMode} compact />
        </div>

        <div className="top-bar__right">
          {counterText && (
            <span className="counter-pill" aria-live="polite">
              {counterText}
            </span>
          )}
          <ModelPicker
            health={health}
            selectedModel={selectedModel}
            onSelectModel={onSelectModel}
            onRefresh={onRefreshHealth}
            compact
          />
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleTheme}
            aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
            title={theme === 'light' ? 'Dark mode' : 'Light mode'}
          >
            {theme === 'light' ? '☾' : '☀'}
          </button>
        </div>
      </header>

      {/* Initial loading screen before the first morsel arrives */}
      {morsels.length === 0 && phase !== 'error' && (
        <main className="state-screen" aria-live="polite">
          <div className="breathing-dot" aria-hidden="true" />
          <h2 className="state-title">{article ? article.title : topic}</h2>
          <p className="state-subtitle">
            {statusMessage || 'Preparing your first morsel…'}
          </p>
        </main>
      )}

      {/* Error screen when no morsels were generated */}
      {phase === 'error' && morsels.length === 0 && error && (
        <main className="state-screen" role="alert">
          <h2 className="state-title">Couldn&apos;t start this lesson</h2>
          <p className="state-subtitle">{error.message}</p>
          <div className="state-actions">
            <button type="button" className="primary-btn" onClick={onRetry}>
              Try again
            </button>
            <button type="button" className="ghost-btn" onClick={onBackHome}>
              Pick another topic
            </button>
          </div>
        </main>
      )}

      {/* Full-screen vertical snap-scroll feed (Feed mode) */}
      {morsels.length > 0 && viewMode === 'feed' && (
        <main
          ref={containerRef}
          className="morsel-feed"
          aria-label={`Morsels about ${article?.title ?? topic}`}
        >
          {morsels.map((morsel, idx) => {
            const isActive = activeSlide === idx;
            return (
              <section
                key={morsel.index}
                ref={(el) => {
                  slideRefs.current[idx] = el;
                }}
                data-slide-index={idx}
                className={`morsel-slide ${isActive ? 'morsel-slide--active' : ''}`}
              >
                <article className="morsel-content">
                  <span className="morsel-index">
                    {String(idx + 1).padStart(2, '0')}
                  </span>
                  <p className="morsel-sentence">{morsel.text}</p>
                </article>

                {idx === 0 && !hasScrolled && (totalSlides > 1 || isStreaming) && (
                  <button
                    type="button"
                    className="scroll-hint"
                    onClick={() => scrollToSlide(1)}
                  >
                    <span>Scroll or press ↓</span>
                  </button>
                )}
              </section>
            );
          })}

          {showPendingTail && (
            <section
              ref={(el) => {
                slideRefs.current[morsels.length] = el;
              }}
              data-slide-index={morsels.length}
              className={`morsel-slide ${activeSlide === morsels.length ? 'morsel-slide--active' : ''}`}
            >
              <div className="pending-morsel">
                <div className="breathing-dot" aria-hidden="true" />
                <p className="state-subtitle">Preparing next morsel…</p>
              </div>
            </section>
          )}

          {showEndSlide && (
            <section
              ref={(el) => {
                slideRefs.current[morsels.length] = el;
              }}
              data-slide-index={morsels.length}
              className={`morsel-slide morsel-slide--end ${activeSlide === morsels.length ? 'morsel-slide--active' : ''}`}
            >
              <div className="end-card">
                <span className="morsel-index">
                  Finished · {morsels.length} {morsels.length === 1 ? 'morsel' : 'morsels'} ·{' '}
                  {DEPTH_OPTIONS.find((d) => d.value === (article?.depth ?? depth))?.label ?? 'Medium'}
                </span>
                <h2 className="end-title">{article?.title ?? topic}</h2>
                {article?.description && (
                  <p className="end-desc">{article.description}</p>
                )}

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

                {(() => {
                  const exploreList =
                    relatedArticles.length > 0
                      ? relatedArticles
                      : (article?.alternatives ?? []);
                  if (exploreList.length === 0) return null;
                  return (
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
                  );
                })()}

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
        </main>
      )}

      {/* All-sentences branching tree view (Tree mode) */}
      {morsels.length > 0 && viewMode === 'tree' && (
        <MorselTree
          topic={topic}
          phase={phase}
          article={article}
          safeArticleUrl={safeArticleUrl}
          relatedArticles={relatedArticles}
          morsels={morsels}
          depth={depth}
          tree={tree}
          onSelectRelated={onSelectRelated}
          onNewTopic={onNewTopic}
          onScrollProgress={setTreeScrollProgress}
        />
      )}

      {/* Subtle mid-stream error toast if stream failed after emitting some morsels */}
      {phase === 'error' && morsels.length > 0 && error && (
        <div className="stream-error-toast" role="alert">
          <span>{error.message}</span>
          <button type="button" className="ghost-btn" onClick={onRetry}>
            Retry
          </button>
        </div>
      )}

      {/* Floating follow-up question trigger (Feed mode only) */}
      {viewMode === 'feed' && article && morsels.length > 0 && (
        <button
          type="button"
          className="ask-fab"
          onClick={() => setFollowUpOpen(true)}
          title="Ask a follow-up question (?)"
        >
          <span className="ask-fab__icon" aria-hidden="true">
            ?
          </span>
          <span>Ask a question</span>
        </button>
      )}

      {/* Subtle floating prev/next controls on desktop (Feed mode only) */}
      {viewMode === 'feed' && totalSlides > 1 && (
        <div className="nav-controls" aria-label="Slide navigation">
          <button
            type="button"
            className="nav-btn"
            onClick={() => scrollToSlide(activeSlide - 1)}
            disabled={activeSlide <= 0}
            aria-label="Previous morsel"
            title="Previous (↑)"
          >
            ↑
          </button>
          <button
            type="button"
            className="nav-btn"
            onClick={() => scrollToSlide(activeSlide + 1)}
            disabled={activeSlide >= totalSlides - 1}
            aria-label="Next morsel"
            title="Next (↓)"
          >
            ↓
          </button>
        </div>
      )}

      {viewMode === 'feed' && article && (
        <FollowUpDrawer
          open={followUpOpen}
          onClose={() => setFollowUpOpen(false)}
          article={article}
          activeMorsel={activeMorsel}
          selectedModel={selectedModel}
        />
      )}
    </div>
  );
}
