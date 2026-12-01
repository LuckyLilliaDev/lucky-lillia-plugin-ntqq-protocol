import { EventEmitter } from 'node:events'
import { lookup } from 'node:dns/promises'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TcpConnection } from '../../../src/qqProtocol/direct-lib/connection'

const sockets = vi.hoisted(() => [] as (EventEmitter & { destroy: ReturnType<typeof vi.fn>; write: ReturnType<typeof vi.fn> })[])
vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }))
vi.mock('node:net', () => ({
  Socket: class extends EventEmitter {
    setKeepAlive = vi.fn()
    connect = vi.fn()
    destroy = vi.fn()
    write = vi.fn()
    constructor() { super(); sockets.push(this) }
  },
}))
vi.mock('../../../src/support/logger', () => ({ getLogger: () => ({ info: vi.fn() }) }))

function framed(body: string): Buffer {
  const payload = Buffer.from(body)
  const header = Buffer.alloc(4)
  header.writeUInt32BE(payload.length + 4)
  return Buffer.concat([header, payload])
}

async function connect(conn: TcpConnection) {
  const pending = conn.connect()
  await Promise.resolve()
  const socket = sockets.at(-1)!
  socket.emit('connect')
  await pending
  return socket
}

beforeEach(() => {
  sockets.length = 0
  vi.mocked(lookup).mockResolvedValue([{ address: '127.0.0.1', family: 4 }] as never)
})

describe('TCP frame recovery (#879)', () => {
  it('assembles split headers and bodies, including multiple frames in one chunk', async () => {
    const conn = new TcpConnection()
    const packets: Buffer[] = []
    conn.on('packet', data => packets.push(data))
    const socket = await connect(conn)
    const first = framed('first')
    socket.emit('data', first.subarray(0, 2))
    socket.emit('data', first.subarray(2, 6))
    expect(packets).toEqual([])
    socket.emit('data', Buffer.concat([first.subarray(6), framed('second')]))
    expect(packets.map(p => p.toString())).toEqual(['first', 'second'])
    conn.disconnect()
  })

  it.each(['disconnect', 'close', 'replace'] as const)('discards a partial frame on %s and ignores retired socket events', async action => {
    const conn = new TcpConnection()
    const packet = vi.fn()
    const error = vi.fn()
    const closed = vi.fn()
    conn.on('packet', packet).on('error', error).on('close', closed)
    const old = await connect(conn)
    old.emit('data', framed('incomplete').subarray(0, 6))
    if (action === 'disconnect') conn.disconnect()
    if (action === 'close') old.emit('close')
    const current = await connect(conn)
    expect(closed).toHaveBeenCalledTimes(1)
    old.emit('data', Buffer.alloc(4, 0xff))
    old.emit('error', new Error('late error'))
    old.emit('close')
    old.emit('connect')
    expect(conn.isConnected).toBe(true)
    expect(closed).toHaveBeenCalledTimes(1)
    current.emit('data', framed('recovered'))
    expect(packet).toHaveBeenCalledExactlyOnceWith(Buffer.from('recovered'))
    expect(error).not.toHaveBeenCalled()
    conn.disconnect()
  })

  it.each([0, 1, 2, 3, 64 * 1024 * 1024 + 1, 1147255165])('rejects frame length %i once and recovers on the same instance', async length => {
    const conn = new TcpConnection()
    const error = vi.fn()
    const packet = vi.fn()
    conn.on('error', error).on('packet', packet)
    const old = await connect(conn)
    const header = Buffer.alloc(4)
    header.writeUInt32BE(length)
    old.emit('data', header)
    expect(error).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: `Invalid frame length: ${length}` }))
    expect(old.destroy).toHaveBeenCalledTimes(1)
    expect(conn.isConnected).toBe(false)
    const current = await connect(conn)
    current.emit('data', framed('valid'))
    expect(packet).toHaveBeenCalledExactlyOnceWith(Buffer.from('valid'))
    expect(error).toHaveBeenCalledTimes(1)
    conn.disconnect()
  })

  it('stops processing coalesced frames when a packet handler disconnects', async () => {
    const conn = new TcpConnection()
    const packet = vi.fn(() => conn.disconnect())
    conn.on('packet', packet)
    const socket = await connect(conn)
    socket.emit('data', Buffer.concat([framed('first'), framed('discard')]))
    expect(packet).toHaveBeenCalledTimes(1)
  })

  it('settles a connection attempt closed before connect instead of leaving it pending', async () => {
    const conn = new TcpConnection()
    const pending = conn.connect()
    const rejection = expect(pending).rejects.toThrow('before connecting')
    await Promise.resolve()
    sockets[0].emit('close')
    await rejection
    expect(conn.isConnected).toBe(false)
    await connect(conn)
    expect(conn.isConnected).toBe(true)
    conn.disconnect()
  })

  it('does not create a socket after a cancelled DNS lookup completes', async () => {
    let resolve!: (value: never) => void
    vi.mocked(lookup).mockImplementationOnce(() => new Promise(done => { resolve = done }) as never)
    const conn = new TcpConnection()
    const pending = conn.connect()
    const rejection = expect(pending).rejects.toThrow('cancelled')
    conn.disconnect()
    const current = await connect(conn)
    resolve([{ address: '127.0.0.2', family: 4 }] as never)
    await rejection
    expect(sockets).toHaveLength(1)
    conn.send(Buffer.from('ok'))
    expect(current.write).toHaveBeenCalledWith(Buffer.from('ok'))
    conn.disconnect()
  })
})
