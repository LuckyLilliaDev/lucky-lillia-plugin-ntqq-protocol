import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadNativeFromRoot } from '../../src/native'
import { bindLoggerFactory } from '../../src/support/logger'

const tempDirs: string[] = []

afterEach(() => {
  bindLoggerFactory(undefined as unknown as any)
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('native load stage timing logs', () => {
  it('logs start and completion with inspect, cacheStage, dlopen, CPU, and RSS metrics', () => {
    const infoLogs: string[] = []
    const warnLogs: string[] = []
    bindLoggerFactory(() => ({
      info: (...args: unknown[]) => infoLogs.push(args.map(String).join(' ')),
      warn: (...args: unknown[]) => warnLogs.push(args.map(String).join(' ')),
      error: () => {},
      debug: () => {},
    }) as any)

    const root = fs.mkdtempSync(path.join(tmpdir(), 'ntqq-timing-test-'))
    const cacheDir = path.join(root, 'cache')
    tempDirs.push(root)

    fs.writeFileSync(path.join(root, 'loader.cjs'), `
      const fs = require('node:fs');
      const path = require('node:path');
      module.exports = {
        inspectBundle() {
          return {
            target: 'win-x64',
            manifest: {
              variant: 'production',
              targets: { 'win-x64': { metadataSha256: 'deadbeef' } },
            },
          };
        },
        copyTarget(_bundle, cacheRoot) {
          const dst = path.join(cacheRoot, 'win-x64-production-deadbeef');
          fs.mkdirSync(dst, { recursive: true });
          return dst;
        },
        loadNative(_root, opts) {
          const dst = path.join(opts.cacheDir, 'win-x64-production-deadbeef');
          fs.mkdirSync(dst, { recursive: true });
          return {
            ping: () => 'lucky-lillia-node v0.1.0 ok',
            getNativeDirectory: () => dst,
            getNativeBuildInfo: () => ({
              package: 'lucky-lillia-node',
              version: '0.1.0',
              variant: 'production',
              target: 'win-x64',
              buildId: '00000000-0000-0000-0000-000000000000',
              nativeQq: true,
            }),
          };
        },
      };
    `)

    loadNativeFromRoot(root, 'production', cacheDir)
    expect(warnLogs).toEqual([])
    expect(infoLogs.some(line => line.includes('[Native] 开始加载原生模块'))).toBe(true)
    const done = infoLogs.find(line => line.includes('[Native] 原生模块加载完成:'))
    expect(done).toBeDefined()
    expect(done).toContain('target=win-x64')
    expect(done).toContain('cache=miss')
    expect(done).toMatch(/inspect=\d+(?:\.\d+)?ms/)
    expect(done).toMatch(/cacheStage=\d+(?:\.\d+)?ms/)
    expect(done).toMatch(/dlopen=\d+(?:\.\d+)?ms/)
    expect(done).toMatch(/cpuUser=\d+(?:\.\d+)?ms/)
    expect(done).toMatch(/cpuSys=\d+(?:\.\d+)?ms/)
    expect(done).toMatch(/rss=\d+(?:\.\d+)?MB/)

    infoLogs.length = 0
    loadNativeFromRoot(root, 'production', cacheDir)
    const cachedDone = infoLogs.find(line => line.includes('[Native] 原生模块加载完成:'))
    expect(cachedDone).toContain('cache=hit')
  })

  it('logs validateAuthToken timing without exposing the token value', async () => {
    const infoLogs: string[] = []
    vi.resetModules()
    vi.doMock('../../src/native', () => ({
      getNativeAddon: () => ({
        validateAuthToken: async () => 'valid',
      }),
    }))
    try {
      const { bindLoggerFactory: bindFreshLogger } = await import('../../src/support/logger')
      bindFreshLogger(() => ({
        info: (...args: unknown[]) => infoLogs.push(args.map(String).join(' ')),
        warn: (...args: unknown[]) => infoLogs.push(args.map(String).join(' ')),
        error: () => {},
        debug: () => {},
      }) as any)
      const { validateAuthToken } = await import('../../src/qqProtocol/direct-lib/sign')
      const secret = 'eyJhbGciOiJIUzI1NiJ9.super-secret-token.sig'
      expect(await validateAuthToken(secret)).toBe('valid')
      expect(infoLogs.some(line => line.includes('[Sign] 开始校验 auth_token'))).toBe(true)
      const timing = infoLogs.find(line => line.includes('[Sign] auth_token 校验耗时:'))
      expect(timing).toBeDefined()
      expect(timing).toContain('outcome=valid')
      expect(timing).toMatch(/addonLoad=\d+(?:\.\d+)?ms/)
      expect(timing).toMatch(/httpVerify=\d+(?:\.\d+)?ms/)
      expect(timing).toMatch(/cpuUser=\d+(?:\.\d+)?ms/)
      for (const line of infoLogs) {
        expect(line).not.toContain(secret)
        expect(line).not.toContain('super-secret-token')
      }
    } finally {
      vi.doUnmock('../../src/native')
      vi.resetModules()
    }
  })
})
