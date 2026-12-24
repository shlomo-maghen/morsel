export type LessonDepth = 'quick' | 'medium' | 'deep';
export type AIProvider = 'ollama' | 'openrouter';

export interface ProviderHealth {
  connected: boolean;
  provider: AIProvider;
  baseUrl?: string;
  models: string[];
  defaultModel: string | null;
  hasServerKey?: boolean;
  error?: string;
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
