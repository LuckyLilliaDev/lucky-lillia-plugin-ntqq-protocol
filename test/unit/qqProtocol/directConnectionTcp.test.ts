import { createServer, type Socket } from 'node:net'
import { expect, it, vi } from 'vitest'
import { TcpConnection } from '../../../src/qqProtocol/direct-lib/connection'

const target = vi.hoisted(() => ({ port: 0 }))
vi.mock('node:dns/promises', () => ({ lookup: async () => [{ address: '127.0.0.1', family: 4 }] }))
// Exercise real socket data/close ordering without contacting QQ or changing production endpoints.
vi.mock('node:net', async original => {
  const net = await original<typeof import('node:net')>()
  return {
    ...net,
    Socket: class extends net.Socket {
      constructor() {
        super()
        this.connect = (() => super.connect(target.port, '127.0.0.1')) as typeof this.connect
      }
    },
  }
})

it.each(['partial frame', 'oversized frame'])('reconnects the same client after a real TCP peer sends a %s', async failure => {
  let attempts = 0
  const peers = new Set<Socket>()
  const valid = Buffer.from([0, 0, 0, 9, ...Buffer.from('hello')])
  const server = createServer(socket => {
    peers.add(socket)
    socket.on('close', () => peers.delete(socket))
    if (++attempts === 1) {
      const first = failure === 'partial frame' ? valid.subarray(0, 6) : Buffer.alloc(4)
      if (failure === 'oversized frame') first.writeUInt32BE(1147255165)
      socket.end(first)
    } else {
      socket.write(valid)
    }
  })
  const conn = new TcpConnection()
  const errors: Error[] = []
  conn.on('error', error => errors.push(error))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  target.port = (server.address() as { port: number }).port
  try {
    const closed = new Promise<void>(resolve => conn.once('close', resolve))
    await conn.connect()
    await closed
    expect(conn.isConnected).toBe(false)
    const received = new Promise<Buffer>(resolve => conn.once('packet', resolve))
    await conn.connect()
    expect(await received).toEqual(Buffer.from('hello'))
    expect(conn.isConnected).toBe(true)
    expect(errors).toHaveLength(failure === 'oversized frame' ? 1 : 0)
  } finally {
    conn.disconnect()
    for (const peer of peers) peer.destroy()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})
