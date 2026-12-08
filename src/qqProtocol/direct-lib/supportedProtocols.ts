import { createHash } from 'node:crypto'
import { authTokenUtil } from '../../support/authToken'
import { getCdn, getSignApiBaseUrl, isDevMode, type ProtocolId } from '../../support/utils/environment'
import { PROFILES } from './profiles'

export const ALL_PROTOCOL_IDS: readonly ProtocolId[] = [
  'linux',
  'macos',
  'windows',
  'watch',
  'ipad',
  'iphone',
  'harmonypad',
  'harmony',
]

export type SupportedProtocolsSource = 'sign-server' | 'no-token' | 'unauthorized' | 'error'

export interface SupportedProtocolsResult {
  /** Allowed pure-protocol IDs matched from the sign server's QUA allowlist, or null when unavailable. */
  protocols: ProtocolId[] | null
  /** Raw QUA allowlist patterns returned by `GET /api/sign/info`, or null when unavailable. */
  quas: string[] | null
  source: SupportedProtocolsSource
}

export interface FetchSupportedProtocolsOptions {
  forceRefresh?: boolean
  fetchImpl?: typeof fetch
  readToken?: () => string
  baseUrl?: string
  timeoutMs?: number
}

const CACHE_TTL_MS = 60_000
const ERROR_CACHE_TTL_MS = 10_000
const DEFAULT_TIMEOUT_MS = 5_000

interface CacheEntry {
  key: string
  expiresAt: number
  result: SupportedProtocolsResult
}

let cached: CacheEntry | null = null

export function invalidateSupportedProtocolsCache(): void {
  cached = null
}

/**
 * Matches a QUA string against a ManagerServer glob pattern (`*` = any chars, `?` = single char, case-sensitive).
 * Mirrors `LuckyLillia.ManagerServer/crates/manager-server/src/sign_router.rs::glob_to_regex`.
 */
export function matchQuaPattern(pattern: string, qua: string): boolean {
  const trimmed = pattern.trim()
  if (!trimmed) return false
  let regexSrc = '^'
  for (const ch of trimmed) {
    if (ch === '*') regexSrc += '.*'
    else if (ch === '?') regexSrc += '.'
    else regexSrc += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }
  regexSrc += '$'
  return new RegExp(regexSrc).test(qua)
}

/** Filters known pure-protocol IDs to those whose profile `qua` matches at least one server-allowed pattern. */
export function resolveSupportedProtocolsFromQuas(quas: readonly string[]): ProtocolId[] {
  const patterns = quas.map(q => q.trim()).filter(Boolean)
  if (patterns.length === 0) return []
  return ALL_PROTOCOL_IDS.filter((id) => {
    const qua = PROFILES[id]?.qua
    return !!qua && patterns.some(pat => matchQuaPattern(pat, qua))
  })
}

function extractQuas(payload: unknown): string[] | null {
  if (!payload || typeof payload !== 'object') return null
  const record = payload as Record<string, unknown>
  const perms = record.permissions as Record<string, unknown> | undefined
  const raw = perms?.quas ?? record.supported_quas ?? record.quas
  if (!Array.isArray(raw)) return null
  return raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
}

function defaultReadToken(): string {
  return authTokenUtil.reload() || (process.env.AUTH_TOKEN || '').trim()
}

function cacheKeyOf(baseUrl: string, token: string): string {
  const tokenHash = createHash('sha256').update(token).digest('hex')
  return `${baseUrl}\0${tokenHash}`
}

/**
 * Queries `GET /api/sign/info` on the configured sign server to discover which QUA patterns the current
 * Auth Token is allowed to sign, and maps them to pure-protocol IDs for the WebUI selector.
 * Never throws; returns `protocols: null` on missing/invalid token or network errors so callers can fall back.
 */
export async function fetchSupportedProtocols(
  opts: FetchSupportedProtocolsOptions = {},
): Promise<SupportedProtocolsResult> {
  const token = (opts.readToken ?? defaultReadToken)().trim()
  if (!token) {
    return { protocols: null, quas: null, source: 'no-token' }
  }

  const baseUrl = (opts.baseUrl ?? getSignApiBaseUrl(getCdn(), isDevMode())).replace(/\/+$/, '')
  const key = cacheKeyOf(baseUrl, token)
  const now = Date.now()
  if (!opts.forceRefresh && cached && cached.key === key && cached.expiresAt > now) {
    return cached.result
  }

  const fetchFn = opts.fetchImpl ?? fetch
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  let result: SupportedProtocolsResult
  let ttl = CACHE_TTL_MS

  try {
    const response = await fetchFn(`${baseUrl}/api/sign/info`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(timeoutMs),
    })

    if (response.status === 401 || response.status === 403) {
      result = { protocols: null, quas: null, source: 'unauthorized' }
    } else if (!response.ok) {
      result = { protocols: null, quas: null, source: 'error' }
      ttl = ERROR_CACHE_TTL_MS
    } else {
      const payload = await response.json().catch(() => null)
      const quas = extractQuas(payload)
      if (quas === null) {
        result = { protocols: null, quas: null, source: 'error' }
        ttl = ERROR_CACHE_TTL_MS
      } else {
        result = {
          protocols: resolveSupportedProtocolsFromQuas(quas),
          quas,
          source: 'sign-server',
        }
      }
    }
  } catch {
    result = { protocols: null, quas: null, source: 'error' }
    ttl = ERROR_CACHE_TTL_MS
  }

  cached = { key, expiresAt: Date.now() + ttl, result }
  return result
}
