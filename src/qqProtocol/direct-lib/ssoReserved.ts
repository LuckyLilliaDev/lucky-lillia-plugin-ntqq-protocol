import type { SignResult } from './sign'
import type { ReserveVariant } from './profiles/types'

const HEX_CHARS = '0123456789abcdef'

function randomHex(len: number): string {
  let result = ''
  for (let i = 0; i < len; i++) {
    result += HEX_CHARS[Math.floor(Math.random() * 16)]
  }
  return result
}

// version: NT / watch '01', macOS '00'。flags: wtlogin.* '01', 其它命令 '00' (真机 Linux 3.2.28)
export function generateTraceParent(version: string = '01', flags: string = '01'): string {
  return `${version}-${randomHex(32)}-${randomHex(16)}-${flags}`
}

function encodeVarint(value: number): Buffer {
  const bytes: number[] = []
  while (value > 0x7f) {
    bytes.push((value & 0x7f) | 0x80)
    value >>>= 7
  }
  bytes.push(value & 0x7f)
  return Buffer.from(bytes)
}

function encodeTag(fieldNumber: number, wireType: number): Buffer {
  return encodeVarint((fieldNumber << 3) | wireType)
}

function encodeLengthDelimited(fieldNumber: number, data: Buffer): Buffer {
  const tag = encodeTag(fieldNumber, 2)
  const len = encodeVarint(data.length)
  return Buffer.concat([tag, len, data])
}

function encodeString(fieldNumber: number, value: string): Buffer {
  return encodeLengthDelimited(fieldNumber, Buffer.from(value, 'utf-8'))
}

function encodeVarintField(fieldNumber: number, value: number): Buffer {
  return Buffer.concat([encodeTag(fieldNumber, 0), encodeVarint(value)])
}

// SecInfo (field 24): { 1=SecSign, 2=SecDeviceToken, 3=SecExtra }, 只编码非空的
function encodeSecInfo(signResult: SignResult): Buffer {
  const secParts: Buffer[] = []
  if (signResult.sign.length > 0) secParts.push(encodeLengthDelimited(1, signResult.sign))
  if (signResult.token.length > 0) secParts.push(encodeLengthDelimited(2, signResult.token))
  if (signResult.extra.length > 0) secParts.push(encodeLengthDelimited(3, signResult.extra))
  return encodeLengthDelimited(24, Buffer.concat(secParts))
}

// Windows NT reserve (真机逐字段), 升序 12/13/15/16/23/24/26: f12=guid(32hex) f13=`6a 01 00` (wire-type 2, 不是 varint)
// f15=TraceParent(00-前缀) f16=uid f23={1:"client_conn_seq",2:ts} f24=SecInfo(签名命令才有) f26=`d0 01 65`(=101)。
// 只给 Windows 用, Linux 见 buildLinuxReservedField
export function buildSsoReservedField(
  uid?: string,
  signResult?: SignResult | null,
  guidHex?: string,
): Buffer {
  const parts: Buffer[] = []
  if (guidHex) parts.push(encodeString(12, guidHex))
  parts.push(encodeLengthDelimited(13, Buffer.from([0x00])))
  parts.push(encodeString(15, generateTraceParent('00')))
  if (uid) parts.push(encodeString(16, uid))
  const ccs = Buffer.concat([
    encodeString(1, 'client_conn_seq'),
    encodeString(2, Math.floor(Date.now() / 1000).toString()),
  ])
  parts.push(encodeLengthDelimited(23, ccs))
  if (signResult) parts.push(encodeSecInfo(signResult))
  parts.push(encodeVarintField(26, 101))
  return Buffer.concat(parts)
}

