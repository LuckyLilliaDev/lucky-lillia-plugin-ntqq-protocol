import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { validateReleaseRecord } from './release.mjs'

const release = validateReleaseRecord(JSON.parse(await readFile(path.join(process.argv[2], 'release.json'), 'utf8')))
const repository = process.env.RELEASE_REPOSITORY
assert.equal(repository, 'LuckyLilliaDev/lucky-lillia-plugin-ntqq-protocol')
const url = `https://github.com/${repository}/releases/download/v${release.version}/${encodeURIComponent(release.filename)}`
const response = await fetch(url, { signal: AbortSignal.timeout(120_000) })
assert.equal(response.status, 200, 'GitHub release asset is not publicly downloadable')
const hash = createHash('sha512')
for await (const chunk of response.body) hash.update(chunk)
assert.equal('sha512-' + hash.digest('base64'), release.integrity, 'GitHub asset differs from the checked build')
console.log(`Verified public GitHub asset ${release.name}@${release.version}`)
