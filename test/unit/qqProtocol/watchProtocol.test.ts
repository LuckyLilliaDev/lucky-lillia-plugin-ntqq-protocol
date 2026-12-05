import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildReservedFieldForVariant,
  buildWatchReservedField,
  watchReserveMessageType,
} from '../../../src/qqProtocol/direct-lib/ssoReserved'
import {
  buildServicePacket,
  EncryptType,
  needsWatchClassic10,
  parseServicePacket,
  type PacketContext,
} from '../../../src/qqProtocol/direct-lib/packet'
import { teaDecrypt, teaEncrypt } from '../../../src/qqProtocol/direct-lib/tea'
import { cmdNeedsSign } from '../../../src/qqProtocol/direct-lib/cmd'
import { buildWatchLoginBody } from '../../../src/qqProtocol/direct-lib/watch/tlv'
import { tlvUnpack } from '../../../src/qqProtocol/direct-lib/tlv'
import * as profiles from '../../../src/qqProtocol/direct-lib/profiles'
import { WATCH_PROFILE } from '../../../src/qqProtocol/direct-lib/profiles/watch'
import { LINUX_PROFILE } from '../../../src/qqProtocol/direct-lib/profiles/linux'

function readProtoFields(buf: Buffer): Array<{ field: number; wire: number; value: number | Buffer }> {
  const out: Array<{ field: number; wire: number; value: number | Buffer }> = []
  let off = 0
  const readVarint = (): number => {
    let val = 0
    let shift = 0
    while (off < buf.length) {
      const b = buf[off++]
      val += (b & 0x7f) * (2 ** shift)
      if ((b & 0x80) === 0) break
      shift += 7
    }
    return val
  }
  while (off < buf.length) {
    const tag = readVarint()
    const field = tag >>> 3
    const wire = tag & 7
    if (wire === 0) {
      out.push({ field, wire, value: readVarint() })
    } else if (wire === 2) {
      const len = readVarint()
      out.push({ field, wire, value: Buffer.from(buf.subarray(off, off + len)) })
      off += len
    } else {
      throw new Error(`unexpected wire ${wire}`)
    }
  }
  return out
}

function makeCtx(overrides: Partial<PacketContext> = {}): PacketContext {
  return {
    uin: '10001',
    uid: 'u_watch_test',
    d2: Buffer.alloc(16, 0x22),
    d2Key: Buffer.alloc(16, 0x33),
    tgt: Buffer.alloc(24, 0x44),
    guid: Buffer.alloc(16, 0xab),
    appId: WATCH_PROFILE.appId,
    subAppId: WATCH_PROFILE.subAppId,
    buildVer: WATCH_PROFILE.buildVer,
    connTs: 1_795_691_070,
    cookie: Buffer.from([0x11, 0x22, 0x33, 0x44]),
    ...overrides,
  }
}

