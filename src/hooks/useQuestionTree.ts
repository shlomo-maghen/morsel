import { useCallback, useEffect, useRef, useState } from 'react';
import type { ArticleInfo, TreeChatTurn, TreeQuestionBranch } from '../types';

export interface AskOnSentenceParams {
  parentSentenceId: string;
  parentBranchId: string | null;
  parentTurnId: string | null;
  parentSentenceText: string;
  rootMorselIndex?: number;
  question: string;
}

export interface UseQuestionTreeResult {
  branchesById: Record<string, TreeQuestionBranch>;
  childBranchIdsBySentence: Record<string, string[]>;
  totalBranches: number;
  askOnSentence: (params: AskOnSentenceParams) => string | null;
  continueBranch: (branchId: string, question: string) => void;
  retryTurn: (branchId: string, turnId: string) => void;
  toggleCollapse: (branchId: string) => void;
  setAllCollapsed: (collapsed: boolean) => void;
  removeBranch: (branchId: string) => void;
}

interface FollowUpTurn {
  role: 'user' | 'assistant';
  content: string;
}

function getBranchFocusPrefix(branch: TreeQuestionBranch): string {
  return branch.parentBranchId === null && branch.rootMorselIndex !== undefined
    ? `[About morsel #${branch.rootMorselIndex + 1}: "${branch.parentSentenceText}"]\n`
    : `[About sentence: "${branch.parentSentenceText}"]\n`;
}

