// Nested forwards may only name another PbMultiMsgItem in the parent's archive, with no QQ resId.
// Keep both parts in a portable ID so get_forward_msg can resolve it after a restart as well.
const PREFIX = 'llbot-forward:'

export function encodeForwardReference(resId: string, fileName: string): string {
  return PREFIX + Buffer.from(JSON.stringify([resId, fileName])).toString('base64url')
}

export function decodeForwardReference(id: string): { resId: string; fileName?: string } {
  if (!id.startsWith(PREFIX)) return { resId: id }
  const encoded = id.slice(PREFIX.length)
  try {
    if (encoded.length > 16384 || !/^[A-Za-z0-9_-]+$/.test(encoded)) throw new Error()
    const value: unknown = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
    if (!Array.isArray(value) || value.length !== 2
      || !value.every(part => typeof part === 'string' && part.length > 0)
      || value[0].startsWith(PREFIX)) throw new Error()
    return { resId: value[0], fileName: value[1] }
  } catch {
    throw new Error('无效的嵌套合并转发 ID')
  }
}
