import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { publicationReport, registry, validateReleaseRecord, waitForPublication } from './release.mjs'

// No credentials: a successful upload must also be installable by ordinary Bot users.
export async function verifyDownload(release, request = fetch) {
  validateReleaseRecord(release)
  const metadata = await request(registry + encodeURIComponent(release.name),
    { signal: AbortSignal.timeout(30_000), headers: { 'cache-control': 'no-cache' } })
  assert.equal(metadata.status, 200, 'CNB package metadata is not publicly available')
  const data = await metadata.json()
  assert.equal(data.name, release.name)
  const pkg = data.versions?.[release.version]
  assert(pkg, 'CNB package version is not publicly available')
  assert.equal(pkg.name, release.name)
  assert.equal(pkg.version, release.version)
  assert.equal(pkg.dist?.integrity, release.integrity, 'CNB package differs from the checked archive')
  const url = new URL(pkg.dist.tarball)
  assert.equal(url.protocol, 'https:', 'CNB package download must use HTTPS')
  assert.equal(url.username + url.password, '', 'Public package URL must not contain credentials')
  const response = await request(url.href, { signal: AbortSignal.timeout(120_000) })
  assert.equal(response.status, 200, 'CNB package is not publicly downloadable')
  assert(response.body, 'CNB package download has no body')
  const hash = createHash('sha512')
  for await (const chunk of response.body) hash.update(chunk)
  assert.equal('sha512-' + hash.digest('base64'), release.integrity, 'CNB download differs from the checked archive')
}

async function main() {
  assert(process.argv[2], 'Pass the directory containing release.json')
  const release = validateReleaseRecord(JSON.parse(readFileSync(path.join(process.argv[2], 'release.json'), 'utf8')))
  const result = await waitForPublication(release, {
    onProgress: status => console.log(`[CNB verification] ${status.state}: ${status.reason || release.version}`),
  })
  if (result.state !== 'verified') {
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      publicationReport(release, result, process.env.SOURCE_RELEASE_RUN_ID))
    throw new Error('CNB upload has not passed public verification. Use verify_run_id to recheck; do not republish.')
  }
  await verifyDownload(release)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    publicationReport(release, result) + '\nCNB anonymous tarball download also matches the checked SHA-512.\n')
  console.log(`Verified CNB public installation: ${release.name}@${release.version}`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
