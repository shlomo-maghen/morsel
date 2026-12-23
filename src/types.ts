export type LessonDepth = 'quick' | 'medium' | 'deep';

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
