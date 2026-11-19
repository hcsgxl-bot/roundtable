import {
  AppError,
  maxAttachments,
  maxAttachmentBytes,
} from '../../packages/contracts/index.ts';
import { attachmentMime } from '../../packages/contracts/file-type.ts';
import type { FileInput } from '../../packages/contracts/index.ts';

export function decodeFiles(inputs: FileInput[]) {
  let total = 0;
  if (inputs.length > maxAttachments)
    throw new AppError(400, '一条消息最多 4 个附件');
  return inputs.map(({ name, data }) => {
    if (
      !name.trim() ||
      name.length > 180 ||
      /[\\/\x00-\x1f\x7f]/.test(name) ||
      name === '.' ||
      name === '..'
    )
      throw new AppError(400, '附件文件名无效');
    const bytes = Buffer.from(data, 'base64');
    if (bytes.toString('base64') !== data)
      throw new AppError(400, '附件编码无效');
    total += bytes.length;
    if (total > maxAttachmentBytes)
      throw new AppError(413, '附件合计最多 4 MiB');
    return { name, bytes, mime: attachmentMime(bytes) };
  });
}
