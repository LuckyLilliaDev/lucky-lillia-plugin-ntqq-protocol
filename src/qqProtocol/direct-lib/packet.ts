import { teaEncrypt, teaDecrypt } from './tea'
import { buildReservedFieldForVariant } from './ssoReserved'
import { getActiveProfile } from './profiles'
import type { SignResult } from './sign'
import { randomBytes } from 'node:crypto'
import { inflateSync } from 'node:zlib'
import { dumpSsoIn, dumpSsoOut, dumpFullFrame } from './packetDump'

export enum EncryptType {
  NoEncrypt = 0x00,
  EncryptD2Key = 0x01,
  EncryptEmpty = 0x02,
}

export interface SsoPacket {
  seq: number
  cmd: string
  payload: Buffer
  retCode?: number
  extraMsg?: string
  cookie?: Buffer
}

export interface PacketContext {
  uin: string
  uid: string
  d2: Buffer
  d2Key: Buffer
  tgt: Buffer
  guid: Buffer
  appId: number
  subAppId: number
  buildVer: string
  qimei36?: string
  connTs?: number
  /** Watch connection cookie echoed back into Classic10 / Simple11 SSO headers. */
  cookie?: Buffer
}

const EMPTY_KEY = Buffer.alloc(16)
const FIXED_HEADER = Buffer.from([0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])

function writeInt32Prefixed(data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeInt32BE(data.length + 4)
  return Buffer.concat([len, data])
}

function writeInt32PrefixedString(str: string): Buffer {
  return writeInt32Prefixed(Buffer.from(str))
}

function writeInt16PrefixedString(str: string): Buffer {
  const strBuf = Buffer.from(str)
  const len = Buffer.alloc(2)
  len.writeInt16BE(strBuf.length + 2)
  return Buffer.concat([len, strBuf])
}

function buildSsoHead12(seq: number, cmd: string, ctx: PacketContext, signResult?: SignResult | null): Buffer {
  const profile = getActiveProfile()
  const guidHex = ctx.guid.toString('hex')
  const parts: Buffer[] = []

  const seqBuf = Buffer.alloc(4)
  seqBuf.writeInt32BE(seq)
  parts.push(seqBuf)

  const subAppBuf = Buffer.alloc(4)
  subAppBuf.writeInt32BE(profile.ssoHeadField8 ?? ctx.subAppId)
  parts.push(subAppBuf)

  const fixed2052 = Buffer.alloc(4)
  fixed2052.writeInt32BE(profile.ssoHeadField12 ?? 2052)
  parts.push(fixed2052)

  parts.push(profile.ssoFixedHeader ?? FIXED_HEADER)

  parts.push(writeInt32Prefixed(ctx.tgt))

  parts.push(writeInt32PrefixedString(cmd))

  parts.push(writeInt32Prefixed(Buffer.alloc(0)))

  parts.push(writeInt32PrefixedString(guidHex))

  parts.push(writeInt32Prefixed(Buffer.alloc(0)))

  parts.push(writeInt16PrefixedString(profile.ssoHeadVersion ?? ctx.buildVer))

  const reservedField = buildReservedFieldForVariant(profile.reserveVariant, ctx.uid || undefined, signResult, {
    guidHex,
    qimei36: ctx.qimei36,
    connTs: ctx.connTs,
    cmd,
  })
  parts.push(writeInt32Prefixed(reservedField))

  const head = Buffer.concat(parts)

  return writeInt32Prefixed(head)
}

function buildSsoHead13(cmd: string, ctx: PacketContext): Buffer {
  const profile = getActiveProfile()
  const parts: Buffer[] = []
  parts.push(writeInt32PrefixedString(cmd))
  parts.push(writeInt32Prefixed(Buffer.alloc(0)))
  const reservedField = buildReservedFieldForVariant(profile.reserveVariant, ctx.uid || undefined, null, {
    guidHex: ctx.guid.toString('hex'),
    qimei36: ctx.qimei36,
    connTs: ctx.connTs,
    cmd,
  })
  parts.push(writeInt32Prefixed(reservedField))
  const head = Buffer.concat(parts)
  return writeInt32Prefixed(head)
}

function buildSsoFrame13(cmd: string, ctx: PacketContext, payload: Buffer): Buffer {
  const head = buildSsoHead13(cmd, ctx)
  const payloadWithLen = writeInt32Prefixed(payload)
  return Buffer.concat([head, payloadWithLen])
}

