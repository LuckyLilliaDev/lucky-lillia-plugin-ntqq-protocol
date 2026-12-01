import { describe, expect, it, vi } from 'vitest'
import {
  compareReleaseVersions, publicationReport, publicationStatus, githubSource,
  validateReleaseRecord, waitForPublication, registry,
} from '../scripts/release.mjs'

const release = {
  name: '@luckylillia-dev/plugin-nt-protocol', version: '1.0.4',
  filename: 'luckylillia-dev-plugin-nt-protocol-1.0.4.tgz', npmTag: 'latest',
  integrity: 'sha512-' + Buffer.alloc(64, 42).toString('base64'),
}
const published = (version = release.version, integrity = release.integrity) => Response.json({
  name: release.name,
  versions: {
    [release.version]: { name: release.name, version: release.version, dist: { integrity: release.integrity } },
    [version]: { name: release.name, version, dist: { integrity } },
  },
  'dist-tags': { [release.npmTag]: version },
})
const status = (code: number) => new Response(null, { status: code })
function clockOptions(request: ReturnType<typeof vi.fn>, timeoutMs = 180_000) {
  let time = 0
  const sleep = vi.fn(async (ms: number) => { time += ms })
  return { request, sleep, now: () => time, timeoutMs, intervalMs: 60_000 }
}

describe('npm publication verification', () => {
  it('generates GitHub source metadata from the exact checked tarball without a second build', () => {
    expect(githubSource(release)).toEqual({ name: release.name, version: release.version,
      github: { tag: 'v1.0.4', asset: release.filename, integrity: release.integrity } })
    expect(() => githubSource({ ...release, integrity: 'invalid' })).toThrow()
  })
  it('allows processing beyond the old 75-second limit and verifies the original digest', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(status(404)).mockResolvedValueOnce(status(404)).mockResolvedValueOnce(status(404))
      .mockImplementation(async () => published())
    const options = clockOptions(request)
    expect(await waitForPublication(release, options)).toEqual({ state: 'verified', tagVersion: '1.0.4' })
    expect(options.sleep).toHaveBeenCalledTimes(3)
    expect(request).toHaveBeenCalledTimes(4)
  })

  it('reports pending availability at the deadline without claiming publication or throwing', async () => {
    const options = clockOptions(vi.fn(async () => status(404)), 120_000)
    const result = await waitForPublication(release, options)
    expect(result.state).toBe('pending')
    expect(options.sleep).toHaveBeenCalledTimes(2)
    const report = publicationReport(release, result, '46258183867')
    expect(report).toContain('not confirmation that it is installable')
    expect(report).toContain('verify_run_id to 46258183867')
    expect(report).toContain('do not republish')
  })

  it('waits for the dist-tag to catch up after the version becomes visible', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(published('1.0.3'))
      .mockImplementation(async () => published())
    const options = clockOptions(request)
    expect((await waitForPublication(release, options)).state).toBe('verified')
    expect(options.sleep).toHaveBeenCalledTimes(1)
  })

  it('does not mistake an existing package document for the requested version', async () => {
    const request = vi.fn(async () => Response.json({ name: release.name, versions: {}, 'dist-tags': { latest: '1.0.3' } }))
    expect(await publicationStatus(release, request)).toEqual({ state: 'pending', reason: '1.0.4 is not public yet' })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('waits when a tag references a version missing from the package document', async () => {
    const data = await published().json()
    data['dist-tags'].latest = '1.0.6'
    expect(await publicationStatus(release, vi.fn(async () => Response.json(data))))
      .toEqual({ state: 'pending', reason: 'latest references missing version 1.0.6' })
  })

  it('checks an older artifact independently of main and allows latest to advance', async () => {
    const request = vi.fn().mockResolvedValueOnce(published('1.0.6', 'a-newer-package'))
    expect(await publicationStatus(release, request)).toEqual({ state: 'verified', tagVersion: '1.0.6' })
    expect(request.mock.calls[0][0]).toBe(registry + encodeURIComponent(release.name))
  })

  it('fails immediately on a version integrity mismatch', async () => {
    const request = vi.fn()
    request.mockResolvedValueOnce(published(release.version, 'sha512-wrong'))
    const options = clockOptions(request)
    await expect(waitForPublication(release, options)).rejects.toThrow('differs from the checked archive')
    expect(options.sleep).not.toHaveBeenCalled()
  })

  it('retries connection errors, throttling and server failures', async () => {
    const request = vi.fn().mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(status(429)).mockResolvedValueOnce(status(503))
      .mockImplementation(async () => published())
    const options = clockOptions(request)
    expect((await waitForPublication(release, options)).state).toBe('verified')
    expect(options.sleep).toHaveBeenCalledTimes(3)
  })

  it('does not disguise a persistent registry outage as pending npm processing', async () => {
    await expect(waitForPublication(release, clockOptions(vi.fn(async () => status(503)), 0)))
      .rejects.toThrow('Could not verify publication')
  })

  it.each([400, 401, 403])('fails on non-retryable registry status %s', async code => {
    const options = clockOptions(vi.fn(async () => status(code)))
    await expect(waitForPublication(release, options)).rejects.toThrow('HTTP ' + code)
    expect(options.sleep).not.toHaveBeenCalled()
  })

  it('rejects a malformed successful response instead of treating it as published', async () => {
    await expect(waitForPublication(release, clockOptions(vi.fn(async () => new Response('not JSON')))))
      .rejects.toThrow()
  })

  it('validates saved metadata before making registry requests', async () => {
    for (const replacement of [
      { name: 'another-package' }, { version: 'v1.0.4' }, { filename: '../release.tgz' },
      { npmTag: 'next' }, { integrity: 'sha512-short' },
    ]) {
      expect(() => validateReleaseRecord({ ...release, ...replacement })).toThrow()
    }
    const request = vi.fn()
    await expect(waitForPublication({ ...release, name: 'wrong' }, clockOptions(request))).rejects.toThrow()
    expect(request).not.toHaveBeenCalled()
  })

  it.each([
    ['1.0.4', '1.0.4', 0], ['1.0.10', '1.0.9', 1], ['1.0.4-beta.2', '1.0.4-beta.10', -1],
    ['1.0.4', '1.0.4-rc.1', 1], ['1.0.4-alpha', '1.0.4-alpha.1', -1],
    ['1.0.4-1', '1.0.4-alpha', -1], ['1.0.4-beta-long.2', '1.0.4-beta-long.1', 1],
  ])('orders release versions %s and %s', (a, b, expected) => {
    expect(compareReleaseVersions(a, b)).toBe(expected)
  })
})
