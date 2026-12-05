import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Context } from 'cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Unmock globalVars so we test the real storage resolution and migration logic.
vi.unmock('../../src/support/globalVars')

const { getDbDir, getHostDataDir, getTempDir, initPluginStorage, migrateLegacyProtocolData } = await import('../../src/support/globalVars')
const { decodeSilk, encodeSilk } = await import('../../src/support/utils/audio')
const { uri2local } = await import('../../src/support/utils/file')
const { installFFmpegBridge, tryGetFFmpegAddon } = await import('../../src/support/utils/ffmpeg')
const { collectElementTempFiles, SendElement } = await import('../../src/ntqqapi/entities')
const { default: Core } = await import('../../src/ntqqapi/core')
const { ChatType } = await import('../../src/ntqqapi/types')

describe('plugin-nt-protocol storage', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'ntqq-storage-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('migrates legacy files from data/ root into the plugin host directory without overwriting existing files', () => {
    const legacy = path.join(root, 'data')
    const target = path.join(legacy, 'plugin-data', '@luckylillia-dev+plugin-nt-protocol')
    mkdirSync(path.join(legacy, 'database'), { recursive: true })
    mkdirSync(target, { recursive: true })

    writeFileSync(path.join(legacy, 'auth_token.txt'), 'legacy-token')
    writeFileSync(path.join(legacy, 'machine_guid.bin'), Buffer.alloc(16, 7))
    writeFileSync(path.join(legacy, 'qq-session-10001.json'), '{"uin":"10001"}')
    writeFileSync(path.join(legacy, 'qq-session-10002-macos.json'), '{"uin":"10002"}')
    writeFileSync(path.join(legacy, 'database', '10001.v3.db'), 'db-bytes')
    // Already present in target: must not be overwritten
    writeFileSync(path.join(target, 'auth_token.txt'), 'newer-token')

    const log = { info: vi.fn(), warn: vi.fn() }
    expect(migrateLegacyProtocolData(legacy, target, log)).toBe(true)

    expect(readFileSync(path.join(target, 'auth_token.txt'), 'utf8')).toBe('newer-token')
    expect(existsSync(path.join(legacy, 'auth_token.txt'))).toBe(true)
    expect(readFileSync(path.join(target, 'machine_guid.bin'))).toEqual(Buffer.alloc(16, 7))
    expect(readFileSync(path.join(target, 'qq-session-10001.json'), 'utf8')).toBe('{"uin":"10001"}')
    expect(readFileSync(path.join(target, 'qq-session-10002-macos.json'), 'utf8')).toBe('{"uin":"10002"}')
    expect(readFileSync(path.join(target, 'database', '10001.v3.db'), 'utf8')).toBe('db-bytes')
    expect(existsSync(path.join(legacy, 'machine_guid.bin'))).toBe(false)
    expect(existsSync(path.join(legacy, 'database', '10001.v3.db'))).toBe(false)
  })

  it('resolves host and per-instance temp directories from ctx.storage', async () => {
    const hostDir = path.join(root, 'host-data')
    const instanceDir = path.join(root, 'instance-data')
    const ctx = {
      storage: {
        dir: vi.fn(async (scope?: string) => (scope === 'host' ? hostDir : instanceDir)),
      },
    } as any

    await initPluginStorage(ctx)
    expect(getHostDataDir()).toBe(hostDir)
    expect(getDbDir()).toBe(path.join(hostDir, 'database'))
    expect(getTempDir()).toBe(path.join(instanceDir, 'temp'))
    expect(existsSync(getDbDir())).toBe(true)
    expect(existsSync(getTempDir())).toBe(true)
  })

  it('recreates a missing tempDir before encodeSilk, decodeSilk, and uri2local write files', async () => {
    const hostDir = path.join(root, 'host-data')
    const instanceDir = path.join(root, 'instance-data')
    const inputWav = path.join(root, 'voice.wav')
    writeFileSync(inputWav, Buffer.from('RIFFfakewav'))
    const ffmpeg = {
      silkVersion: () => '1.0.9',
      transcodeAudio: vi.fn(async (_input: string, output: string) => {
        expect(existsSync(path.dirname(output))).toBe(true)
        writeFileSync(output, Buffer.from('\x02#!SILK_V3encoded'))
      }),
      probe: vi.fn(async () => ({ duration: 2.5 })),
    }
    const ctx = {
      storage: {
        dir: vi.fn(async (scope?: string) => (scope === 'host' ? hostDir : instanceDir)),
      },
      get: vi.fn((name: string) => (name === 'ffmpeg' ? ffmpeg : undefined)),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    } as any

    await initPluginStorage(ctx)
    const tempDir = getTempDir()

    rmSync(tempDir, { recursive: true, force: true })
    expect(existsSync(tempDir)).toBe(false)
    const encoded = await encodeSilk(ctx, inputWav)
    expect(encoded.converted).toBe(true)
    expect(path.dirname(encoded.path)).toBe(tempDir)
    expect(existsSync(encoded.path)).toBe(true)

    rmSync(tempDir, { recursive: true, force: true })
    const decodedPath = await decodeSilk(ctx, inputWav, 'mp3')
    expect(path.dirname(decodedPath)).toBe(tempDir)
    expect(existsSync(decodedPath)).toBe(true)

    rmSync(tempDir, { recursive: true, force: true })
    const local = await uri2local(ctx, `base64://${Buffer.from('hello').toString('base64')}`)
    expect(local.success).toBe(true)
    expect(path.dirname(local.path)).toBe(tempDir)
    expect(existsSync(local.path)).toBe(true)
  })

  it('keeps the FFmpeg bridge active while any registered scope remains alive', async () => {
    const ctx = new Context()
    const api = { silkVersion: () => '1.0.9' } as any
    ctx.provide('ffmpeg', api)
    try {
      const primary = await ctx.plugin(scope => { installFFmpegBridge(scope) })
      const secondary = await ctx.plugin(scope => { installFFmpegBridge(scope) })
      expect(tryGetFFmpegAddon()).toBe(api)

      await secondary.dispose()
      expect(tryGetFFmpegAddon()).toBe(api)

      await primary.dispose()
      expect(tryGetFFmpegAddon()).toBeUndefined()
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('automatically cleans up converted SILK and video thumbnail temp files after Core.sendMessage while keeping original user SILK files', async () => {
    const hostDir = path.join(root, 'host-data')
    const instanceDir = path.join(root, 'instance-data')
    const inputWav = path.join(root, 'voice.wav')
    const userSilk = path.join(root, 'already.silk')
    const inputVideo = path.join(root, 'clip.mp4')
    const diyThumb = path.join(root, 'thumb.png')
    writeFileSync(inputWav, Buffer.from('RIFFfakewav'))
    writeFileSync(userSilk, Buffer.from('\x02#!SILK_V3existing'))
    writeFileSync(inputVideo, Buffer.from('fake-mp4-data'))
    writeFileSync(diyThumb, Buffer.from('fake-png-data'))

    const ffmpeg = {
      silkVersion: () => '1.0.9',
      transcodeAudio: vi.fn(async (_input: string, output: string) => {
        writeFileSync(output, Buffer.from('\x02#!SILK_V3converted'))
      }),
      probe: vi.fn(async () => ({ duration: 1.5, width: 640, height: 360, format: 'mp4', size: 13 })),
    }
    const sendMsg = vi.fn(async (peer: any) => ({ chatType: peer.chatType, msgId: 'sent-1' }))
    const ctx = {
      storage: { dir: vi.fn(async (scope?: string) => (scope === 'host' ? hostDir : instanceDir)) },
      get: vi.fn((name: string) => (name === 'ffmpeg' ? ffmpeg : undefined)),
      ntMsgApi: { sendMsg },
      parallel: vi.fn(),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    } as any

    await initPluginStorage(ctx)

    // 1. Converted WAV -> SILK + Video thumb (including nested forward) should be cleaned up after sendMessage
    const pttConverted = await SendElement.ptt(ctx, inputWav)
    const videoEl = await SendElement.video(ctx, inputVideo, diyThumb)
    const nestedPtt = await SendElement.ptt(ctx, inputWav)
    const forwardEl = SendElement.forward([{ senderUin: 1, senderName: 'u', elements: [nestedPtt], msgSeq: 1 }])

    const convertedPath = pttConverted.pttElement.filePath!
    const thumbPath = videoEl.videoElement.thumbPath!
    const nestedPath = nestedPtt.pttElement.filePath!
    expect(existsSync(convertedPath)).toBe(true)
    expect(existsSync(thumbPath)).toBe(true)
    expect(existsSync(nestedPath)).toBe(true)
    expect(Object.keys(pttConverted)).toEqual(['elementType', 'pttElement'])
    expect(collectElementTempFiles([pttConverted, videoEl, forwardEl])).toEqual([convertedPath, thumbPath, nestedPath])

    const core = Object.create(Core.prototype) as InstanceType<typeof Core>
    Object.assign(core, { ctx, messageSentCount: 0 })
    await core.sendMessage(ctx, { chatType: ChatType.C2C, peerUid: 'u_peer', guildId: '' }, [pttConverted, videoEl, forwardEl], [])
    await vi.waitFor(() => {
      expect(existsSync(convertedPath)).toBe(false)
      expect(existsSync(thumbPath)).toBe(false)
      expect(existsSync(nestedPath)).toBe(false)
    })

    // 2. Original local SILK file (converted: false) must NOT be deleted
    const pttDirect = await SendElement.ptt(ctx, userSilk)
    expect(collectElementTempFiles([pttDirect])).toEqual([])
    await core.sendMessage(ctx, { chatType: ChatType.C2C, peerUid: 'u_peer', guildId: '' }, [pttDirect], [])
    expect(existsSync(userSilk)).toBe(true)

    // 3. Temp files are also cleaned up if sendMsg throws
    const pttFail = await SendElement.ptt(ctx, inputWav)
    const failPath = pttFail.pttElement.filePath!
    sendMsg.mockRejectedValueOnce(new Error('network failed'))
    await expect(
      core.sendMessage(ctx, { chatType: ChatType.C2C, peerUid: 'u_peer', guildId: '' }, [pttFail], []),
    ).rejects.toThrow('network failed')
    await vi.waitFor(() => expect(existsSync(failPath)).toBe(false))
  })
})