export function buildServicePacket13(
  seq: number,
  cmd: string,
  ctx: PacketContext,
  payload: Buffer,
  encryptType: EncryptType = EncryptType.NoEncrypt,
): Buffer {
  dumpSsoOut({ seq, cmd, body: payload, encType: encryptType, d2Key: ctx.d2Key, protoVer: 13 })
  const ssoFrame = buildSsoFrame13(cmd, ctx, payload)

  let encrypted: Buffer
  switch (encryptType) {
    case EncryptType.EncryptD2Key:
      encrypted = Buffer.from(teaEncrypt(ssoFrame, ctx.d2Key))
      break
    case EncryptType.EncryptEmpty:
      encrypted = Buffer.from(teaEncrypt(ssoFrame, EMPTY_KEY))
      break
    case EncryptType.NoEncrypt:
    default:
      encrypted = ssoFrame
  }

  const parts: Buffer[] = []

  const verBuf = Buffer.alloc(4)
  verBuf.writeInt32BE(13)
  parts.push(verBuf)

  parts.push(Buffer.from([encryptType]))

  // Protocol 13 includes seq in service frame
  const seqBuf = Buffer.alloc(4)
  seqBuf.writeInt32BE(seq)
  parts.push(seqBuf)

  parts.push(Buffer.from([0x00]))

  parts.push(writeInt32PrefixedString(ctx.uin))

  parts.push(encrypted)

  const innerPacket = Buffer.concat(parts)

  const frame = Buffer.alloc(4 + innerPacket.length)
  frame.writeInt32BE(4 + innerPacket.length)
  innerPacket.copy(frame, 4)

  return frame
}

function buildSsoFrame12(seq: number, cmd: string, ctx: PacketContext, payload: Buffer, signResult?: SignResult | null): Buffer {
  const head = buildSsoHead12(seq, cmd, ctx, signResult)
  const payloadWithLen = writeInt32Prefixed(payload)
  return Buffer.concat([head, payloadWithLen])
}

const WATCH_CLASSIC_FLAGS = Buffer.from([0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x03, 0x00])
const WATCH_CLASSIC10_EXACT = new Set([
  'trpc.o3.ecdh_access.EcdhAccess.SsoSecureA2Establish',
  'trpc.o3.ecdh_access.EcdhAccess.SsoSecureA2Access',
  'Faceroam.OpReq',
  'trpc.msg.msg_svc.MsgService.SsoDeleteMsg',
])

/** Watch 9.0.5 post-auth commands that must stay on Classic10 (proto=10 + TGT + D2) instead of Simple11. */
export function needsWatchClassic10(cmd: string): boolean {
  return cmd.startsWith('trpc.msg.register_proxy.RegisterProxy.') || WATCH_CLASSIC10_EXACT.has(cmd)
}