export function useQuestionTree(
  article: ArticleInfo | null,
  selectedModel: string,
): UseQuestionTreeResult {
  const [branchesById, setBranchesById] = useState<Record<string, TreeQuestionBranch>>({});
  const [childBranchIdsBySentence, setChildBranchIdsBySentence] = useState<
    Record<string, string[]>
  >({});

  const branchesByIdRef = useRef(branchesById);
  branchesByIdRef.current = branchesById;

  const childMapRef = useRef(childBranchIdsBySentence);
  childMapRef.current = childBranchIdsBySentence;

  // Map keyed by `${branchId}:${turnId}` so multiple turns/branches can stream independently
  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  const idCounterRef = useRef(0);

  const abortAll = useCallback(() => {
    for (const controller of controllersRef.current.values()) {
      controller.abort();
    }
    controllersRef.current.clear();
  }, []);

  // Reset the question tree when switching to a different Wikipedia article
  useEffect(() => {
    abortAll();
    setBranchesById({});
    setChildBranchIdsBySentence({});
  }, [article?.pageid, abortAll]);

  // Abort any in-flight streams on unmount
  useEffect(() => {
    return () => {
      abortAll();
    };
  }, [abortAll]);

  /**
   * Builds the chronological conversation history leading up to `targetTurnId`
   * inside `branch`, including ancestor branches (up to each branch point) and
   * all earlier turns in `branch`.
   */
  const buildConversationHistory = useCallback(
    (branch: TreeQuestionBranch, priorTurnsInBranch: TreeChatTurn[]): FollowUpTurn[] => {
      // Collect ancestor branches along with the turn ID at which the child branched off
      const ancestors: Array<{ node: TreeQuestionBranch; upToTurnId: string | null }> = [];
      let currentParentId = branch.parentBranchId;
      let currentSplitTurnId = branch.parentTurnId;
      const map = branchesByIdRef.current;

      while (currentParentId) {
        const node = map[currentParentId];
        if (!node) break;
        ancestors.push({ node, upToTurnId: currentSplitTurnId });
        currentParentId = node.parentBranchId;
        currentSplitTurnId = node.parentTurnId;
      }

      ancestors.reverse();

      const history: FollowUpTurn[] = [];

      for (const { node, upToTurnId } of ancestors) {
        const prefix = getBranchFocusPrefix(node);
        for (let i = 0; i < node.turns.length; i++) {
          const turn = node.turns[i];
          const answer = turn.rawAnswer.trim();
          if (answer) {
            history.push({
              role: 'user',
              content: i === 0 ? `${prefix}${turn.question}` : turn.question,
            });
            history.push({ role: 'assistant', content: answer });
          }
          if (upToTurnId && turn.id === upToTurnId) {
            break;
          }
        }
      }

      const branchPrefix = getBranchFocusPrefix(branch);
      for (let i = 0; i < priorTurnsInBranch.length; i++) {
        const turn = priorTurnsInBranch[i];
        const answer = turn.rawAnswer.trim();
        if (!answer) continue;
        history.push({
          role: 'user',
          content: i === 0 ? `${branchPrefix}${turn.question}` : turn.question,
        });
        history.push({ role: 'assistant', content: answer });
      }

      return history;
    },
    [],
  );

  const streamTurnAnswer = useCallback(
    async (
      branch: TreeQuestionBranch,
      turn: TreeChatTurn,
      priorTurnsInBranch: TreeChatTurn[],
      isFirstTurn: boolean,
    ) => {
      if (!article) return;

      const streamKey = `${branch.id}:${turn.id}`;
      const existing = controllersRef.current.get(streamKey);
      if (existing) existing.abort();

      const controller = new AbortController();
      controllersRef.current.set(streamKey, controller);

      const history = buildConversationHistory(branch, priorTurnsInBranch);

      const updateTurn = (updater: (current: TreeChatTurn) => TreeChatTurn) => {
        setBranchesById((prev) => {
          const currentBranch = prev[branch.id];
          if (!currentBranch) return prev;
          let changed = false;
          const nextTurns = currentBranch.turns.map((t) => {
            if (t.id !== turn.id) return t;
            changed = true;
            return updater(t);
          });
          if (!changed) return prev;
          return {
            ...prev,
            [branch.id]: {
              ...currentBranch,
              turns: nextTurns,
            },
          };
        });
      };

      try {
        const res = await fetch('/api/followup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pageid: article.pageid,
            question: turn.question,
            // Attach explicit sentence context on the branch's opening turn; subsequent
            // turns in the same chat continue naturally from `history`.
            morselText: isFirstTurn ? branch.parentSentenceText : undefined,
            morselIndex:
              isFirstTurn && branch.parentBranchId === null ? branch.rootMorselIndex : undefined,
            history,
            model: selectedModel || article.model,
          }),
          signal: controller.signal,
        });

        if (!res.ok || !res.body) {
          const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(errBody?.error || `Request failed (${res.status})`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split('\n\n');
          buffer = blocks.pop() ?? '';

          for (const block of blocks) {
            const eventMatch = block.match(/^event:\s*(.+)$/m);
            const dataMatch = block.match(/^data:\s*(.+)$/m);
            if (!eventMatch || !dataMatch) continue;

            const ev = eventMatch[1].trim();
            const data = JSON.parse(dataMatch[1]) as { text?: string; message?: string };

            if (ev === 'token' && data.text) {
              const token = data.text;
              updateTurn((current) => ({
                ...current,
                rawAnswer: current.rawAnswer + token,
              }));
            } else if (ev === 'error') {
              throw new Error(data.message || 'Could not answer your question.');
            }
          }
        }
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
        const message = err instanceof Error ? err.message : 'Something went wrong.';
        updateTurn((current) => ({
          ...current,
          error: message,
          isStreaming: false,
        }));
      } finally {
        if (controllersRef.current.get(streamKey) === controller) {
          controllersRef.current.delete(streamKey);
        }
        updateTurn((current) => (current.isStreaming ? { ...current, isStreaming: false } : current));
      }
    },
    [article, buildConversationHistory, selectedModel],
  );

  const askOnSentence = useCallback(
    (params: AskOnSentenceParams): string | null => {
      const cleanedQuestion = params.question.trim();
      if (!cleanedQuestion || !article) return null;

      idCounterRef.current += 1;
      const branchId = `b-${Date.now()}-${idCounterRef.current}`;
      idCounterRef.current += 1;
      const turnId = `t-${Date.now()}-${idCounterRef.current}`;

      const firstTurn: TreeChatTurn = {
        id: turnId,
        question: cleanedQuestion,
        rawAnswer: '',
        isStreaming: true,
        error: null,
      };

      const newBranch: TreeQuestionBranch = {
        id: branchId,
        parentSentenceId: params.parentSentenceId,
        parentBranchId: params.parentBranchId,
        parentTurnId: params.parentTurnId,
        parentSentenceText: params.parentSentenceText,
        rootMorselIndex: params.rootMorselIndex,
        turns: [firstTurn],
        collapsed: false,
      };

      setBranchesById((prev) => ({ ...prev, [branchId]: newBranch }));
      setChildBranchIdsBySentence((prev) => ({
        ...prev,
        [params.parentSentenceId]: [...(prev[params.parentSentenceId] ?? []), branchId],
      }));

      void streamTurnAnswer(newBranch, firstTurn, [], true);
      return branchId;
    },
    [article, streamTurnAnswer],
  );

  const continueBranch = useCallback(
    (branchId: string, rawQuestion: string) => {
      const cleanedQuestion = rawQuestion.trim();
      const branch = branchesByIdRef.current[branchId];
      if (!cleanedQuestion || !branch || !article) return;
      if (branch.turns.some((t) => t.isStreaming)) return;

      idCounterRef.current += 1;
      const turnId = `t-${Date.now()}-${idCounterRef.current}`;
      const priorTurns = branch.turns;

      const nextTurn: TreeChatTurn = {
        id: turnId,
        question: cleanedQuestion,
        rawAnswer: '',
        isStreaming: true,
        error: null,
      };

      const updatedBranch: TreeQuestionBranch = {
        ...branch,
        collapsed: false,
        turns: [...priorTurns, nextTurn],
      };

      setBranchesById((prev) => {
        const current = prev[branchId];
        if (!current) return prev;
        return {
          ...prev,
          [branchId]: {
            ...current,
            collapsed: false,
            turns: [...current.turns, nextTurn],
          },
        };
      });

      void streamTurnAnswer(updatedBranch, nextTurn, priorTurns, false);
    },
    [article, streamTurnAnswer],
  );

  const retryTurn = useCallback(
    (branchId: string, turnId: string) => {
      const branch = branchesByIdRef.current[branchId];
      if (!branch) return;
      const turnIdx = branch.turns.findIndex((t) => t.id === turnId);
      if (turnIdx === -1) return;
      const existingTurn = branch.turns[turnIdx];
      if (existingTurn.isStreaming) return;

      const resetTurn: TreeChatTurn = {
        ...existingTurn,
        rawAnswer: '',
        isStreaming: true,
        error: null,
      };

      const priorTurns = branch.turns.slice(0, turnIdx);

      setBranchesById((prev) => {
        const current = prev[branchId];
        if (!current) return prev;
        return {
          ...prev,
          [branchId]: {
            ...current,
            collapsed: false,
            turns: current.turns.map((t) => (t.id === turnId ? resetTurn : t)),
          },
        };
      });

      void streamTurnAnswer(branch, resetTurn, priorTurns, turnIdx === 0);
    },
    [streamTurnAnswer],
  );

  const toggleCollapse = useCallback((branchId: string) => {
    setBranchesById((prev) => {
      const current = prev[branchId];
      if (!current) return prev;
      return {
        ...prev,
        [branchId]: {
          ...current,
          collapsed: !current.collapsed,
        },
      };
    });
  }, []);

  const setAllCollapsed = useCallback((collapsed: boolean) => {
    setBranchesById((prev) => {
      const next: Record<string, TreeQuestionBranch> = {};
      for (const [id, branch] of Object.entries(prev)) {
        next[id] = { ...branch, collapsed };
      }
      return next;
    });
  }, []);

  const removeBranch = useCallback((branchId: string) => {
    const target = branchesByIdRef.current[branchId];
    if (!target) return;

    // Collect this branch and all nested descendant branch IDs
    const toRemove = new Set<string>([branchId]);
    const queue = [branchId];
    const currentChildMap = childMapRef.current;

    while (queue.length > 0) {
      const currentId = queue.shift()!;
      const sentencePrefix = `${currentId}:`;
      for (const [sentenceKey, childIds] of Object.entries(currentChildMap)) {
        if (sentenceKey.startsWith(sentencePrefix)) {
          for (const cid of childIds) {
            if (!toRemove.has(cid)) {
              toRemove.add(cid);
              queue.push(cid);
            }
          }
        }
      }
    }

    for (const [streamKey, ctrl] of controllersRef.current.entries()) {
      const streamBranchId = streamKey.split(':')[0];
      if (toRemove.has(streamBranchId)) {
        ctrl.abort();
        controllersRef.current.delete(streamKey);
      }
    }

    setBranchesById((prev) => {
      const next = { ...prev };
      for (const id of toRemove) {
        delete next[id];
      }
      return next;
    });

    setChildBranchIdsBySentence((prev) => {
      const next: Record<string, string[]> = {};
      for (const [sentenceKey, childIds] of Object.entries(prev)) {
        const belongsToRemoved = Array.from(toRemove).some((id) =>
          sentenceKey.startsWith(`${id}:`),
        );
        if (belongsToRemoved) continue;

        const filtered = childIds.filter((cid) => !toRemove.has(cid));
        if (filtered.length > 0) {
          next[sentenceKey] = filtered;
        }
      }
      return next;
    });
  }, []);

  return {
    branchesById,
    childBranchIdsBySentence,
    totalBranches: Object.keys(branchesById).length,
    askOnSentence,
    continueBranch,
    retryTurn,
    toggleCollapse,
    setAllCollapsed,
    removeBranch,
  };
}
