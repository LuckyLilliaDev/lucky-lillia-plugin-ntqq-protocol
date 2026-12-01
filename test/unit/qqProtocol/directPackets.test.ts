import { deflateSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { parseServicePacket, EncryptType } from '../../../src/qqProtocol/direct-lib/packet'
import { teaEncrypt } from '../../../src/qqProtocol/direct-lib/tea'
import { DirectProtocolClient } from '../../../src/qqProtocol/direct-lib/client'

vi.mock('../../../src/qqProtocol/direct-lib/machineGuid', () => ({ loadMachineGuidSync: () => Buffer.alloc(16, 0x11) }))

const key = Buffer.alloc(16, 0x12)
function int32(n: number) { const b = Buffer.alloc(4); b.writeInt32BE(n); return b }
function response(payload = Buffer.from('hello'), encryption = EncryptType.NoEncrypt) {
  const head = Buffer.concat([int32(23), int32(7), int32(0), int32(4), int32(7), Buffer.from('cmd')])
  const body = Buffer.concat([head, int32(payload.length + 4), payload])
  return Buffer.concat([int32(12), Buffer.from([encryption, 0]), int32(4),
    encryption === EncryptType.NoEncrypt ? body : Buffer.from(teaEncrypt(body, encryption === EncryptType.EncryptEmpty ? Buffer.alloc(16) : key))])
}

describe('incoming service packet bounds (#879)', () => {
  it.each([EncryptType.NoEncrypt, EncryptType.EncryptD2Key, EncryptType.EncryptEmpty])('accepts a valid response with encryption %i', encryption => {
    expect(parseServicePacket(response(Buffer.from('hello'), encryption), key)).toMatchObject({ seq: 7, cmd: 'cmd', payload: Buffer.from('hello'), retCode: 0 })
  })

  it('preserves compressed payload support', () => {
    expect(parseServicePacket(response(deflateSync(Buffer.from('compressed'))), key)?.payload).toEqual(Buffer.from('compressed'))
  })

  it('rejects every truncated prefix of a valid response without throwing', () => {
    const packet = response()
    for (let size = 0; size < packet.length; size++) {
      expect(parseServicePacket(packet.subarray(0, size), key), `prefix ${size}`).toBeNull()
    }
  })

  it.each([
    ['uin', 6], ['head', 10], ['extra message', 22], ['command', 26], ['body', 33],
  ] as const)('rejects invalid %s lengths', (_field, offset) => {
    for (const value of [-1, 0, 1, 3, 0x7fffffff]) {
      const packet = response()
      packet.writeInt32BE(value, offset)
      expect(parseServicePacket(packet, key), `length ${value}`).toBeNull()
    }
  })

  it('rejects fields extending past the SSO head even if body bytes remain', () => {
    for (const offset of [22, 26]) {
      const packet = response(Buffer.alloc(100))
      packet.writeInt32BE(30, offset)
      expect(parseServicePacket(packet, key)).toBeNull()
    }
  })

  it('rejects a head too short for sequence and return code', () => {
    for (let length = 4; length < 20; length++) {
      const packet = response()
      packet.writeInt32BE(length, 10)
      expect(parseServicePacket(packet, key)).toBeNull()
    }
  })

  it('rejects unknown encryption and broken ciphertext', () => {
    const packet = response()
    packet[4] = 3
    expect(parseServicePacket(packet, key)).toBeNull()
    const encrypted = response(Buffer.from('hello'), EncryptType.EncryptD2Key)
    expect(parseServicePacket(encrypted.subarray(0, encrypted.length - 1), key)).toBeNull()
  })

  it('reports a bad packet through the client error event and still accepts the following packet', () => {
    const client = new DirectProtocolClient()
    const error = vi.fn()
    const push = vi.fn()
    client.on('error', error).on('push', push)
    const conn = (client as unknown as { conn: { emit(event: string, data: Buffer): void } }).conn
    expect(() => conn.emit('packet', Buffer.alloc(2))).not.toThrow()
    expect(error).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'Failed to parse incoming packet' }))
    conn.emit('packet', response())
    expect(push).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cmd: 'cmd', payload: Buffer.from('hello') }))
  })
})
