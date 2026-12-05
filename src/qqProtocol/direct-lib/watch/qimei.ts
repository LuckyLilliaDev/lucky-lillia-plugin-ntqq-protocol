import { createHash, randomInt } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { getHostDataDir } from '../../../support/globalVars'
import { getLogger } from '../../../support/logger'
import { getNativeAddon } from '../../../native'

const logger = getLogger('watch-device')

export interface WatchQimei {
  q16: string
  q36: string
}

export interface WatchDeviceInfo {
  guidHex: string
  deviceName: string
  qimei16: string
  qimei36: string
  /** Persisted decimal u64 nanosecond creation timestamp for stable ('1','a') device_blob. */
  deviceBlobClockNs: string
}

interface WatchDeviceFile {
  guid: string
  deviceName: string
  qimei16: string
  qimei36: string
  deviceBlobClockNs: string
}

const deviceCache = new Map<string, WatchDeviceInfo>()
const inflight = new Map<string, Promise<WatchDeviceInfo>>()

function fallbackWatchQimei(guid: Buffer): WatchQimei {
  const h = (salt: string) => createHash('sha256').update(guid).update(salt).digest('hex')
  return {
    q16: h('qimei16').slice(0, 16),
    q36: h('qimei36').slice(0, 36),
  }
}

export function defaultWatchDeviceName(guid: Buffer): string {
  const env = process.env.LLBOT_DEV_NAME?.trim()
  if (env) return env
  return `LuckyLillia-${guid.subarray(0, 3).toString('hex')}`
}

function makeFreshBlobClockNs(): string {
  const ms = BigInt(Date.now())
  const sub = BigInt(randomInt(1, 999_999))
  return (ms * 1_000_000n + sub).toString()
}

function deviceFilePath(): string {
  return join(getHostDataDir(), 'watch_device.json')
}

/** Synchronously return the last loaded Watch device info if available. */
export function getCachedWatchDevice(guidHex?: string): WatchDeviceInfo | null {
  if (guidHex) {
    const exact = deviceCache.get(guidHex.toLowerCase())
    if (exact) return exact
  }
  const first = deviceCache.values().next()
  return first.done ? null : first.value
}

/** Synchronous QIMEI lookup (returns persisted online QIMEI once loaded, else deterministic fallback). */
export function getWatchQimei(guid: Buffer): WatchQimei {
  const cached = getCachedWatchDevice(guid.toString('hex'))
  if (cached && (cached.qimei16 || cached.qimei36)) {
    return { q16: cached.qimei16, q36: cached.qimei36 }
  }
  return fallbackWatchQimei(guid)
}

/**
 * Load or initialize persistent Watch device identity (`watch_device.json`), register real
 * QIMEI (`q16`/`q36`) via native `.node` (`getWatchQimei`) on first run, and synchronize
 * `deviceBlobClockNs` into native state so `device_blob` stays stable across restarts.
 */
export async function loadWatchDevice(
  guid: Buffer,
  opts: { registerOnline?: boolean; filePath?: string } = {},
): Promise<WatchDeviceInfo> {
  const guidHex = guid.toString('hex').toLowerCase()
  const hit = deviceCache.get(guidHex)
  if (hit) return hit
  const pending = inflight.get(guidHex)
  if (pending) return pending

  const job = loadOrInitWatchDevice(guid, guidHex, opts)
    .then((dev) => {
      deviceCache.set(guidHex, dev)
      return dev
    })
    .finally(() => {
      inflight.delete(guidHex)
    })
  inflight.set(guidHex, job)
  return job
}

async function loadOrInitWatchDevice(
  guid: Buffer,
  guidHex: string,
  opts: { registerOnline?: boolean; filePath?: string },
): Promise<WatchDeviceInfo> {
  const file = opts.filePath ?? deviceFilePath()
  const registerOnline = opts.registerOnline ?? true

  let parsed: Partial<WatchDeviceFile> = {}
  try {
    const raw = await fs.readFile(file, 'utf-8')
    parsed = JSON.parse(raw) as Partial<WatchDeviceFile>
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn(`[WatchDevice] failed to read ${file}, regenerating: ${(e as Error).message}`)
    }
  }

  let dirty = false
  if (parsed.guid?.toLowerCase() !== guidHex) {
    parsed.guid = guidHex
    parsed.qimei16 = ''
    parsed.qimei36 = ''
    parsed.deviceBlobClockNs = ''
    dirty = true
  }
  if (!parsed.deviceName || parsed.deviceName.startsWith('WatchQQ ')) {
    parsed.deviceName = defaultWatchDeviceName(guid)
    dirty = true
  }
  if (!parsed.deviceBlobClockNs || !/^\d+$/.test(parsed.deviceBlobClockNs)) {
    parsed.deviceBlobClockNs = makeFreshBlobClockNs()
    dirty = true
  }

  let proxy: ReturnType<typeof getNativeAddon> | null = null
  try {
    proxy = getNativeAddon()
  } catch {
    proxy = null
  }

  if (proxy && typeof proxy.setWatchDeviceState === 'function') {
    try {
      proxy.setWatchDeviceState({ deviceBlobClockNs: parsed.deviceBlobClockNs })
    } catch (e) {
      logger.warn(`[WatchDevice] setWatchDeviceState failed: ${(e as Error).message}`)
    }
  }

  const needQimei = (!parsed.qimei16 || !parsed.qimei36) && registerOnline
  if (needQimei && proxy && typeof proxy.getWatchQimei === 'function') {
    try {
      const res = await proxy.getWatchQimei({
        guidHex,
        model: parsed.deviceName,
      })
      if (res.qimei16 || res.qimei36) {
        parsed.qimei16 = res.qimei16
        parsed.qimei36 = res.qimei36
        dirty = true
        logger.info(`[WatchDevice] Watch QIMEI registered: q16=${res.qimei16} q36=${res.qimei36}`)
      }
    } catch (e) {
      logger.warn(`[WatchDevice] Watch QIMEI registration failed (using fallback): ${(e as Error).message}`)
    }
  }

  const fb = fallbackWatchQimei(guid)
  const out: WatchDeviceInfo = {
    guidHex,
    deviceName: parsed.deviceName,
    qimei16: parsed.qimei16 || fb.q16,
    qimei36: parsed.qimei36 || fb.q36,
    deviceBlobClockNs: parsed.deviceBlobClockNs,
  }

  if (dirty) {
    try {
      const toSave: WatchDeviceFile = {
        guid: out.guidHex,
        deviceName: out.deviceName,
        qimei16: parsed.qimei16 || '',
        qimei36: parsed.qimei36 || '',
        deviceBlobClockNs: out.deviceBlobClockNs,
      }
      await fs.mkdir(getHostDataDir(), { recursive: true }).catch(() => {})
      await fs.writeFile(file, JSON.stringify(toSave, null, 2), 'utf-8')
    } catch (e) {
      logger.warn(`[WatchDevice] failed to persist ${file}: ${(e as Error).message}`)
    }
  }

  return out
}

export function clearWatchDeviceCache(): void {
  deviceCache.clear()
  inflight.clear()
}
