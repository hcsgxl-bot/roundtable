import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import {
  basename,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
} from 'node:path';
import { AppError } from '../../packages/contracts/index.ts';
import { attachmentMime } from '../../packages/contracts/file-type.ts';

export type PreviewKind = 'markdown' | 'code' | 'image' | 'pdf';

const CODE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.css',
  '.html',
  '.yml',
  '.yaml',
  '.toml',
  '.py',
  '.sh',
  '.bash',
  '.sql',
  '.txt',
  '.diff',
  '.patch',
  '.log',
  '.xml',
  '.csv',
  '.go',
  '.rs',
  '.java',
  '.c',
  '.h',
  '.cpp',
  '.rb',
  '.php',
  '.ini',
  '.conf',
]);

const CODE_BASENAMES = new Set(['dockerfile', 'makefile', 'license', 'notice']);
const IGNORED_SEGMENTS = new Set(['.git', 'node_modules', '.local']);
const SENSITIVE_PATTERN =
  /(^|\/)(\.env(?:\..*)?|\.npmrc|\.netrc|\.ssh|\.aws|\.claude|\.codex|credentials[^/]*|id_rsa|id_ed25519)(\/|$)|\.(pem|key|p12|pfx)$/i;

export function isSensitivePath(rel: string): boolean {
  const norm = rel.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '');
  if (!norm) return false;
  if (norm.split('/').some((seg) => IGNORED_SEGMENTS.has(seg))) return true;
  return SENSITIVE_PATTERN.test(norm);
}

export function previewKindForName(name: string): {
  kind: PreviewKind | null;
  language?: string;
} {
  const base = basename(name).toLowerCase();
  const ext = extname(base);
  if (ext === '.md' || ext === '.mdx')
    return { kind: 'markdown', language: 'markdown' };
  if (ext === '.pdf') return { kind: 'pdf' };
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext))
    return { kind: 'image' };
  if (CODE_EXTENSIONS.has(ext))
    return { kind: 'code', language: ext.slice(1) || 'text' };
  if (CODE_BASENAMES.has(base))
    return {
      kind: 'code',
      language:
        base === 'dockerfile'
          ? 'dockerfile'
          : base === 'makefile'
            ? 'makefile'
            : 'text',
    };
  return { kind: null };
}

function resolveSafeEntry(root: string, relPath: string) {
  if (
    typeof relPath !== 'string' ||
    relPath.includes('\\') ||
    /[\x00-\x1f\x7f]/.test(relPath) ||
    relPath.startsWith('/')
  )
    throw new AppError(400, '文件路径无效');
  const norm = relPath.replace(/\/+$/, '');
  if (norm && norm.split('/').some((seg) => seg === '..' || seg === '.'))
    throw new AppError(400, '文件路径无效');
  if (norm && isSensitivePath(norm))
    throw new AppError(403, '禁止访问敏感文件或目录');
  let realRoot: string;
  try {
    realRoot = realpathSync(root);
  } catch {
    throw new AppError(404, '项目目录不存在');
  }
  let realTarget: string;
  try {
    realTarget = realpathSync(norm ? resolve(realRoot, norm) : realRoot);
  } catch {
    throw new AppError(404, '文件或目录不存在');
  }
  const rel = relative(realRoot, realTarget).replaceAll('\\', '/');
  if (rel.startsWith('..') || isAbsolute(rel))
    throw new AppError(403, '路径超出项目目录范围');
  if (rel && isSensitivePath(rel))
    throw new AppError(403, '禁止访问敏感文件或目录');
  return { realRoot, realTarget, rel };
}

export type ProjectFileEntry = {
  name: string;
  path: string;
  kind: 'dir' | 'file';
  size: number;
  previewable: PreviewKind | null;
};

export function listProjectFiles(
  root: string,
  dirRel = '',
): { dir: string; entries: ProjectFileEntry[] } {
  const { realRoot, realTarget, rel } = resolveSafeEntry(root, dirRel);
  if (!statSync(realTarget).isDirectory())
    throw new AppError(400, '目标不是目录');
  const entries: ProjectFileEntry[] = [];
  for (const entry of readdirSync(realTarget, { withFileTypes: true })) {
    const entryRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (isSensitivePath(entryRel)) continue;
    let resolvedPath: string;
    let stats: ReturnType<typeof statSync>;
    try {
      resolvedPath = realpathSync(join(realTarget, entry.name));
      const safeRel = relative(realRoot, resolvedPath).replaceAll('\\', '/');
      if (
        safeRel.startsWith('..') ||
        isAbsolute(safeRel) ||
        isSensitivePath(safeRel)
      )
        continue;
      stats = statSync(resolvedPath);
    } catch {
      continue;
    }
    if (stats.isDirectory()) {
      entries.push({
        name: entry.name,
        path: entryRel,
        kind: 'dir',
        size: 0,
        previewable: null,
      });
    } else if (stats.isFile()) {
      const { kind } = previewKindForName(entry.name);
      entries.push({
        name: entry.name,
        path: entryRel,
        kind: 'file',
        size: stats.size,
        previewable: kind,
      });
    }
  }
  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });
  return { dir: rel, entries: entries.slice(0, 200) };
}

const MAX_TEXT_PREVIEW_BYTES = 512 * 1024;
const MAX_IMAGE_PREVIEW_BYTES = 10 * 1024 * 1024;
const MAX_PDF_PREVIEW_BYTES = 15 * 1024 * 1024;

export function readProjectFile(root: string, relPath: string) {
  if (!relPath.trim()) throw new AppError(400, '请指定文件路径');
  const { realTarget, rel } = resolveSafeEntry(root, relPath);
  const stats = statSync(realTarget);
  if (!stats.isFile()) throw new AppError(400, '只能预览文件');
  const name = basename(realTarget);
  const { kind, language } = previewKindForName(name);
  if (!kind) throw new AppError(415, '暂不支持预览该文件类型');
  if (kind === 'image') {
    if (stats.size > MAX_IMAGE_PREVIEW_BYTES)
      throw new AppError(413, '图片过大，暂不支持预览');
    const bytes = readFileSync(realTarget);
    const mime = attachmentMime(bytes);
    if (!mime.startsWith('image/')) throw new AppError(415, '无效的图片文件');
    return {
      kind: 'image' as const,
      path: rel,
      name,
      mime,
      size: bytes.length,
      bytes,
    };
  }
  if (kind === 'pdf') {
    if (stats.size > MAX_PDF_PREVIEW_BYTES)
      throw new AppError(413, 'PDF 过大，暂不支持预览');
    const bytes = readFileSync(realTarget);
    if (attachmentMime(bytes) !== 'application/pdf')
      throw new AppError(415, '无效的 PDF 文件');
    return {
      kind: 'pdf' as const,
      path: rel,
      name,
      mime: 'application/pdf',
      size: bytes.length,
      bytes,
    };
  }
  if (stats.size > MAX_TEXT_PREVIEW_BYTES)
    throw new AppError(413, '文件过大，暂不支持预览');
  const bytes = readFileSync(realTarget);
  if (bytes.includes(0)) throw new AppError(415, '二进制文件不支持文本预览');
  return {
    kind,
    path: rel,
    name,
    language: language || 'text',
    size: bytes.length,
    content: bytes.toString('utf8'),
  };
}
