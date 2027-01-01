/**
 * Loose types for the raw Claude Code JSONL transcript format.
 *
 * The format is undocumented and changes between Claude Code versions, so every
 * field here is optional and nothing may be assumed present. The parser skips
 * records it does not recognise rather than throwing.
 */

export interface RawUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

export interface RawImageSource {
  type?: string;
  media_type?: string;
  data?: string;
}

/** A content block inside message.content. */
export interface RawBlock {
  type?: string;
  // text / thinking
  text?: string;
  thinking?: string;
  // tool_use
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  // tool_result
  tool_use_id?: string;
  is_error?: boolean;
  content?: string | RawBlock[];
  // image
  source?: RawImageSource;
}

export interface RawMessage {
  id?: string;
  role?: string;
  model?: string;
  content?: string | RawBlock[];
  usage?: RawUsage;
  stop_reason?: string;
}

/** One line of the transcript. */
export interface RawRecord {
  type?: string;
  uuid?: string;
  parentUuid?: string | null;
  logicalParentUuid?: string | null;
  timestamp?: string;
  sessionId?: string;
  message?: RawMessage;
  isSidechain?: boolean;
  isMeta?: boolean;
  cwd?: string;
  gitBranch?: string;
  version?: string;
  entrypoint?: string;
  userType?: string;
  requestId?: string;
  toolUseResult?: unknown;
  // session-level record kinds
  aiTitle?: string;
  customTitle?: string;
  lastPrompt?: string;
  leafUuid?: string;
  mode?: string;
  subtype?: string;
  content?: unknown;
  compactMetadata?: { trigger?: string; preTokens?: number; durationMs?: number };
  attachment?: { type?: string; [k: string]: unknown };
  operation?: string;
}

/** Structured patch hunk, as Claude Code records it for Edit/Write results. */
export interface RawPatchHunk {
  oldStart?: number;
  oldLines?: number;
  newStart?: number;
  newLines?: number;
  lines?: string[];
}

/** toolUseResult shapes we care about (all optional; unions in practice). */
export interface RawToolUseResult {
  // Bash
  stdout?: string;
  stderr?: string;
  interrupted?: boolean;
  isImage?: boolean;
  backgroundTaskId?: string;
  // Edit / Write
  filePath?: string;
  oldString?: string;
  newString?: string;
  originalFile?: string;
  structuredPatch?: RawPatchHunk[];
  userModified?: boolean;
  // Read
  file?: { filePath?: string; content?: string; numLines?: number };
  type?: string;
  // AskUserQuestion
  questions?: Array<{
    question?: string;
    header?: string;
    options?: Array<{ label?: string; description?: string }>;
  }>;
  answers?: Record<string, string>;
  // SendUserFile
  caption?: string;
  display?: string;
  attachments?: Array<{
    path?: string;
    size?: number;
    isImage?: boolean;
    media_type?: string;
    upload_error?: string;
  }>;
}
