import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { childPackageManifest } from '../../scripts/platform-packages.mjs'
import {
  ADDON_NATIVE_QQ_UNSUPPORTED_MESSAGE,
  ANDROID_NATIVE_QQ_UNSUPPORTED_MESSAGE,
  isNativeQQPlatformSupported,
} from '../../src/support/utils/environment'
import { defaultNativeCacheDir, getNativeQQUnsupportedReason, isNativeQQSupported, loadNativeFromRoot } from '../../src/native'
import { getTempDir } from '../../src/support/globalVars'
import { createNTProtocolSchema } from '../../src/settings'
import { detectQQPath } from '../../src/qqPath'

const require = createRequire(import.meta.url)
const {
  KNOWN_TARGETS,
  allPlatformTargets,
  platformKey,
  platformPackages,
  resolveNativeRoot,
} = require('../../native/platform.cjs')

const rootPkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
const scratchDirs: string[] = []

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makeScratch(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  scratchDirs.push(dir)
  return dir
}

describe('android-arm64 native platform selection', () => {
  it('detects android-arm64 without Linux libc probing and matches the LuckyLillia.node target contract', () => {
    expect(platformKey({ platform: 'android', arch: 'arm64' })).toBe('android-arm64')
    expect(KNOWN_TARGETS['android-arm64']).toEqual({
      triple: 'aarch64-linux-android',
      platform: 'android',
      arch: 'arm64',
      sidecar: null,
      sidecarOptional: true,
      nativeQq: false,
    })
  })

  it('resolves @luckylillia-dev/plugin-nt-protocol-android-arm64 with os=android, cpu=arm64 and no libc', () => {
    const all = allPlatformTargets(rootPkg)
    expect(all['android-arm64']).toEqual({
      package: '@luckylillia-dev/plugin-nt-protocol-android-arm64',
      directory: 'android-arm64',
      os: ['android'],
      cpu: ['arm64'],
      nativeQq: false,
    })

    const withAndroidPkg = {
      ...rootPkg,
      optionalDependencies: {
        ...rootPkg.optionalDependencies,
        '@luckylillia-dev/plugin-nt-protocol-android-arm64': rootPkg.version,
      },
    }
    const packages = platformPackages(withAndroidPkg)
    expect(packages['android-arm64']).toEqual({
      package: '@luckylillia-dev/plugin-nt-protocol-android-arm64',
      directory: 'android-arm64',
    })
    expect(Object.keys(packages)).toContain('win32-x64')
    expect(Object.keys(packages)).toContain('linux-x64-glibc')
    expect(Object.keys(packages)).toContain('darwin-arm64')

    const manifest = childPackageManifest(withAndroidPkg, 'android-arm64', packages['android-arm64'])
    expect(manifest.name).toBe('@luckylillia-dev/plugin-nt-protocol-android-arm64')
    expect(manifest.os).toEqual(['android'])
    expect(manifest.cpu).toEqual(['arm64'])
    expect(manifest.libc).toBeUndefined()
  })

  it('resolves bundled android-arm64 artifacts directly and installed optionalDependency packages cleanly', () => {
    const pluginRoot = makeScratch('ntqq-android-platform-')
    const bundledRoot = path.join(pluginRoot, 'native', 'production')
    mkdirSync(path.join(bundledRoot, 'android-arm64'), { recursive: true })
    writeFileSync(path.join(pluginRoot, 'package.json'), JSON.stringify({
      name: '@luckylillia-dev/plugin-nt-protocol',
      version: '1.1.6',
      optionalDependencies: {},
    }))
    writeFileSync(path.join(bundledRoot, 'android-arm64', 'build.json'), JSON.stringify({ nativeQq: false }))

    // Bundled checkout / APK-bundled native root works even before optionalDependencies declares android-arm64.
    expect(resolveNativeRoot(pluginRoot, bundledRoot, { platform: 'android', arch: 'arm64' })).toBe(bundledRoot)

    // Installed optionalDependency resolves to <pkg>/native when bundled artifacts are absent.
    const installedRoot = makeScratch('ntqq-android-installed-')
    const emptyBundled = path.join(installedRoot, 'native', 'production')
    mkdirSync(emptyBundled, { recursive: true })
    writeFileSync(path.join(installedRoot, 'package.json'), JSON.stringify({
      name: '@luckylillia-dev/plugin-nt-protocol',
      version: '1.1.6',
      optionalDependencies: {
        '@luckylillia-dev/plugin-nt-protocol-android-arm64': '1.1.6',
      },
    }))
    const androidPkgRoot = path.join(installedRoot, 'node_modules', '@luckylillia-dev', 'plugin-nt-protocol-android-arm64')
    mkdirSync(path.join(androidPkgRoot, 'native'), { recursive: true })
    writeFileSync(path.join(androidPkgRoot, 'package.json'), JSON.stringify({
      name: '@luckylillia-dev/plugin-nt-protocol-android-arm64',
      version: '1.1.6',
      os: ['android'],
      cpu: ['arm64'],
    }))
    expect(resolveNativeRoot(installedRoot, emptyBundled, { platform: 'android', arch: 'arm64' }))
      .toBe(path.join(androidPkgRoot, 'native'))

    // Version mismatch on the installed Android platform package is rejected.
    writeFileSync(path.join(androidPkgRoot, 'package.json'), JSON.stringify({
      name: '@luckylillia-dev/plugin-nt-protocol-android-arm64',
      version: '0.0.1',
    }))
    expect(() => resolveNativeRoot(installedRoot, emptyBundled, { platform: 'android', arch: 'arm64' }))
      .toThrow(/缺少或不匹配的原生平台包 @luckylillia-dev\/plugin-nt-protocol-android-arm64@1\.1\.6/)
  })
})

