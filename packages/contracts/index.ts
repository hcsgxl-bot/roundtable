export type Phase = 'execute' | 'review' | 'notify' | 'handoff';
export type TaskState =
  | 'queued'
  | 'implementing'
  | 'reviewing'
  | 'done'
  | 'needs_human'
  | 'cancelled';
export type AgentConfig = {
  id: string;
  name: string;
  provider: 'claude' | 'codex';
  model: string;
  platform: 'native' | 'wsl';
  binary: string;
  distribution?: string;
};
export type RunRequest = {
  id: string;
  task_id: string;
  room_id: string;
  agent_id: string;
  connector_id: string;
  phase: Phase;
  round: number;
  attempt: number;
  epoch: number;
  task_version: number;
  prompt: string;
  project_key: string;
  artifact_id?: string;
  result?: string;
  context?: { actor: string; text: string }[];
  handoff_source?: {
    seq: number;
    from: string;
    artifact_id: string;
    text: string;
  };
  session_protocol?: 1;
  previous_run?: string;
  cold_context?: RunRequest['context'];
  agent_handle?: string;
  roster?: string[];
  notify_handle?: string;
  managed_folder?: boolean;
  attachments?: FileInput[];
};
export type FileInput = { name: string; data: string };
export const maxAttachmentBytes = 4 * 1024 * 1024;
export const maxAttachments = 4;
export type RunResult = {
  text: string;
  sessionRenewed?: boolean;
  cacheReadTokens?: number;
  sessionId?: string;
  model?: string;
  artifact?: {
    kind: 'report' | 'patch';
    content: string;
    baseCommit?: string;
    headCommit?: string;
  };
  review?: {
    verdict: 'pass' | 'changes_required' | 'blocked';
    artifact_id: string;
    artifact_sha256: string;
    findings: string[];
  };
};
export class AppError extends Error {
  statusCode: number;
  constructor(status: number, message: string) {
    super(message);
    this.statusCode = status;
  }
}