// Linux NT reserve (真机 3.2.28 D2Key 解密抓包, 见 docs/Linux/o3-traffic-live-capture.md):
//   f13+f15 (TraceParent) 除 o3 (trpc.o3.*) 外都带; f16 (uid) 登录后都带, ESK 除外; f24 (SecInfo) 要签名的命令才有。
//   trans_emp/login [12,13,15,23,24,26] | ESK [12,23,24,26] | SA·SsoReport [12,16,23,24,26] | SsoInfoSync·多数Oidb [12,13,15,16,23,26]
export function buildLinuxReservedField(
  uid?: string,
  signResult?: SignResult | null,
  guidHex?: string,
  isWtlogin = false,
  isEsk = false,
  isO3 = false,
): Buffer {
  const parts: Buffer[] = []
  if (guidHex) parts.push(encodeString(12, guidHex))
  if (!isO3) {
    parts.push(encodeLengthDelimited(13, Buffer.from([0x00])))
    parts.push(encodeString(15, generateTraceParent('00', isWtlogin ? '01' : '00')))
  }
  // 真机 ESK 不带 uid, 哪怕 login 已经返回了 uid
  if (uid && !isEsk) parts.push(encodeString(16, uid))
  const ccs = Buffer.concat([
    encodeString(1, 'client_conn_seq'),
    encodeString(2, Math.floor(Date.now() / 1000).toString()),
  ])
  parts.push(encodeLengthDelimited(23, ccs))
  if (signResult) parts.push(encodeSecInfo(signResult))
  parts.push(encodeVarintField(26, 101))
  return Buffer.concat(parts)
}

// macOS reserve (真机 trans_emp 逐字段):
//   f9=1 f12=guid f14=1 f15=TraceParent(00-前缀) [f16=uid] f18=0 f19=1 f20=1 f21=2
//   f23={1:"client_conn_seq",2:ts} f24=SecInfo f26=100 f28=3 f34=1
export function buildMacosReservedField(guidHex: string, uid?: string, signResult?: SignResult | null): Buffer {
  const parts: Buffer[] = []
  parts.push(encodeVarintField(9, 1))
  parts.push(encodeString(12, guidHex))
  parts.push(encodeVarintField(14, 1))
  parts.push(encodeString(15, generateTraceParent('00')))
  if (uid) parts.push(encodeString(16, uid))
  parts.push(encodeVarintField(18, 0))
  parts.push(encodeVarintField(19, 1))
  parts.push(encodeVarintField(20, 1))
  parts.push(encodeVarintField(21, 2))
  const ccs = Buffer.concat([
    encodeString(1, 'client_conn_seq'),
    encodeString(2, Math.floor(Date.now() / 1000).toString()),
  ])
  parts.push(encodeLengthDelimited(23, ccs))
  if (signResult) parts.push(encodeSecInfo(signResult))
  parts.push(encodeVarintField(26, 100))
  parts.push(encodeVarintField(28, 3))
  parts.push(encodeVarintField(34, 1))
  return Buffer.concat(parts)
}

const WATCH_JAVA_SERVLET_OIDBS_F21_2 = new Set([
  'OidbSvcTrpcTcp.0x1092_0',
  'OidbSvcTrpcTcp.0x1093_0',
  'OidbSvcTrpcTcp.0x496_0',
  'OidbSvcTrpcTcp.0x6d6_2',
  'OidbSvcTrpcTcp.0x902e_1',
  'OidbSvcTrpcTcp.0x9140_1',
])

const WATCH_NT_EXACT_CMDS_F21_34 = new Set([
  'ConfigurationService.ReqGetConfig',
  'Faceroam.OpReq',
  'IncreaseURLSvr.QQHeadUrlReq',
])

// Watch 9.0.5 `SSOReserveField.f21` (`message_type` bitmask from `msf.core.t` `0x376FF8` & `0x378710`):
//   34 (32 | 2): QQNT Kernel commands (telemetry f15 + NT kernel flag)
//    2:          Java-servlet OIDB commands (telemetry f15 only)
//    0:          MSF / wtlogin / O3 / Heartbeat / ConfigPush / ConfigDistributionSvr (no f15)
export function watchReserveMessageType(cmd: string): number {
  if (cmd.startsWith('trpc.group_pro.configdistribution.ConfigDistributionSvr.')) return 0
  if (WATCH_JAVA_SERVLET_OIDBS_F21_2.has(cmd) || cmd.startsWith('OidbSvcTrpcTcp.0x9067_')) return 2
  if (
    cmd.startsWith('trpc.msg.')
    || cmd.startsWith('trpc.qq_new_tech.')
    || cmd.startsWith('trpc.login.')
    || cmd.startsWith('trpc.group_pro.')
    || cmd.startsWith('OidbSvcTrpcTcp.')
    || cmd.startsWith('MessageSvc.')
    || WATCH_NT_EXACT_CMDS_F21_34.has(cmd)
  ) {
    return 34
  }
  return 0
}