describe('Android pure-protocol & missing NativeQQ guards', () => {
  it('disables NativeQQ platform support on android while keeping desktop platforms enabled', () => {
    expect(isNativeQQPlatformSupported('android')).toBe(false)
    for (const desktop of ['win32', 'linux', 'darwin'] as const) {
      expect(isNativeQQPlatformSupported(desktop)).toBe(true)
    }
  })

  it('reports clear Chinese reasons on Android and for pure-protocol addons without NativeQQ', () => {
    expect(getNativeQQUnsupportedReason(undefined, 'android')).toBe(ANDROID_NATIVE_QQ_UNSUPPORTED_MESSAGE)
    expect(isNativeQQSupported(undefined, 'android')).toBe(false)

    expect(getNativeQQUnsupportedReason({ NativeQQ: undefined }, 'linux')).toBe(ADDON_NATIVE_QQ_UNSUPPORTED_MESSAGE)
    expect(isNativeQQSupported({ NativeQQ: undefined }, 'linux')).toBe(false)

    const pureProtocolBuildInfo = {
      package: 'lucky-lillia-node',
      version: '0.1.0',
      variant: 'production',
      target: 'android-arm64',
      buildId: '00000000-0000-0000-0000-000000000000',
      nativeQq: false,
    }
    expect(getNativeQQUnsupportedReason({ NativeQQ: class {} as never, getNativeBuildInfo: () => pureProtocolBuildInfo }, 'linux'))
      .toBe(ADDON_NATIVE_QQ_UNSUPPORTED_MESSAGE)

    const desktopBuildInfo = { ...pureProtocolBuildInfo, target: 'win-x64', nativeQq: true }
    expect(getNativeQQUnsupportedReason({ NativeQQ: class {} as never, getNativeBuildInfo: () => desktopBuildInfo }, 'win32'))
      .toBeUndefined()
    expect(isNativeQQSupported({ NativeQQ: class {} as never, getNativeBuildInfo: () => desktopBuildInfo }, 'win32'))
      .toBe(true)
  })

  it('hides nativeQQ settings section on android while leaving desktop settings visible', () => {
    const androidSchema = createNTProtocolSchema('android')
    const androidDict = (androidSchema as unknown as { dict: Record<string, { meta: { hidden?: boolean } }> }).dict
    expect(androidDict.nativeQQ.meta.hidden).toBe(true)
    expect(androidSchema({}).mode).toBe('direct')
    expect(androidSchema({ mode: 'native' }).mode).toBe('native')

    const desktopSchema = createNTProtocolSchema('win32')
    const desktopDict = (desktopSchema as unknown as { dict: Record<string, { meta: { hidden?: boolean } }> }).dict
    expect(desktopDict.nativeQQ.meta.hidden).not.toBe(true)
  })

  it('loads a pure-protocol native bundle without NativeQQ export cleanly and forwards LLBOT_NATIVE_DIR', () => {
    const bundleRoot = makeScratch('ntqq-pure-addon-')
    writeFileSync(path.join(bundleRoot, 'loader.cjs'), `
      'use strict'
      let inspectedNativeDir
      let loadedNativeDir
      module.exports = {
        inspectBundle(_root, opts) {
          inspectedNativeDir = opts && opts.nativeDir
          return { manifest: { variant: 'production' } }
        },
        loadNative(_root, opts) {
          loadedNativeDir = opts && opts.nativeDir
          return {
            ping: () => 'lucky-lillia-node v0.1.0 ok',
            init: async () => {},
            getNativeDirectory: () => loadedNativeDir || ${JSON.stringify(bundleRoot)},
            getNativeBuildInfo: () => ({
              package: 'lucky-lillia-node',
              version: '0.1.0',
              variant: 'production',
              target: 'android-arm64',
              buildId: '00000000-0000-0000-0000-000000000000',
              nativeQq: false,
            }),
            __inspectedNativeDir: inspectedNativeDir,
            __loadedNativeDir: loadedNativeDir,
          }
        },
      }
    `)
    const loaded = loadNativeFromRoot(bundleRoot, 'production', path.join(bundleRoot, 'cache'), '/data/app/lib/arm64') as ReturnType<typeof loadNativeFromRoot> & {
      __inspectedNativeDir?: string
      __loadedNativeDir?: string
    }
    expect(loaded.ping()).toBe('lucky-lillia-node v0.1.0 ok')
    expect(loaded.NativeQQ).toBeUndefined()
    expect(loaded.getNativeBuildInfo().nativeQq).toBe(false)
    expect(loaded.__inspectedNativeDir).toBe('/data/app/lib/arm64')
    expect(loaded.__loadedNativeDir).toBe('/data/app/lib/arm64')
    expect(loaded.getNativeDirectory()).toBe('/data/app/lib/arm64')
    expect(getNativeQQUnsupportedReason(loaded, 'android')).toBe(ANDROID_NATIVE_QQ_UNSUPPORTED_MESSAGE)
    expect(getNativeQQUnsupportedReason(loaded, 'linux')).toBe(ADDON_NATIVE_QQ_UNSUPPORTED_MESSAGE)
  })

  it('falls back to plugin temp dir for native cache on android when TMPDIR is unset', () => {
    expect(defaultNativeCacheDir('android', {})).toBe(path.join(getTempDir(), 'lucky-lillia-node'))
    expect(defaultNativeCacheDir('android', { TMPDIR: '/data/local/tmp' })).toBe(path.join(tmpdir(), 'lucky-lillia-node'))
    expect(defaultNativeCacheDir('win32', {})).toBe(path.join(tmpdir(), 'lucky-lillia-node'))
  })

  it('returns undefined for detectQQPath on android', async () => {
    expect(await detectQQPath('android', async () => [], () => true)).toBeUndefined()
  })
})
