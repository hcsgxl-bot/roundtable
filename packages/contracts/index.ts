export type Phase = 'execute' | 'review';
export type TaskState =
  | 'queued'
  | 'implementing'
  | 'reviewing'
  | 'awaiting_acceptance'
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
  agent_handle?: string;
};
export type RunResult = {
  text: string;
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
