import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type {
  RateLimitSnapshot,
  RateLimitWindow,
  RunUsage,
} from '../contracts/index.ts';

function nonNegInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : undefined;
}

function nonNegNum(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

/**
 * Normalize Claude Code `result` event usage.
 * Claude reports uncached `input_tokens` separately from cache read/write tokens.
 */
export function normalizeClaudeUsage(
  event: any,
  durationMs?: number,
): RunUsage | undefined {
  const u = event?.usage;
  if (!u || typeof u !== 'object') return undefined;
  const uncached = nonNegInt(u.input_tokens);
  const cacheRead = nonNegInt(u.cache_read_input_tokens);
  const cacheWrite = nonNegInt(u.cache_creation_input_tokens);
  const output = nonNegInt(u.output_tokens);
  if (
    uncached === undefined &&
    cacheRead === undefined &&
    cacheWrite === undefined &&
    output === undefined
  )
    return undefined;
  const read = cacheRead ?? 0;
  const inputTokens = (uncached ?? 0) + read + (cacheWrite ?? 0);
  const costUsd = nonNegNum(event?.total_cost_usd);
  const duration = nonNegInt(durationMs);
  return {
    inputTokens,
    cacheReadTokens: read,
    ...(cacheWrite !== undefined && { cacheWriteTokens: cacheWrite }),
    outputTokens: output ?? 0,
    ...(costUsd !== undefined && { costUsd }),
    ...(duration !== undefined && { durationMs: duration }),
  };
}

/**
 * Normalize Codex CLI `turn.completed` event usage.
 * Codex `input_tokens` already includes `cached_input_tokens`.
 */
export function normalizeCodexUsage(
  event: any,
  durationMs?: number,
): RunUsage | undefined {
  const u = event?.usage;
  if (!u || typeof u !== 'object') return undefined;
  const rawInput = nonNegInt(u.input_tokens);
  const cacheRead = nonNegInt(u.cached_input_tokens);
  const output = nonNegInt(u.output_tokens);
  if (rawInput === undefined && cacheRead === undefined && output === undefined)
    return undefined;
  const read = cacheRead ?? 0;
  const duration = nonNegInt(durationMs);
  return {
    inputTokens: Math.max(rawInput ?? 0, read),
    cacheReadTokens: read,
    outputTokens: output ?? 0,
    ...(duration !== undefined && { durationMs: duration }),
  };
}

function toRateLimitWindow(raw: any): RateLimitWindow | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const minutes = raw.window_minutes;
  const used = raw.used_percent;
  if (
    typeof minutes !== 'number' ||
    !Number.isFinite(minutes) ||
    minutes <= 0 ||
    typeof used !== 'number' ||
    !Number.isFinite(used)
  )
    return undefined;
  const windowMinutes = Math.trunc(minutes);
  if (windowMinutes < 1) return undefined;
  const usedPercent = Math.min(100, Math.max(0, used));
  const rawReset = raw.resets_at;
  const resetsAt =
    typeof rawReset === 'number' && Number.isFinite(rawReset) && rawReset > 0
      ? rawReset < 1e12
        ? Math.trunc(rawReset * 1000)
        : Math.trunc(rawReset)
      : undefined;
  return {
    windowMinutes,
    usedPercent,
    ...(resetsAt !== undefined && { resetsAt }),
  };
}

/**
 * Extract the last `token_count.rate_limits` snapshot from Codex rollout JSONL.
 */
export function parseCodexRateLimits(
  jsonl: string,
  capturedAt = Date.now(),
): RateLimitSnapshot | undefined {
  let latest: RateLimitSnapshot | undefined;
  for (const line of jsonl.split('\n')) {
    if (!line.includes('token_count')) continue;
    let obj: any;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    const payload = obj?.payload;
    if (payload?.type !== 'token_count') continue;
    const rl = payload.rate_limits;
    if (!rl || typeof rl !== 'object') continue;
    const windows = [rl.primary, rl.secondary]
      .map(toRateLimitWindow)
      .filter((w): w is RateLimitWindow => Boolean(w));
    if (windows.length) latest = { capturedAt, windows };
  }
  return latest;
}

function sortedSubdirs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => b.localeCompare(a));
}

/**
 * Passively read Codex CLI's local session rollout JSONL for rate-limit telemetry.
 * Performs no network requests and never throws.
 */
export function readCodexRateLimits(
  threadId: string,
  codexHome?: string,
): RateLimitSnapshot | undefined {
  if (!threadId || !/^[A-Za-z0-9._-]+$/.test(threadId)) return undefined;
  try {
    const base =
      codexHome || process.env.CODEX_HOME || join(homedir(), '.codex');
    const sessionsDir = join(base, 'sessions');
    let scannedDays = 0;
    for (const year of sortedSubdirs(sessionsDir)) {
      for (const month of sortedSubdirs(join(sessionsDir, year))) {
        for (const day of sortedSubdirs(join(sessionsDir, year, month))) {
          if (++scannedDays > 14) return undefined;
          const dayDir = join(sessionsDir, year, month, day);
          const match = readdirSync(dayDir, { withFileTypes: true }).find(
            (entry) =>
              entry.isFile() &&
              (entry.name.endsWith(`-${threadId}.jsonl`) ||
                entry.name === `${threadId}.jsonl`),
          );
          if (match) {
            const content = readFileSync(join(dayDir, match.name), 'utf8');
            return parseCodexRateLimits(content);
          }
        }
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}
