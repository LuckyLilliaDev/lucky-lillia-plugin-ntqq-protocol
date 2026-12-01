import { Socket } from 'node:net'
import { getLogger } from '../../support/logger'
import { lookup } from 'node:dns/promises'
import { EventEmitter } from 'node:events'

export interface ConnectionOptions {
  useIPv6?: boolean
}

const logger = getLogger('qq-conn')

export class TcpConnection extends EventEmitter {
  private socket: Socket | null = null
  private buffer: Buffer = Buffer.alloc(0)
  private connected = false
  private generation = 0
  private cancelConnect?: () => void

  async connect(options: ConnectionOptions = {}): Promise<void> {
    this.disconnect()
    const generation = this.generation
    const host = options.useIPv6 ? 'msfwifiv6.3g.qq.com' : 'msfwifi.3g.qq.com'
    const port = options.useIPv6 ? 14000 : 8080

    const addresses = await lookup(host, { all: true, family: options.useIPv6 ? 6 : 4 })
    if (generation !== this.generation) throw new Error('Connection attempt cancelled')
    if (addresses.length === 0) {
      throw new Error(`DNS resolution failed for ${host}`)
    }

    const addr = addresses[0]

    return new Promise((resolve, reject) => {
      const socket = new Socket()
      this.socket = socket
      this.cancelConnect = () => reject(new Error('Connection closed before connecting'))
      socket.setKeepAlive(true, 30000)

      logger.info(`[QQ Server] Connecting to ${addr.address}:${port} (${host})...`)

      socket.on('connect', () => {
        if (this.socket !== socket) return
        this.connected = true
        this.cancelConnect = undefined
        logger.info(`[QQ Server] Connected to ${addr.address}:${port}`)
        this.emit('connected')
        resolve()
      })

      socket.on('data', (chunk: Buffer) => {
        if (this.socket !== socket || !this.connected) return
        this.buffer = Buffer.concat([this.buffer, chunk])
        this.emit('rawdata', chunk)
        this.processFrames(socket)
      })

      socket.on('error', (err) => {
        if (this.socket !== socket) return
        reject(err)
        this.disconnect()
        this.emit('error', err)
      })

      socket.on('close', () => {
        if (this.socket === socket) this.disconnect()
      })

      socket.connect(port, addr.address)
    })
  }

  private processFrames(socket: Socket): void {
    while (this.socket === socket && this.connected && this.buffer.length >= 4) {
      const frameLen = this.buffer.readUInt32BE(0)
      if (frameLen < 4 || frameLen > 64 * 1024 * 1024) {
        // Discard the invalid header before reporting it; an error handler can immediately reconnect.
        this.disconnect()
        this.emit('error', new Error(`Invalid frame length: ${frameLen}`))
        return
      }
      if (this.buffer.length < frameLen) break

      const frame = this.buffer.subarray(4, frameLen)
      this.buffer = this.buffer.subarray(frameLen)
      this.emit('packet', Buffer.from(frame))
    }
  }

  send(data: Buffer): void {
    if (!this.socket || !this.connected) {
      throw new Error('Not connected')
    }
    this.emit('send', data)
    this.socket.write(data)
  }

  disconnect(): void {
    const socket = this.socket
    this.generation++
    this.socket = null
    this.buffer = Buffer.alloc(0)
    this.connected = false
    const cancel = this.cancelConnect
    this.cancelConnect = undefined
    cancel?.()
    // Retired sockets may still emit data/error/close. Their handlers must not touch the next connection.
    socket?.destroy()
    if (socket) this.emit('close')
  }

  get isConnected(): boolean {
    return this.connected
  }
}
