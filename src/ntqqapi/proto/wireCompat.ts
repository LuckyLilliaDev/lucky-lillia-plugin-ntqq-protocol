import { Oidb } from './oidb'
import { writeVarint } from '../../qqProtocol/direct-lib/pbCodec'

function readVarintAt(buf: Buffer, start: number): [bigint, number] {
  let v = 0n
  let shift = 0n
  for (let i = start; i < buf.length; i++) {
    const b = buf[i]!
    v |= BigInt(b & 0x7f) << shift
    if ((b & 0x80) === 0) return [v, i + 1]
    shift += 7n
    if (shift > 63n) throw new Error('protobuf varint overflow')
  }
  throw new Error('protobuf varint truncated')
}

function skipWireValue(buf: Buffer, offset: number, wire: number): number {
  if (wire === 0) return readVarintAt(buf, offset)[1]
  if (wire === 1) return Math.min(buf.length, offset + 8)
  if (wire === 2) {
    const [len, afterLen] = readVarintAt(buf, offset)
    return Math.min(buf.length, afterLen + Number(len))
  }
  if (wire === 5) return Math.min(buf.length, offset + 4)
  throw new Error(`unsupported protobuf wire type ${wire}`)
}

/**
 * Normalizes a repeated nested message field whose sub-field 1 is declared as `string` (`uid`)
 * in `@saltify/typeproto`, when a mobile/legacy OIDB response encodes sub-field 1 as wire-type 0
 * (`varint` UIN). `@saltify/typeproto` does not validate wire types and would otherwise interpret
 * the UIN varint as a string byte length, swallowing the rest of the response buffer.
 *
 * When `copyVarintToField` is specified (e.g. `3` for `IncPullResp.friendList.uin`), the varint
 * value is copied into that field if it is not already present in the sub-message.
 */
function sanitizeNestedSubField1(
  buf: Buffer,
  repeatedFieldNum: number,
  copyVarintToField?: number,
): Buffer {
  const out: Buffer[] = []
  let modified = false
  let i = 0

  while (i < buf.length) {
    const fieldStart = i
    const [tag, afterTag] = readVarintAt(buf, i)
    const wire = Number(tag & 7n)
    const field = Number(tag >> 3n)

    if (field === repeatedFieldNum && wire === 2) {
      const [lenBig, bodyStart] = readVarintAt(buf, afterTag)
      const bodyEnd = Math.min(buf.length, bodyStart + Number(lenBig))
      const sub = buf.subarray(bodyStart, bodyEnd)
      const fixed = stripVarintField1(sub, copyVarintToField)
      if (fixed !== sub) {
        modified = true
        out.push(writeVarint(tag), writeVarint(fixed.length), fixed)
      } else {
        out.push(buf.subarray(fieldStart, bodyEnd))
      }
      i = bodyEnd
      continue
    }

    const fieldEnd = skipWireValue(buf, afterTag, wire)
    out.push(buf.subarray(fieldStart, fieldEnd))
    i = fieldEnd
  }

  return modified ? Buffer.concat(out) : buf
}

function stripVarintField1(sub: Buffer, copyVarintToField?: number): Buffer {
  const parts: Buffer[] = []
  let hasVarintField1 = false
  let varintField1Value: bigint | undefined
  let hasTargetField = false
  let i = 0

  while (i < sub.length) {
    const start = i
    const [tag, afterTag] = readVarintAt(sub, i)
    const wire = Number(tag & 7n)
    const field = Number(tag >> 3n)

    if (field === 1 && wire === 0) {
      const [val, end] = readVarintAt(sub, afterTag)
      hasVarintField1 = true
      varintField1Value = val
      i = end
      continue
    }

    if (copyVarintToField !== undefined && field === copyVarintToField) {
      hasTargetField = true
    }

    const end = skipWireValue(sub, afterTag, wire)
    parts.push(sub.subarray(start, end))
    i = end
  }

  if (!hasVarintField1) return sub
  if (copyVarintToField !== undefined && !hasTargetField && varintField1Value !== undefined) {
    parts.push(writeVarint((copyVarintToField << 3) | 0), writeVarint(varintField1Value))
  }
  return Buffer.concat(parts)
}

/** Decodes `Oidb.IncPullResp` safely even if a legacy/mobile response puts varint UIN in `friendList.field1`. */
export function decodeIncPullRespSafe(buf: Buffer) {
  return Oidb.IncPullResp.decode(sanitizeNestedSubField1(buf, 101, 3))
}

/** Decodes `Oidb.FetchPinsResp` safely even if a legacy/mobile response puts varint UIN in `friends.field1`. */
export function decodeFetchPinsRespSafe(buf: Buffer) {
  const resp = Oidb.FetchPinsResp.decode(sanitizeNestedSubField1(buf, 1))
  return {
    ...resp,
    friends: resp.friends.filter(f => f.uid.length > 0),
  }
}
