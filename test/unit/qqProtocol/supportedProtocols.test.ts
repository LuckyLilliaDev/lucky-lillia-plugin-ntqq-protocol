import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ALL_PROTOCOL_IDS,
  fetchSupportedProtocols,
  invalidateSupportedProtocolsCache,
  matchQuaPattern,
  resolveSupportedProtocolsFromQuas,
} from '../../../src/qqProtocol/direct-lib/supportedProtocols'
import { createSupportedProtocolsRoutes } from '../../../src/loginInfoRoutes'
import { createTestApp } from '../../helpers/testApp'

describe('sign server supported protocols', () => {
  beforeEach(() => {
    invalidateSupportedProtocolsCache()
  })

  it('matches QUA glob patterns with ManagerServer semantics', () => {
    expect(matchQuaPattern('V1_LNX_*', 'V1_LNX_NQ_3.2.35_54395_GW_B')).toBe(true)
    expect(matchQuaPattern('V1_LNX_*', 'V1_WIN_NQ_9.9.33_51728_GW_B')).toBe(false)
    expect(matchQuaPattern('V1_???_NQ_*', 'V1_MAC_NQ_7.0.0_52194_GW_B')).toBe(true)
    expect(matchQuaPattern('V1_IPH_SQ_9.3.5_*', 'V1_IPH_SQ_9.3.5_1_APP_A')).toBe(true)
    // Dots are literal, not regex wildcards
    expect(matchQuaPattern('V1_IPH_SQ_9.3.5_*', 'V1_IPH_SQ_9X3X5_1_APP_A')).toBe(false)
    expect(matchQuaPattern('*', 'V1_WAT_SQ_9.0.3_0_IDC_B')).toBe(true)
    expect(matchQuaPattern('   ', 'V1_LNX_NQ_3.2.35_54395_GW_B')).toBe(false)
  })

  it('maps QUA allowlists to pure-protocol IDs in display order', () => {
    expect(resolveSupportedProtocolsFromQuas(['V1_LNX_*', 'V1_WIN_*'])).toEqual(['linux', 'windows'])
    expect(resolveSupportedProtocolsFromQuas(['V1_IPH_*'])).toEqual(['ipad', 'iphone'])
    expect(resolveSupportedProtocolsFromQuas(['V1_HAR_*'])).toEqual(['harmonypad', 'harmony'])
    expect(resolveSupportedProtocolsFromQuas(['V1_MAC_*', 'V1_WAT_*'])).toEqual(['macos', 'watch'])
    expect(resolveSupportedProtocolsFromQuas(['*'])).toEqual([...ALL_PROTOCOL_IDS])
    expect(resolveSupportedProtocolsFromQuas([])).toEqual([])
  })

  it('returns no-token without calling fetch when Auth Token is absent', async () => {
    const fetchImpl = vi.fn()
    const res = await fetchSupportedProtocols({ readToken: () => '', fetchImpl })
    expect(res).toEqual({ protocols: null, quas: null, source: 'no-token' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('queries /api/sign/info, caches results, and respects forceRefresh and cache invalidation', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        permissions: { quas: ['V1_LNX_*', 'V1_MAC_*'] },
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        permissions: { quas: ['V1_LNX_*', 'V1_IPH_*'] },
      }), { status: 200 }))

    const first = await fetchSupportedProtocols({
      readToken: () => 'jwt-token-1',
      baseUrl: 'https://sign.example.test',
      fetchImpl,
    })
    expect(first).toEqual({
      protocols: ['linux', 'macos'],
      quas: ['V1_LNX_*', 'V1_MAC_*'],
      source: 'sign-server',
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl.mock.calls[0][0]).toBe('https://sign.example.test/api/sign/info')

    // Cached hit
    const cached = await fetchSupportedProtocols({
      readToken: () => 'jwt-token-1',
      baseUrl: 'https://sign.example.test',
      fetchImpl,
    })
    expect(cached).toEqual(first)
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    // Force refresh bypasses cache
    const refreshed = await fetchSupportedProtocols({
      forceRefresh: true,
      readToken: () => 'jwt-token-1',
      baseUrl: 'https://sign.example.test',
      fetchImpl,
    })
    expect(refreshed).toEqual({
      protocols: ['linux', 'ipad', 'iphone'],
      quas: ['V1_LNX_*', 'V1_IPH_*'],
      source: 'sign-server',
    })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('distinguishes 401/403 unauthorized from network/5xx errors', async () => {
    const unauth = await fetchSupportedProtocols({
      readToken: () => 'bad-token',
      baseUrl: 'https://sign.example.test',
      fetchImpl: vi.fn().mockResolvedValue(new Response('Unauthorized', { status: 401 })),
    })
    expect(unauth).toEqual({ protocols: null, quas: null, source: 'unauthorized' })

    invalidateSupportedProtocolsCache()
    const err = await fetchSupportedProtocols({
      readToken: () => 'good-token',
      baseUrl: 'https://sign.example.test',
      fetchImpl: vi.fn().mockRejectedValue(new Error('network down')),
    })
    expect(err).toEqual({ protocols: null, quas: null, source: 'error' })
  })

  it('exposes GET /direct/supported-protocols with no-store header', async () => {
    const app = createTestApp(createSupportedProtocolsRoutes())
    const res = await app.request('/direct/supported-protocols')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = await res.json()
    expect(body.success).toBe(true)
    expect(body.data.source).toBe('no-token')
  })
})
