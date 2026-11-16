import { readFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from './worker.ts';
import { httpConnector } from './http.ts';
import type { AgentConfig } from '../contracts/index.ts';

export async function startConnector(configPath: string) {
  const file = resolve(configPath),
    config = JSON.parse(readFileSync(file, 'utf8'));
  if (
    typeof config.token !== 'string' ||
    !config.token ||
    typeof config.url !== 'string' ||
    !Array.isArray(config.profiles) ||
    !config.profiles.length
  )
    throw new Error('连接器配置缺少 url、token 或 profiles');
  const profiles: AgentConfig[] = config.profiles;
  for (const p of profiles)
    if (
      !p.id ||
      !p.name ||
      !p.binary ||
      !['claude', 'codex'].includes(p.provider) ||
      !['native', 'wsl'].includes(p.platform) ||
      typeof p.model !== 'string'
    )
      throw new Error('Agent 配置不完整');
  const projects: Record<string, string> = {};
  for (const [key, value] of Object.entries(config.projects || {})) {
    if (typeof value !== 'string' || !isAbsolute(value))
      throw new Error('项目目录必须由本机所有者配置为绝对路径');
    projects[key] = value;
    mkdirSync(value, { recursive: true });
  }
  if (!Object.keys(projects).length)
    throw new Error('请先配置本机项目目录白名单');
  const client = httpConnector(
    config.url,
    config.token,
    config.allowInsecureHttp === true,
  );
  for (const p of profiles) await client.register(p, config.room || 'general');
  const worker = new Worker(
    client.transport,
    profiles,
    projects,
    resolve(dirname(file), config.stateDir || 'connector-state'),
  );
  worker.start();
  return worker;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const worker = await startConnector(
      process.argv[2] || '.local/remote-connector.json',
    );
    console.log('Connector connected. Waiting for authorized tasks.');
    const stop = () => worker.stop().then(() => process.exit(0));
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  } catch (error) {
    console.error(
      (error as Error).message.replace(/Bearer\s+\S+/g, 'Bearer [REDACTED]'),
    );
    process.exitCode = 1;
  }
}
