import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { registry } from '../scripts/release.mjs'
import { verifyDownload } from '../scripts/verify-cnb-release.mjs'

const archive = Buffer.from('checked CI package')
const release = {
  name: '@luckylillia-dev/plugin-nt-protocol', version: '1.1.0',
  filename: 'luckylillia-dev-plugin-nt-protocol-1.1.0.tgz', npmTag: 'latest',
  integrity: 'sha512-' + createHash('sha512').update(archive).digest('base64'),
}
const tarball = registry + '@luckylillia-dev/plugin-nt-protocol/-/plugin-nt-protocol-1.1.0.tgz'
const metadata = (url = tarball) => Response.json({ name: release.name, versions: {
  [release.version]: { name: release.name, version: release.version, dist: { integrity: release.integrity, tarball: url } },
} })

describe('CNB public package verification', () => {
  it('downloads anonymously and verifies the bytes of the tested artifact', async () => {
    const request = vi.fn().mockResolvedValueOnce(metadata()).mockResolvedValueOnce(new Response(archive))
    await verifyDownload(release, request)
    expect(request.mock.calls[0][0]).toBe(registry + encodeURIComponent(release.name))
    expect(request.mock.calls[1][0]).toBe(tarball)
    for (const [, options] of request.mock.calls) expect(new Headers(options.headers).has('authorization')).toBe(false)
  })

  it('rejects different download bytes even if metadata claims the correct integrity', async () => {
    const request = vi.fn().mockResolvedValueOnce(metadata()).mockResolvedValueOnce(new Response('wrong archive'))
    await expect(verifyDownload(release, request)).rejects.toThrow('download differs')
  })

  it.each([401, 403, 404, 503])('does not accept an unavailable download (%s)', async status => {
    const request = vi.fn().mockResolvedValueOnce(metadata()).mockResolvedValueOnce(new Response(null, { status }))
    await expect(verifyDownload(release, request)).rejects.toThrow('not publicly downloadable')
  })

  it.each(['http://npm.cnb.cool/package.tgz', 'https://user:password@npm.cnb.cool/package.tgz'])
    ('rejects an unsafe public URL %s before downloading', async url => {
      const request = vi.fn().mockResolvedValueOnce(metadata(url))
      await expect(verifyDownload(release, request)).rejects.toThrow()
      expect(request).toHaveBeenCalledTimes(1)
    })
})