// Watch 9.0.5 reserve (aligned with live Watch QQ 9.0.5 passive captures & poc-watch-qq):
//   f9=1 f11=2052 f14=0 [(f21&2)!=0: f15=TraceParent(00-..-00)] [f16=uid]
//   f19=1 f20=3 f21=(34|2|0) f23={1:"client_conn_seq",2:connTs} [f24=SecInfo] f26=100
//   Omits f12 (QIMEI36 is never sent in real Watch 9.0.5 SSOReserveField).
export function buildWatchReservedField(
  uid?: string,
  signResult?: SignResult | null,
  _qimei36: string = '',
  cmd: string = '',
  connTs: number = Math.floor(Date.now() / 1000),
): Buffer {
  const f21 = watchReserveMessageType(cmd)
  const parts: Buffer[] = [
    encodeVarintField(9, 1),
    encodeVarintField(11, 2052),
    encodeVarintField(14, 0),
  ]
  if ((f21 & 2) !== 0) {
    parts.push(encodeString(15, generateTraceParent('00', '00')))
  }
  if (uid) parts.push(encodeString(16, uid))
  parts.push(encodeVarintField(19, 1))
  parts.push(encodeVarintField(20, 3))
  parts.push(encodeVarintField(21, f21))
  const ccs = Buffer.concat([
    encodeString(1, 'client_conn_seq'),
    encodeString(2, String(connTs)),
  ])
  parts.push(encodeLengthDelimited(23, ccs))
  if (signResult) parts.push(encodeSecInfo(signResult))
  parts.push(encodeVarintField(26, 100))
  return Buffer.concat(parts)
}

// QQNT Kernel business commands on mobile clients (iOS / HarmonyOS) need bit 5 (0x20 = 32) in SSOReserveField.f21
// so OIDB/TRPC gateways (e.g. 0xfd4_1 IncPull, 0x12b3_0 FetchPins) return NT UID schemas instead of legacy UIN varints.
function isMobileNtKernelCmd(cmd: string): boolean {
  return (
    cmd.startsWith('OidbSvcTrpcTcp.')
    || cmd.startsWith('trpc.msg.')
    || cmd.startsWith('trpc.qq_new_tech.')
    || cmd.startsWith('trpc.group_pro.')
    || cmd.startsWith('MessageSvc.')
  )
}

// iOS 9.3.5 reserve (LuckyLillia.Sign/src/iOS/PoC/src/frame.rs):
//   f9=1 [f12=qimei36||guid] [!login&&!o3: f14=1] [!o3: f15=TraceParent(00-..-01)] [!o3&&uid: f16=uid]
//   f18=0 f19=1 f20=3 f21=(isO3 ? 0 : ntKernel ? 34 : 2) f23={1:"client_conn_seq",2:connTs} [f24=SecInfo] f26=100 f28=3 f34=1
export function buildIosReservedField(
  cmd: string,
  qimeiOrGuid: string,
  uid?: string,
  connTs: number = Math.floor(Date.now() / 1000),
  signResult?: SignResult | null,
): Buffer {
  const isO3 = cmd.startsWith('trpc.o3.')
  const loginFamily = cmd.includes('login.ecdh') || cmd.includes('ecdh_access')
  const parts: Buffer[] = [encodeVarintField(9, 1)]
  if (qimeiOrGuid) parts.push(encodeString(12, qimeiOrGuid))
  if (!loginFamily && !isO3) parts.push(encodeVarintField(14, 1))
  if (!isO3) parts.push(encodeString(15, generateTraceParent('00', '01')))
  if (!isO3 && uid) parts.push(encodeString(16, uid))
  parts.push(encodeVarintField(18, 0))
  parts.push(encodeVarintField(19, 1))
  parts.push(encodeVarintField(20, 3))
  const msgType = isO3 ? 0 : (isMobileNtKernelCmd(cmd) ? 34 : 2)
  parts.push(encodeVarintField(21, msgType))
  const ccs = Buffer.concat([
    encodeString(1, 'client_conn_seq'),
    encodeString(2, String(connTs)),
  ])
  parts.push(encodeLengthDelimited(23, ccs))
  if (signResult) parts.push(encodeSecInfo(signResult))
  parts.push(encodeVarintField(26, 100))
  parts.push(encodeVarintField(28, 3))
  parts.push(encodeVarintField(34, 1))
  return Buffer.concat(parts)
}

