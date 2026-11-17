// getRandomValues also works on LAN HTTP, where randomUUID is unavailable.
export function requestId(
  source: Pick<Crypto, 'getRandomValues'> = globalThis.crypto,
) {
  const bytes = source.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(
    '',
  );
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export async function copyText(value: string) {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(value);
      return;
    }
  } catch {}
  const field = document.createElement('textarea'),
    previous = document.activeElement;
  field.value = value;
  field.style.position = 'fixed';
  field.style.opacity = '0';
  document.body.append(field);
  field.select();
  try {
    if (!document.execCommand('copy'))
      throw new Error('请手动选中链接或配置文本复制');
  } finally {
    field.remove();
    if (previous instanceof HTMLElement) previous.focus();
  }
}