describe('Watch QQ 9.0.5 protocol alignment (isolated from desktop/mobile)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('computes 3-tier SSOReserveField.f21 (34 / 2 / 0) and conditional 00-TraceParent without f12', () => {
    expect(watchReserveMessageType('trpc.msg.register_proxy.RegisterProxy.SsoInfoSync')).toBe(34)
    expect(watchReserveMessageType('MessageSvc.PbSendMsg')).toBe(34)
    expect(watchReserveMessageType('OidbSvcTrpcTcp.0xfe1_2')).toBe(34)
    expect(watchReserveMessageType('ConfigurationService.ReqGetConfig')).toBe(34)
    expect(watchReserveMessageType('Faceroam.OpReq')).toBe(34)
    expect(watchReserveMessageType('IncreaseURLSvr.QQHeadUrlReq')).toBe(34)

    expect(watchReserveMessageType('OidbSvcTrpcTcp.0x1092_0')).toBe(2)
    expect(watchReserveMessageType('OidbSvcTrpcTcp.0x6d6_2')).toBe(2)
    expect(watchReserveMessageType('OidbSvcTrpcTcp.0x9067_202')).toBe(2)

    expect(watchReserveMessageType('wtlogin.login')).toBe(0)
    expect(watchReserveMessageType('trpc.o3.ecdh_access.EcdhAccess.SsoEstablishShareKey')).toBe(0)
    expect(watchReserveMessageType('trpc.o3.report.Report.SsoReport')).toBe(0)
    expect(watchReserveMessageType('trpc.group_pro.configdistribution.ConfigDistributionSvr.SsoGetConfig')).toBe(0)

    const ntReserve = readProtoFields(
      buildWatchReservedField('10001', null, 'should_not_appear_qimei36', 'MessageSvc.PbSendMsg', 1_795_691_070),
    )
    const fieldNums = ntReserve.map(f => f.field)
    expect(fieldNums).toEqual([9, 11, 14, 15, 16, 19, 20, 21, 23, 26])
    expect(fieldNums).not.toContain(12)
    expect(ntReserve.find(f => f.field === 21)?.value).toBe(34)
    const trace = (ntReserve.find(f => f.field === 15)?.value as Buffer).toString('utf8')
    expect(trace).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-00$/)

    const o3Reserve = readProtoFields(
      buildWatchReservedField(undefined, null, 'q36', 'trpc.o3.ecdh_access.EcdhAccess.SsoEstablishShareKey', 1_795_691_070),
    )
    expect(o3Reserve.map(f => f.field)).toEqual([9, 11, 14, 19, 20, 21, 23, 26])
    expect(o3Reserve.find(f => f.field === 21)?.value).toBe(0)
  })

  it('routes Watch Classic10 vs Simple11 framing, echoes cookie, and leaves Linux proto12 untouched', () => {
    vi.spyOn(profiles, 'getActiveProfile').mockReturnValue(WATCH_PROFILE)
    const ctx = makeCtx()

    expect(needsWatchClassic10('trpc.msg.register_proxy.RegisterProxy.SsoInfoSync')).toBe(true)
    expect(needsWatchClassic10('trpc.msg.register_proxy.RegisterProxy.SsoSyncGroupMsg')).toBe(true)
    expect(needsWatchClassic10('trpc.o3.ecdh_access.EcdhAccess.SsoSecureA2Access')).toBe(true)
    expect(needsWatchClassic10('MessageSvc.PbSendMsg')).toBe(false)

    // Post-auth RegisterProxy.* -> Classic10 (proto=10)
    const c10 = buildServicePacket(
      75430,
      'trpc.msg.register_proxy.RegisterProxy.SsoSyncGroupMsg',
      ctx,
      Buffer.from([0x08, 0x01]),
      EncryptType.EncryptD2Key,
      null,
    )
    expect(c10.readInt32BE(4)).toBe(10)
    expect(c10[8]).toBe(EncryptType.EncryptD2Key)

    // Post-auth ordinary business cmd -> Simple11 (proto=11) with echoed cookie
    const s11 = buildServicePacket(
      75431,
      'MessageSvc.PbSendMsg',
      ctx,
      Buffer.from([0x08, 0x02]),
      EncryptType.EncryptD2Key,
      null,
    )
    expect(s11.readInt32BE(4)).toBe(11)
    expect(s11[8]).toBe(EncryptType.EncryptD2Key)
    expect(s11.readInt32BE(9)).toBe(75431)
    const uinLen = s11.readInt32BE(14)
    const plain = Buffer.from(teaDecrypt(s11.subarray(14 + uinLen), ctx.d2Key))
    const headLen = plain.readInt32BE(0)
    const head = plain.subarray(4, headLen)
    const cmdLen = head.readInt32BE(0)
    expect(head.subarray(4, cmdLen).toString('utf8')).toBe('MessageSvc.PbSendMsg')
    const cookieLen = head.readInt32BE(cmdLen)
    expect(head.subarray(cmdLen + 4, cmdLen + cookieLen)).toEqual(ctx.cookie)

    // PhSigLcId.Check uses Classic10 + empty reserve
    const ph = buildServicePacket(1, 'PhSigLcId.Check', ctx, Buffer.alloc(0), EncryptType.EncryptEmpty, null)
    expect(ph.readInt32BE(4)).toBe(10)

    // Non-Watch (Linux) still emits proto=12 untouched
    vi.spyOn(profiles, 'getActiveProfile').mockReturnValue(LINUX_PROFILE)
    const lnx = buildServicePacket(10, 'MessageSvc.PbSendMsg', ctx, Buffer.from([0x08, 0x01]), EncryptType.EncryptD2Key, null)
    expect(lnx.readInt32BE(4)).toBe(12)
    const lnxReserve = readProtoFields(
      buildReservedFieldForVariant('linux', 'u_1', null, { guidHex: '11'.repeat(16), cmd: 'MessageSvc.PbSendMsg' }),
    )
    expect(lnxReserve.map(f => f.field)).toEqual([12, 13, 15, 16, 23, 26])
  })

  it('extracts response cookie and handles -10122 double-empty LV32 body', () => {
    const int32 = (n: number) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b }
    const cmd = Buffer.from('OidbSvcTrpcTcp.0x1092_0')
    const cookie = Buffer.from([0xde, 0xad, 0xbe, 0xef])
    const headInner = Buffer.concat([
      int32(81160),
      int32(-10122),
      int32(4),
      int32(cmd.length + 4),
      cmd,
      int32(cookie.length + 4),
      cookie,
    ])
    const sso = Buffer.concat([int32(headInner.length + 4), headInner, int32(4), int32(4)])
    const enc = Buffer.from(teaEncrypt(sso, Buffer.alloc(16)))
    const frame = Buffer.concat([int32(11), Buffer.from([EncryptType.EncryptEmpty, 0]), int32(4), enc])
    const parsed = parseServicePacket(frame, Buffer.alloc(16))
    expect(parsed).toMatchObject({
      seq: 81160,
      cmd: 'OidbSvcTrpcTcp.0x1092_0',
      retCode: -10122,
      payload: Buffer.alloc(0),
      cookie,
    })
  })

  it('embeds TLV 0x544 in Watch wtlogin.login body and signs non-empty Watch cmds except PhSig/Heartbeat/trans_emp', () => {
    const t544 = Buffer.alloc(54, 0x5a)
    const body = buildWatchLoginBody({
      uin: 10001,
      guid: Buffer.alloc(16, 0x11),
      tgtgtKey: Buffer.alloc(16, 0x22),
      tempPassword: Buffer.alloc(16, 0x33),
      noPicSig: Buffer.alloc(16, 0x44),
      q16: '0123456789abcdef',
      androidId: '1111111111111111',
      tlv544: t544,
      deviceName: 'LuckyLillia-111111',
    })
    const tlvs = tlvUnpack(body.subarray(2))
    expect(tlvs.get(0x544)).toEqual(t544)
    expect(tlvs.get(0x545)?.toString('utf8')).toBe('0123456789abcdef')

    expect(cmdNeedsSign('PhSigLcId.Check', 'watch')).toBe(false)
    expect(cmdNeedsSign('Heartbeat.Alive', 'watch')).toBe(false)
    expect(cmdNeedsSign('wtlogin.trans_emp', 'watch')).toBe(false)
    expect(cmdNeedsSign('wtlogin.login', 'watch')).toBe(true)
    expect(cmdNeedsSign('OidbSvcTrpcTcp.0xfe7_4', 'watch')).toBe(true)
    expect(cmdNeedsSign('OidbSvcTrpcTcp.0xef0_1', 'watch')).toBe(true)
  })
})
