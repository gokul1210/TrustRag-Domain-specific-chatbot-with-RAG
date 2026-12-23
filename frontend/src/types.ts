export type ThemeMode = "dark" | "light";
export type AnswerMode = "Auto" | "Documents" | "General";
export type RouteKind = "rag" | "general" | "fallback";
export type OllamaStatus = "connected" | "disconnected" | "generating";
export type RetrievalMethod = "Vector" | "BM25" | "Hybrid" | "Hybrid + rerank";

export interface User {
  id: number;
  name: string;
  role: "user" | "admin";
  display_name: string;
  email: string;
  bio: string;
  settings: UserSettings;
  created_at?: string;
  last_login_at?: string;
}

export interface UserSettings {
  theme: ThemeMode;
  default_model: string;
  default_mode: AnswerMode;
  default_threshold: number;
  default_temperature: number;
  default_top_k?: number;
  default_rerank?: boolean;
  default_kb_id: number | null;
  default_eval_method: RetrievalMethod;
}

export interface SourcePassage {
  doc: string;
  page: number | null;
  text: string;
  score?: number;
  rerank_score?: number;
  kb_id?: number;
  chunk_index?: number;
  heading?: string | null;
}

export interface EvidenceCheck {
  claim: string;
  source: number;
}

export interface ChatMessage {
  id: number | string;
  role: "user" | "assistant";
  text: string;
  route?: RouteKind | null;
  sources?: SourcePassage[];
  checks?: EvidenceCheck[];
  judgement_note?: string;
  ts?: string;
  pending?: boolean;
}

export interface ChatThread {
  id: number;
  title: string;
  kb_id: number | null;
  created_at?: string;
  updated_at?: string;
  messages?: ChatMessage[];
}

export interface KnowledgeBase {
  id: number;
  name: string;
  description: string;
  chunk_size: number;
  chunk_overlap: number;
  embed_model: string;
  chroma_collection?: string;
  created_at?: string;
  doc_count: number;
  chunk_count: number;
}

export interface DocumentItem {
  id: number;
  kb_id: number;
  filename: string;
  mime_type: string;
  file_size: number;
  page_count: number;
  chunk_count: number;
  status: string;
  progress: number;
  error?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface IndexingJob {
  id: string;
  uid: number;
  kb_id: number;
  filename: string;
  status: "queued" | "processing" | "completed" | "failed";
  stage: string;
  progress: number;
  total_chunks: number;
  processed_chunks: number;
  error?: string | null;
}

export interface DocumentChunk {
  id: number;
  chunk_index: number;
  page: number | null;
  heading: string;
  char_count: number;
  text: string;
  model?: string;
}

export interface DocumentPreview {
  kb_id: number;
  filename: string;
  mime_type: string;
  file_size: number;
  page_count: number;
  chunk_count: number;
  status: string;
  pages: { page: number | null; text: string }[];
  text: string;
}

export interface EvalRun {
  id: number;
  kb_id?: number | null;
  run_at?: string;
  method: string;
  model?: string;
  questions: number;
  k: number;
  evaluator?: string;
  ragas_error?: string | null;
  recall_at_k?: number | null;
  hit_rate?: number | null;
  precision?: number | null;
  mrr?: number | null;
  context_precision?: number | null;
  context_recall?: number | null;
  faithfulness?: number | null;
  answer_relevance?: number | null;
  citation_format_rate?: number | null;
  citation_support_rate?: number | null;
  latency_s?: number | null;
  details?: Array<{
    question: string;
    recall_at_k?: number | null;
    hit?: number | null;
    precision?: number | null;
    mrr?: number | null;
    faithfulness?: number | null;
    answer_relevance?: number | null;
    citation_support_rate?: number | null;
    answer?: string;
    route?: string;
  }>;
}

export interface AnalyticsSummary {
  answers_generated: number;
  documents: number;
  knowledge_bases: number;
  chunks: number;
  chats: number;
  eval_runs: number;
  avg_response_seconds: number | null;
  by_route: Record<string, number>;
  by_model: Record<string, number>;
  per_day: Record<string, number>;
}

export interface ModelsInfo {
  ollama_connected: boolean;
  status: OllamaStatus;
  ollama_mode?: "local" | "remote";
  ollama_error?: string | null;
  installed: string[];
  chat_models: string[];
  embed_models: string[];
  active_model: string;
  default_chat_model: string;
  default_embed_model: string;
  embed_dim?: number | null;
  rerank_model: string;
  reranker_available: boolean;
}