function buildWatchServicePacket(
  seq: number,
  cmd: string,
  ctx: PacketContext,
  payload: Buffer,
  encryptType: EncryptType,
  signResult?: SignResult | null,
): Buffer {
  const profile = getActiveProfile()
  const useSimple11 = encryptType === EncryptType.EncryptD2Key && !needsWatchClassic10(cmd)
  const protoVer = useSimple11 ? 11 : 10
  dumpSsoOut({ seq, cmd, body: payload, encType: encryptType, d2Key: ctx.d2Key, protoVer })

  const cookie = ctx.cookie ?? Buffer.alloc(0)
  const reservedField = cmd === 'PhSigLcId.Check'
    ? Buffer.alloc(0)
    : buildReservedFieldForVariant(profile.reserveVariant, ctx.uid || undefined, signResult, {
        guidHex: ctx.guid.toString('hex'),
        qimei36: ctx.qimei36,
        connTs: ctx.connTs,
        cmd,
      })

  let head: Buffer
  if (useSimple11) {
    head = Buffer.concat([
      writeInt32PrefixedString(cmd),
      writeInt32Prefixed(cookie),
      writeInt32Prefixed(reservedField),
    ])
  } else {
    const guidHex = ctx.guid.toString('hex')
    const classicImei = guidHex.slice(0, 16)
    const seqBuf = Buffer.alloc(4)
    seqBuf.writeInt32BE(seq)
    const subAppBuf = Buffer.alloc(4)
    subAppBuf.writeInt32BE(ctx.subAppId)
    const tgt = encryptType === EncryptType.EncryptD2Key ? ctx.tgt : Buffer.alloc(0)
    head = Buffer.concat([
      seqBuf,
      subAppBuf,
      subAppBuf,
      profile.ssoFixedHeader ?? WATCH_CLASSIC_FLAGS,
      writeInt32Prefixed(tgt),
      writeInt32PrefixedString(cmd),
      writeInt32Prefixed(cookie),
      writeInt32PrefixedString(classicImei),
      writeInt32Prefixed(Buffer.alloc(0)),
      writeInt16PrefixedString(profile.ssoHeadVersion ?? '||Atestrevision'),
      writeInt32Prefixed(reservedField),
    ])
  }

  const ssoFrame = Buffer.concat([writeInt32Prefixed(head), writeInt32Prefixed(payload)])
  dumpFullFrame(cmd, ssoFrame)

  let encrypted: Buffer
  switch (encryptType) {
    case EncryptType.EncryptD2Key:
      encrypted = Buffer.from(teaEncrypt(ssoFrame, ctx.d2Key))
      break
    case EncryptType.EncryptEmpty:
      encrypted = Buffer.from(teaEncrypt(ssoFrame, EMPTY_KEY))
      break
    case EncryptType.NoEncrypt:
    default:
      encrypted = ssoFrame
      break
  }

  const parts: Buffer[] = []
  const verBuf = Buffer.alloc(4)
  verBuf.writeInt32BE(protoVer)
  parts.push(verBuf)
  parts.push(Buffer.from([encryptType]))

  if (useSimple11) {
    const seqBuf = Buffer.alloc(4)
    seqBuf.writeInt32BE(seq)
    parts.push(seqBuf)
  } else if (encryptType === EncryptType.EncryptD2Key && ctx.d2.length > 0) {
    parts.push(writeInt32Prefixed(ctx.d2))
  } else {
    const emptyD2 = Buffer.alloc(4)
    emptyD2.writeInt32BE(4)
    parts.push(emptyD2)
  }

  parts.push(Buffer.from([0x00]))
  parts.push(writeInt32PrefixedString(ctx.uin))
  parts.push(encrypted)

  const innerPacket = Buffer.concat(parts)
  const frame = Buffer.alloc(4 + innerPacket.length)
  frame.writeInt32BE(4 + innerPacket.length)
  innerPacket.copy(frame, 4)
  return frame
}

export function buildServicePacket(
  seq: number,
  cmd: string,
  ctx: PacketContext,
  payload: Buffer,
  encryptType: EncryptType = EncryptType.EncryptD2Key,
  signResult?: SignResult | null,
): Buffer {
  if (getActiveProfile().family === 'watch') {
    return buildWatchServicePacket(seq, cmd, ctx, payload, encryptType, signResult)
  }
  dumpSsoOut({
    seq, cmd, body: payload, encType: encryptType, d2Key: ctx.d2Key,
    protoVer: getActiveProfile().ssoProtocolVersion,
  })
  const ssoFrame = buildSsoFrame12(seq, cmd, ctx, payload, signResult)
  // TEMP: dump 所有命令的完整明文帧 (原本只 dump o3), 跟真机对比完改回
  dumpFullFrame(cmd, ssoFrame)

  let encrypted: Buffer
  switch (encryptType) {
    case EncryptType.EncryptD2Key:
      encrypted = Buffer.from(teaEncrypt(ssoFrame, ctx.d2Key))
      break
    case EncryptType.EncryptEmpty:
      encrypted = Buffer.from(teaEncrypt(ssoFrame, EMPTY_KEY))
      break
    case EncryptType.NoEncrypt:
      encrypted = ssoFrame
      break
  }

  const parts: Buffer[] = []

  const verBuf = Buffer.alloc(4)
  verBuf.writeInt32BE(getActiveProfile().ssoProtocolVersion)
  parts.push(verBuf)

  parts.push(Buffer.from([encryptType]))

  if (encryptType === EncryptType.EncryptD2Key && ctx.d2.length > 0) {
    parts.push(writeInt32Prefixed(ctx.d2))
  } else {
    const emptyD2 = Buffer.alloc(4)
    emptyD2.writeInt32BE(4)
    parts.push(emptyD2)
  }

  parts.push(Buffer.from([0x00]))

  parts.push(writeInt32PrefixedString(ctx.uin))

  parts.push(encrypted)

  const innerPacket = Buffer.concat(parts)

  const frame = Buffer.alloc(4 + innerPacket.length)
  frame.writeInt32BE(4 + innerPacket.length)
  innerPacket.copy(frame, 4)

  return frame
}

