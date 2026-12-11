import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { getTempDir } from '../support/globalVars'
import { getLogger } from '../support/logger'
import {
  ADDON_NATIVE_QQ_UNSUPPORTED_MESSAGE,
  ANDROID_NATIVE_QQ_UNSUPPORTED_MESSAGE,
  isDevMode,
  isNativeQQPlatformSupported,
} from '../support/utils/environment'
import type { NativeSign } from './sign-types'
import type { NativeQQ } from '../../native/production'

const logger = getLogger('native')

export type { NativeQQ } from '../../native/production'
export interface NativeBuildInfo {
  package: string
  version: string
  variant: string
  target: string
  buildId: string
  /** Whether this native build includes NativeQQ desktop bridge support (`false` on Android/pure-protocol). */
  nativeQq?: boolean
}

export interface NativeAddon extends NativeSign {
  /** Present on desktop builds with NativeQQ; omitted on Android / pure-protocol builds. */
  NativeQQ?: new () => NativeQQ
  getNativeDirectory(): string
  getNativeBuildInfo(): NativeBuildInfo
}

const requireNative = createRequire(import.meta.url)
let addon: NativeAddon | undefined

/** Returns a clear user-facing reason when NativeQQ bridge is unavailable on this platform or native build. */
export function getNativeQQUnsupportedReason(
  loadedAddon: Pick<NativeAddon, 'NativeQQ'> & Partial<Pick<NativeAddon, 'getNativeBuildInfo'>> | undefined = addon,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (!isNativeQQPlatformSupported(platform)) return ANDROID_NATIVE_QQ_UNSUPPORTED_MESSAGE
  if (loadedAddon) {
    const buildInfo = typeof loadedAddon.getNativeBuildInfo === 'function' ? loadedAddon.getNativeBuildInfo() : undefined
    if (buildInfo?.nativeQq === false || typeof loadedAddon.NativeQQ !== 'function') {
      return ADDON_NATIVE_QQ_UNSUPPORTED_MESSAGE
    }
  }
  return undefined
}

/** Non-throwing check of host OS and already-loaded addon (if any) for NativeQQ bridge support. */
export function isNativeQQSupported(
  loadedAddon: Pick<NativeAddon, 'NativeQQ'> & Partial<Pick<NativeAddon, 'getNativeBuildInfo'>> | undefined = addon,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return !getNativeQQUnsupportedReason(loadedAddon, platform)
}

/** Resolves the native extraction cache dir, avoiding non-writable `/tmp` on Android when TMPDIR is unset. */
export function defaultNativeCacheDir(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const base = platform === 'android' && !(env.TMPDIR || env.TMP || env.TEMP)
    ? getTempDir()
    : tmpdir()
  return path.join(base, 'lucky-lillia-node')
}

const roundMs = (ms: number) => Math.round(ms * 10) / 10
const roundMB = (bytes: number) => Math.round((bytes / 1048576) * 10) / 10

export function isNativeAddonLoaded(): boolean {
  return addon !== undefined
}

