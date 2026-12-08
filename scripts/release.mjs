import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { platformPackages, verifyPlatforms } from './platform-packages.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repository = 'LuckyLilliaDev/lucky-lillia-plugin-ntqq-protocol'
const name = '@luckylillia-dev/plugin-nt-protocol'
export const registry = 'https://npm.cnb.cool/luckylillia/i/-/packages/'
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?$/
const targets = ['win-x64', 'darwin-x64', 'darwin-arm64', 'linux-x64-glibc',
  'linux-arm64-glibc', 'linux-x64-musl', 'linux-arm64-musl', 'android-arm64']

export function validatePlatformTargets(pkg) {
  const actualTargets = Object.values(platformPackages(pkg)).map(target => target.directory).sort()
  assert.deepEqual(actualTargets, [...targets].sort())
  return actualTargets
}
const json = file => JSON.parse(readFileSync(file, 'utf8'))
const checksum = file => 'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64')

export function githubSource(release) {
  validateReleaseRecord(release)
  return { name: release.name, version: release.version,
    github: { tag: 'v' + release.version, asset: release.filename, integrity: release.integrity } }
}

export function validatePackage(pkg) {
  assert.equal(pkg.name, name)
  assert.match(pkg.version, versionPattern, 'Use an npm release version without build metadata')
  assert.equal(pkg.repository?.type, 'git')
  assert.equal(pkg.repository?.url, 'git+https://github.com/' + repository + '.git')
  assert.equal(pkg.publishConfig?.registry, registry)
  assert.equal(pkg.publishConfig?.access, 'public')
  assert.notEqual(pkg.private, true)
  return pkg.version.includes('-') ? 'next' : 'latest'
}

export function validateMetadata(pkg, lock, versionSource, env) {
  const tag = validatePackage(pkg)
  assert.equal(lock.name, pkg.name)
  assert.equal(lock.version, pkg.version)
  assert.equal(lock.packages?.['']?.name, pkg.name)
  assert.equal(lock.packages?.['']?.version, pkg.version)
  assert.equal(versionSource.match(/export const version = ['"]([^'"]+)['"]/u)?.[1], pkg.version,
    'src/version.ts must match package.json')
  assert.equal(env.GITHUB_REPOSITORY, repository)
  if (env.GITHUB_EVENT_NAME === 'workflow_dispatch') {
    assert.equal(env.GITHUB_REF, 'refs/heads/main', 'Manual runs are only allowed from main')
  } else {
    assert.equal(env.GITHUB_EVENT_NAME, 'push')
    assert.equal(env.GITHUB_REF, 'refs/tags/v' + pkg.version, 'Tag must match package.json')
  }
  return tag
}

