export type LessonDepth = 'quick' | 'medium' | 'deep';
export type ViewMode = 'feed' | 'tree';

export interface TreeChatTurn {
  id: string;
  question: string;
  rawAnswer: string;
  isStreaming: boolean;
  error: string | null;
}

export interface TreeQuestionBranch {
  id: string;
  parentSentenceId: string;
  parentBranchId: string | null;
  parentTurnId: string | null;
  parentSentenceText: string;
  rootMorselIndex?: number;
  turns: TreeChatTurn[];
  collapsed: boolean;
}

export interface OllamaHealth {
  connected: boolean;
  baseUrl: string;
  models: string[];
  defaultModel: string | null;
}

export interface ArticleAlternative {
  pageid: number;
  title: string;
  description: string;
}

export interface ArticleInfo {
  pageid: number;
  title: string;
  url: string;
  description: string;
  alternatives: ArticleAlternative[];
  model: string;
  depth: LessonDepth;
}

export interface MorselItem {
  index: number;
  text: string;
}

export type StreamPhase = 'idle' | 'searching' | 'generating' | 'done' | 'error';

export interface StreamError {
  code: string;
  message: string;
}