/** Loads and verifies a native bundle from a resolved root; pure-protocol bundles (no NativeQQ) are accepted. */
export function loadNativeFromRoot(
  root: string,
  variant: 'development' | 'production',
  cacheDir: string = defaultNativeCacheDir(),
  nativeDir: string | undefined = process.env.LLBOT_NATIVE_DIR,
): NativeAddon {
  const startedAt = performance.now()
  const cpuStart = process.cpuUsage()
  const rssStart = process.memoryUsage().rss
  logger.info(
    `[Native] 开始加载原生模块 (variant=${variant}, root=${root}, cacheDir=${nativeDir ? `external:${nativeDir}` : cacheDir})`,
  )

  try {
    const loader = requireNative(path.join(root, 'loader.cjs'))
    const tInspect0 = performance.now()
    const inspected = nativeDir
      ? loader.inspectBundle(root, { nativeDir })
      : loader.inspectBundle(root)
    const inspectMs = roundMs(performance.now() - tInspect0)
    if (inspected.manifest.variant !== variant) throw new Error('Native bundle authorization variant mismatch')

    const metadataHash: string | undefined = inspected?.target
      ? inspected?.manifest?.targets?.[inspected.target]?.metadataSha256
      : undefined
    const cacheStatus = nativeDir
      ? 'external'
      : metadataHash
        ? (existsSync(path.join(cacheDir, `${inspected.target}-${variant}-${metadataHash}`)) ? 'hit' : 'miss')
        : 'unknown'

    let cacheStageMs = 0
    let dlopenMs = 0
    let pingMs = 0
    let stageReported = false
    const tLoad0 = performance.now()
    const loaded = loader.loadNative(root, {
      cacheDir,
      ...(nativeDir ? { nativeDir } : {}),
      bundle: inspected,
      onStage(stage: string, ms: number) {
        stageReported = true
        if (stage === 'cacheStage') cacheStageMs = roundMs(ms)
        else if (stage === 'dlopen') dlopenMs = roundMs(ms)
        else if (stage === 'ping') pingMs = roundMs(ms)
      },
    }) as NativeAddon
    if (!stageReported) {
      dlopenMs = roundMs(performance.now() - tLoad0)
    }

    const totalMs = roundMs(performance.now() - startedAt)
    const cpu = process.cpuUsage(cpuStart)
    const rssNow = process.memoryUsage().rss
    const rssDelta = roundMB(rssNow - rssStart)
    const info = typeof loaded.getNativeBuildInfo === 'function' ? loaded.getNativeBuildInfo() : undefined
    const resolvedDir = typeof loaded.getNativeDirectory === 'function' ? loaded.getNativeDirectory() : root
    logger.info(
      `[Native] 原生模块加载完成: target=${info?.target ?? inspected?.target ?? 'unknown'} variant=${variant} cache=${cacheStatus} ` +
      `total=${totalMs}ms (inspect=${inspectMs}ms, cacheStage=${cacheStageMs}ms, dlopen=${dlopenMs}ms, ping=${pingMs}ms, ` +
      `cpuUser=${roundMs(cpu.user / 1000)}ms, cpuSys=${roundMs(cpu.system / 1000)}ms, ` +
      `rss=${roundMB(rssNow)}MB, rssDelta=${rssDelta >= 0 ? '+' : ''}${rssDelta}MB) dir=${resolvedDir}`,
    )
    return loaded
  } catch (error) {
    const totalMs = roundMs(performance.now() - startedAt)
    const cpu = process.cpuUsage(cpuStart)
    logger.warn(
      `[Native] 原生模块加载失败: total=${totalMs}ms (cpuUser=${roundMs(cpu.user / 1000)}ms, cpuSys=${roundMs(cpu.system / 1000)}ms) err=${(error as Error).message}`,
    )
    throw error
  }
}

/** One verified addon per host. Copy the entire target so Windows upgrades keep the sidecar paired. */
export function getNativeAddon(): NativeAddon {
  if (addon) return addon
  const variant = isDevMode() ? 'development' : 'production'
  const here = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [path.join(here, '../native', variant), path.join(here, '../../native', variant)]
  const bundledRoot = candidates.find(dir => existsSync(path.join(dir, 'loader.cjs')))
  if (!bundledRoot) throw new Error(`缺少 NTQQ 插件的 ${variant} 原生包；请重新安装插件，源码开发时在 LuckyLillia.node 执行 sync:plugin 后重新构建插件。查找位置：${candidates.join(', ')}`)
  const pluginRoot = path.resolve(bundledRoot, '../..')
  const selectorPath = path.join(pluginRoot, 'native/platform.cjs')
  delete requireNative.cache[selectorPath]
  const selector = requireNative(selectorPath)
  // Development authorization artifacts must never fall back to a production npm package.
  const root = variant === 'development' ? bundledRoot : selector.resolveNativeRoot(pluginRoot, bundledRoot)
  addon = loadNativeFromRoot(root, variant)
  return addon
}