function inspectTarball(file, pkg, pack) {
  assert.equal(checksum(file), pack.integrity, 'Package archive integrity mismatch')
  const files = execFileSync('tar', ['-tzf', file], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    .trim().split(/\r?\n/).filter(Boolean)
  for (const entry of files) {
    assert.ok(entry.startsWith('package/') && !entry.includes('\\')
      && !entry.split('/').includes('..'), 'Unsafe archive path: ' + entry)
  }
  assert.deepEqual(files.filter(file => !file.endsWith('/')).map(file => file.slice(8)).sort(),
    pack.files.map(file => file.path).sort(), 'Archive files differ from npm pack manifest')
  const directory = mkdtempSync(path.join(tmpdir(), 'ntqq-release-'))
  try {
    execFileSync('tar', ['-xzf', file, '-C', directory])
    const packedRoot = path.join(directory, 'package')
    const packedPackage = json(path.join(packedRoot, 'package.json'))
    assert.deepEqual(packedPackage, pkg, 'Packed package metadata differs from source')
    const required = new Set(['package.json', 'README.md', 'LICENSE', 'lib/onebot-actions.json',
      'lib/client/module.js', 'lib/client/style.css', pkg.main, pkg.llbot.webui,
      ...(typeof pkg.llbot?.icon === 'string' && pkg.llbot.icon.includes('/') ? [pkg.llbot.icon] : [])])
    const addExports = entry => {
      if (typeof entry === 'string') required.add(entry)
      else for (const value of Object.values(entry)) addExports(value)
    }
    addExports(pkg.exports)
    for (const relative of required) {
      const normalized = relative.replace(/^\.\//, '')
      assert.ok(pack.files.some(file => file.path === normalized && file.size > 0), 'Missing package file: ' + normalized)
    }
    for (const entry of pack.files) {
      assert.ok(['package.json', 'README.md', 'LICENSE'].includes(entry.path)
        || entry.path.startsWith('lib/') || entry.path.startsWith('assets/') || entry.path.startsWith('native/production/') || entry.path === 'native/platform.cjs',
      'Unexpected published file: ' + entry.path)
    }
    validatePlatformTargets(pkg)
    const nativeFiles = ['native/platform.cjs', 'native/production/loader.cjs', 'native/production/targets.cjs', 'native/production/index.d.ts']
    assert.deepEqual(pack.files.filter(file => file.path.startsWith('native/')).map(file => file.path).sort(), nativeFiles.sort())
    for (const target of Object.values(platformPackages(pkg))) assert.equal(pkg.optionalDependencies[target.package], pkg.version)
    assert.ok(!pack.files.some(file => /\.(?:node|dll|so|dylib)$/.test(file.path)), 'Main package must not contain platform binaries')
    assert.ok(readFileSync(file).length < 100_000_000, 'Main package exceeds CNB limit')
    console.log('Verified backend, WebUI, declarations and split native dependencies')
  } finally {
    // mkdtemp guarantees a new child of this known temporary root.
    assert.equal(path.dirname(directory), path.resolve(tmpdir()))
    assert.ok(path.basename(directory).startsWith('ntqq-release-'))
    rmSync(directory, { recursive: true, force: true })
  }
}

async function registryVersion(pkg) {
  const response = await fetch(registry + encodeURIComponent(pkg.name),
    { signal: AbortSignal.timeout(30_000), headers: { 'cache-control': 'no-cache' } })
  if (!response.ok) return response
  const data = await response.json()
  assert.equal(data.name, pkg.name)
  return data.versions?.[pkg.version] ? Response.json(data.versions[pkg.version]) : new Response(null, { status: 404 })
}

export function validateReleaseRecord(release) {
  assert.equal(release.name, name)
  assert.match(release.version, versionPattern)
  assert.equal(release.filename, 'luckylillia-dev-plugin-nt-protocol-' + release.version + '.tgz')
  assert.equal(release.npmTag, release.version.includes('-') ? 'next' : 'latest')
  assert.match(release.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/)
  return release
}

// A later release may legitimately move latest/next while an older one is checked.
export function compareReleaseVersions(a, b) {
  assert.match(a, versionPattern)
  assert.match(b, versionPattern)
  const [aCore, ...aPre] = a.split('-')
  const [bCore, ...bPre] = b.split('-')
  const left = aCore.split('.').map(BigInt)
  const right = bCore.split('.').map(BigInt)
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1
  if (!aPre.length || !bPre.length) return Number(!aPre.length) - Number(!bPre.length)
  const ap = aPre.join('-').split('.')
  const bp = bPre.join('-').split('.')
  for (let i = 0; i < Math.max(ap.length, bp.length); i++) {
    if (ap[i] === bp[i]) continue
    if (ap[i] === undefined || bp[i] === undefined) return ap[i] === undefined ? -1 : 1
    const an = /^\d+$/.test(ap[i]), bn = /^\d+$/.test(bp[i])
    if (an && bn) return BigInt(ap[i]) > BigInt(bp[i]) ? 1 : -1
    if (an !== bn) return an ? -1 : 1
    return ap[i] > bp[i] ? 1 : -1
  }
  return 0
}

export async function publicationStatus(release, request = fetch) {
  validateReleaseRecord(release)
  // CNB serves versions and tags in the package document; /name/version returns 404 even for existing versions.
  const response = await request(registry + encodeURIComponent(release.name),
    { signal: AbortSignal.timeout(30_000), headers: { 'cache-control': 'no-cache' } })
  if (!response.ok) {
    await response.body?.cancel()
    if (response.status === 404) return { state: 'pending', reason: `${release.version} is not public yet` }
    if (response.status === 429 || response.status >= 500) {
      return { state: 'retry', reason: `CNB registry returned HTTP ${response.status}` }
    }
    throw new Error('Public version verification failed: HTTP ' + response.status)
  }
  const data = await response.json()
  assert.equal(data.name, release.name)
  const version = data.versions?.[release.version]
  if (!version) return { state: 'pending', reason: `${release.version} is not public yet` }
  assert.equal(version.name, release.name)
  assert.equal(version.version, release.version)
  assert.equal(version.dist?.integrity, release.integrity, 'Public package differs from the checked archive')
  const tagVersion = data['dist-tags']?.[release.npmTag]
  if (!tagVersion) return { state: 'pending', reason: `${release.npmTag} is not public yet` }
  const tag = data.versions?.[tagVersion]
  if (!tag) return { state: 'pending', reason: `${release.npmTag} references missing version ${tagVersion}` }
  assert.equal(tag.name, release.name)
  assert.equal(tag.version, tagVersion)
  if (compareReleaseVersions(tagVersion, release.version) < 0) {
    return { state: 'pending', reason: `${release.npmTag} still points to ${tagVersion}` }
  }
  return { state: 'verified', tagVersion }
}

export async function waitForPublication(release, {
  request = fetch, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now,
  timeoutMs = 15 * 60_000, intervalMs = 60_000, onProgress = () => {},
} = {}) {
  validateReleaseRecord(release)
  assert(Number.isSafeInteger(timeoutMs) && timeoutMs >= 0 && timeoutMs <= 60 * 60_000, 'Invalid publication timeout')
  assert(Number.isSafeInteger(intervalMs) && intervalMs > 0 && intervalMs <= 60_000, 'Invalid publication poll interval')
  const deadline = now() + timeoutMs
  for (;;) {
    let result
    try {
      result = await publicationStatus(release, request)
    } catch (error) {
      if (!(error instanceof TypeError) && !['TimeoutError', 'AbortError'].includes(error.name)) throw error
      result = { state: 'retry', reason: `CNB registry request failed (${error.name})` }
    }
    onProgress(result)
    if (result.state === 'verified') return result
    const remaining = deadline - now()
    if (remaining <= 0) {
      if (result.state === 'retry') throw new Error('Could not verify publication: ' + result.reason + '. Recheck the original release; do not republish.')
      return result
    }
    await sleep(Math.min(intervalMs, remaining))
  }
}

export function publicationReport(release, result, runId) {
  validateReleaseRecord(release)
  const title = `${release.name}@${release.version}`
  if (result.state === 'verified') {
    return `## Public package verified\n\n${title} is public and its SHA-512 integrity matches the original CI artifact.\n\n${release.npmTag} currently points to ${result.tagVersion}.\n`
  }
  assert.equal(result.state, 'pending')
  const retry = /^\d+$/.test(runId || '') ? ` Set verify_run_id to ${runId}.` : ''
  return `## Publication still pending\n\nThe CNB upload was accepted, but ${title} has not passed public version/tag verification yet. This is not confirmation that it is installable.\n\n${result.reason}.\n\nCheck CNB registry availability if the delay continues. Use the verification-only workflow input to check again.${retry} It skips build and publish; do not republish this version.\n`
}

async function main() {
  const [command, output] = process.argv.slice(2)
  if (command === 'published') {
    assert(output, 'Pass the directory containing the original release.json')
    // Verification-only retries must use the original artifact, even after main
    // has advanced to another package version. No tarball download is necessary.
    const release = validateReleaseRecord(json(path.join(path.resolve(output), 'release.json')))
    const result = await waitForPublication(release, {
      timeoutMs: process.env.NPM_VERIFY_TIMEOUT_MS === undefined ? 15 * 60_000 : Number(process.env.NPM_VERIFY_TIMEOUT_MS),
      onProgress: status => console.log(`[CNB verification] ${status.state}: ${status.reason || release.version}`),
    })
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `publication_status=${result.state}\n`)
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      publicationReport(release, result, process.env.SOURCE_RELEASE_RUN_ID))
    if (result.state === 'pending') {
      console.log('::warning::CNB accepted the upload, but public availability is still pending. Recheck with verify_run_id; do not republish.')
    } else console.log('Published and verified ' + release.name + '@' + release.version)
    return
  }
  const pkg = json(path.join(root, 'package.json'))
  const npmTag = validatePackage(pkg)
  if (command === 'metadata') {
    validateMetadata(pkg, json(path.join(root, 'package-lock.json')), readFileSync(path.join(root, 'src/version.ts'), 'utf8'), process.env)
    console.log('Validated ' + pkg.name + '@' + pkg.version + ' (npm tag: ' + npmTag + ')')
    return
  }
  if (command === 'available') {
    const response = await registryVersion(pkg)
    assert.equal(response.status, 404, response.ok
      ? pkg.name + '@' + pkg.version + ' is already published; increment the version before releasing'
      : 'CNB registry availability check failed: HTTP ' + response.status)
    console.log(pkg.name + '@' + pkg.version + ' has not been published')
    return
  }
  assert.ok(['pack', 'verify'].includes(command) && output,
    'Usage: node scripts/release.mjs metadata|available|pack <directory>|verify <directory>|published <directory>')
  const directory = path.resolve(output)
  verifyPlatforms(directory)
  const [pack] = json(path.join(directory, 'pack.json'))
  assert.equal(pack.name, pkg.name)
  assert.equal(pack.version, pkg.version)
  assert.equal(pack.filename, 'luckylillia-dev-plugin-nt-protocol-' + pkg.version + '.tgz')
  const tarball = path.join(directory, pack.filename)
  const release = { name: pkg.name, version: pkg.version, filename: pack.filename, npmTag, integrity: pack.integrity }
  if (command === 'pack') {
    inspectTarball(tarball, pkg, pack)
    writeFileSync(path.join(directory, 'release.json'), JSON.stringify(release, null, 2) + '\n')
    writeFileSync(path.join(directory, 'github-source.json'), JSON.stringify(githubSource(release), null, 2) + '\n')
  } else {
    assert.deepEqual(json(path.join(directory, 'release.json')), release)
    assert.equal(checksum(tarball), release.integrity, 'Downloaded artifact differs from the checked archive')
  }
  if (command === 'verify') {
    inspectTarball(tarball, pkg, pack)
    writeFileSync(path.join(directory, 'github-source.json'), JSON.stringify(githubSource(release), null, 2) + '\n')
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `tarball=${tarball}\nnpm_tag=${npmTag}\nrelease_tag=v${release.version}\n`)
  }
  console.log('Checked ' + pack.filename + ': ' + release.integrity)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