export function parseServicePacket(frame: Buffer, d2Key: Buffer): SsoPacket | null {
  // version (4), encryption (1), reserved (1), and the inclusive UIN length (4).
  if (frame.length < 10) return null
  let offset = 0

  const version = frame.readInt32BE(offset); offset += 4

  const encType = frame.readUInt8(offset); offset += 1

  offset += 1

  const uinLen = frame.readInt32BE(offset); offset += 4
  if (uinLen < 4 || uinLen - 4 > frame.length - offset) return null
  offset += uinLen - 4

  const encBody = frame.subarray(offset)

  let ssoBody: Buffer
  try {
    switch (encType) {
      case EncryptType.EncryptD2Key:
        ssoBody = Buffer.from(teaDecrypt(encBody, d2Key))
        break
      case EncryptType.EncryptEmpty:
        ssoBody = Buffer.from(teaDecrypt(encBody, EMPTY_KEY))
        break
      case EncryptType.NoEncrypt:
        ssoBody = Buffer.from(encBody)
        break
      default:
        return null
    }
  } catch {
    return null
  }

  // Response always uses Protocol 12 format with full head
  const parsed = parseSsoFrame12(ssoBody)
  if (parsed) {
    dumpSsoIn({
      seq: parsed.seq, cmd: parsed.cmd, body: parsed.payload, encType: encType, d2Key,
      protoVer: version, retCode: parsed.retCode, extraMsg: parsed.extraMsg,
    })
  }
  return parsed
}

function parseSsoFrame13(data: Buffer, seq: number): SsoPacket | null {
  let offset = 0

  if (offset + 4 > data.length) return null
  const headLen = data.readInt32BE(offset); offset += 4
  const headEnd = offset + headLen - 4

  if (offset + 4 > headEnd) return null
  const cmdLen = data.readInt32BE(offset); offset += 4
  const cmd = data.subarray(offset, offset + cmdLen - 4).toString()

  offset = headEnd

  if (offset + 4 > data.length) return null
  const payloadLen = data.readInt32BE(offset); offset += 4
  const payload = Buffer.from(data.subarray(offset, offset + payloadLen - 4))

  return { seq, cmd, payload }
}

function parseSsoFrame12(data: Buffer): SsoPacket | null {
  let offset = 0

  if (offset + 4 > data.length) return null
  const headLen = data.readInt32BE(offset); offset += 4
  const headEnd = offset + headLen - 4
  // Inclusive head length, sequence, return code, extra-message length and command length.
  if (headLen < 20 || headEnd > data.length) return null

  const seq = data.readInt32BE(offset); offset += 4
  const retCode = data.readInt32BE(offset); offset += 4

  if (offset + 4 > headEnd) return null
  const extraLen = data.readInt32BE(offset); offset += 4
  if (extraLen < 4 || extraLen - 4 > headEnd - offset) return null
  let extraMsg = ''
  if (extraLen > 4) {
    extraMsg = data.subarray(offset, offset + extraLen - 4).toString('utf8')
    offset += extraLen - 4
  }

  if (offset + 4 > headEnd) return null
  const cmdLen = data.readInt32BE(offset); offset += 4
  if (cmdLen < 4 || cmdLen - 4 > headEnd - offset) return null
  const cmd = data.subarray(offset, offset + cmdLen - 4).toString()
  offset += cmdLen - 4

  let cookie: Buffer | undefined
  if (offset + 4 <= headEnd) {
    const cookieLen = data.readInt32BE(offset); offset += 4
    if (cookieLen >= 4 && cookieLen - 4 <= headEnd - offset) {
      if (cookieLen > 4) {
        cookie = Buffer.from(data.subarray(offset, offset + cookieLen - 4))
      }
      offset += cookieLen - 4
    }
  }

  offset = headEnd

  if (offset + 4 > data.length) return null
  const bodyLen = data.readInt32BE(offset); offset += 4
  if (bodyLen < 4 || bodyLen - 4 > data.length - offset) return null
  let payload = Buffer.from(data.subarray(offset, offset + bodyLen - 4))

  // zlib magic: 0x78 0x01/0x9C/0xDA
  if (payload.length >= 2 && payload[0] === 0x78 && (payload[1] === 0x01 || payload[1] === 0x9C || payload[1] === 0xDA)) {
    try {
      const inflated = inflateSync(payload)
      payload = Buffer.from(inflated)
    } catch {
      // 不是合法 zlib 流，原样返回
    }
  }

  return { seq, cmd, payload, retCode, extraMsg, ...(cookie ? { cookie } : {}) }
}
