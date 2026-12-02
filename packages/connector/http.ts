import { AppError } from '../contracts/index.ts';
import type { AgentConfig } from '../contracts/index.ts';
import type { Transport } from './worker.ts';

export function httpConnector(
  url: string,
  token: string,
  allowInsecureHttp = false,
) {
  const base = new URL(url);
  if (base.username || base.password || base.search || base.hash)
    throw new Error('服务地址不能包含凭据或查询参数');
  if (
    base.protocol !== 'https:' &&
    !(
      base.protocol === 'http:' &&
      (['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) ||
        allowInsecureHttp)
    )
  )
    throw new Error(
      '远程连接请使用 HTTPS，或在可信网络显式设置 allowInsecureHttp',
    );
  async function request(path: string, body?: any) {
    const response = await fetch(new URL('/api/connector' + path, base), {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: {
        authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    let data: any;
    try {
      data = await response.json();
    } catch {
      throw new AppError(response.status, '连接器收到无效响应');
    }
    if (!response.ok)
      throw new AppError(response.status, data.error || '连接器请求失败');
    return data;
  }
  const transport: Transport = {
    claim: () => request('/claim', { projectInputs: true, sessions: true }),
    current: async (r) => {
      const status = await request(`/runs/${encodeURIComponent(r.id)}`);
      return status.state === 'running' && status.epoch === r.epoch;
    },
    heartbeat: (runs) => request('/heartbeat', { runs }),
    progress: (r, text) =>
      request(`/runs/${encodeURIComponent(r.id)}/events`, {
        epoch: r.epoch,
        type: 'progress',
        text,
      }),
    artifact: (r) =>
      request(`/artifacts/${encodeURIComponent(r.artifact_id!)}`),
    finish: (r, result, key) =>
      request(`/runs/${encodeURIComponent(r.id)}/events`, {
        epoch: r.epoch,
        type: 'completed',
        key,
        result:
          r.session_protocol === 1
            ? result
            : {
                ...result,
                cacheReadTokens: undefined,
                sessionRenewed: undefined,
                usage: undefined,
                rateLimits: undefined,
              },
      }),
    fail: (r, text) =>
      request(`/runs/${encodeURIComponent(r.id)}/events`, {
        epoch: r.epoch,
        type: 'failed',
        text,
      }),
  };
  return {
    transport,
    register: (profile: AgentConfig, room_id: string) =>
      request('/agents', {
        id: profile.id,
        name: profile.name,
        provider: profile.provider,
        model: profile.model,
        room_id,
      }),
  };
}