// HarmonyOS 9.2.71 reserve (LuckyLillia.Sign/src/Harmony/PoC/src/frame.rs, libmsf_kit.so sub_3C31B8):
//   同 iOS, 但 f12 仅发真实注册的 qimei36 (不回落 guid), 且 f21 按 isO3 / sign / NT kernel cmd 设置 bit5(32) 与 bit1(2): 0/2/32/34
export function buildHarmonyReservedField(
  cmd: string,
  qimei36: string,
  uid?: string,
  connTs: number = Math.floor(Date.now() / 1000),
  signResult?: SignResult | null,
): Buffer {
  const isO3 = cmd.startsWith('trpc.o3.')
  const loginFamily = cmd.includes('login.ecdh') || cmd.includes('ecdh_access')
  const parts: Buffer[] = [encodeVarintField(9, 1)]
  if (qimei36) parts.push(encodeString(12, qimei36))
  if (!loginFamily && !isO3) parts.push(encodeVarintField(14, 1))
  if (!isO3) parts.push(encodeString(15, generateTraceParent('00', '01')))
  if (!isO3 && uid) parts.push(encodeString(16, uid))
  parts.push(encodeVarintField(18, 0))
  parts.push(encodeVarintField(19, 1))
  parts.push(encodeVarintField(20, 3))
  const msgType = isO3 ? (signResult ? 32 : 0) : (signResult || isMobileNtKernelCmd(cmd) ? 34 : 2)
  parts.push(encodeVarintField(21, msgType))
  const ccs = Buffer.concat([
    encodeString(1, 'client_conn_seq'),
    encodeString(2, String(connTs)),
  ])
  parts.push(encodeLengthDelimited(23, ccs))
  if (signResult) parts.push(encodeSecInfo(signResult))
  parts.push(encodeVarintField(26, 100))
  parts.push(encodeVarintField(28, 3))
  parts.push(encodeVarintField(34, 1))
  return Buffer.concat(parts)
}

export function buildReservedFieldForVariant(
  variant: ReserveVariant,
  uid?: string,
  signResult?: SignResult | null,
  opts: { guidHex?: string; qimei36?: string; cmd?: string; connTs?: number } = {},
): Buffer {
  switch (variant) {
    case 'ios':
      return buildIosReservedField(opts.cmd ?? '', opts.qimei36 || opts.guidHex || '', uid, opts.connTs, signResult)
    case 'harmony':
      return buildHarmonyReservedField(opts.cmd ?? '', opts.qimei36 ?? '', uid, opts.connTs, signResult)
    case 'macos':
      return buildMacosReservedField(opts.guidHex ?? '', uid, signResult)
    case 'watch':
      return buildWatchReservedField(uid, signResult, opts.qimei36 ?? '', opts.cmd ?? '', opts.connTs)
    case 'linux': {
      const cmd = opts.cmd ?? ''
      // PushResp has no TraceParent either, like o3 cmds (checked against a real capture)
      const noTraceParent = cmd.includes('.o3.') || cmd === 'ConfigPushSvc.PushResp'
      return buildLinuxReservedField(
        uid,
        signResult,
        opts.guidHex,
        cmd.startsWith('wtlogin.'),
        cmd.includes('SsoEstablishShareKey'),
        noTraceParent,
      )
    }
    case 'nt':
    default:
      return buildSsoReservedField(uid, signResult, opts.guidHex)
  }
}
