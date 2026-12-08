import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { Worker } from 'node:worker_threads'
import { afterEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const loaderPath = path.resolve(import.meta.dirname, '../../native/production/loader.cjs')
const loader = require(loaderPath)
const { TARGETS } = require('../../native/production/targets.cjs')
const scratch: string[] = []
function makeWritableTree(targetPath: string) {
  if (!fs.existsSync(targetPath)) return
  const stat = fs.lstatSync(targetPath)
  if (stat.isDirectory()) {
    for (const entry of fs.readdirSync(targetPath)) makeWritableTree(path.join(targetPath, entry))
    try { fs.chmodSync(targetPath, 0o755) } catch {}
  } else if (stat.isFile()) {
    try { fs.chmodSync(targetPath, 0o644) } catch {}
  }
}

afterEach(() => {
  for (const directory of scratch.splice(0)) {
    makeWritableTree(directory)
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

function fixture(target: string) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'ntqq-cache-test-'))
  scratch.push(root)
  const directory = path.join(root, '安装来源')
  const cache = path.join(root, '加载缓存')
  fs.mkdirSync(directory)
  const sidecar = TARGETS[target].sidecarOptional ? null : TARGETS[target].sidecar
  const names = ['LuckyLillia.NTQQ.node', ...(sidecar ? [sidecar] : []),
    ...(target.endsWith('-musl') ? ['libpmhq-preload.so', 'liblucky_vmp_0123456789abcdef0123456789abcdef.so'] : [])]
  const files: Record<string, string> = {}
  for (const name of names) {
    const bytes = Buffer.from('fixture:' + target + ':' + name)
    fs.writeFileSync(path.join(directory, name), bytes)
    files[name] = loader.sha256(bytes)
  }
  const metadata = { addon: names[0], sidecar, files }
  const bytes = Buffer.from(JSON.stringify(metadata))
  fs.writeFileSync(path.join(directory, 'build.json'), bytes)
  const metadataHash = loader.sha256(bytes)
  const bundle = { directory, target, metadata,
    manifest: { variant: 'production', targets: { [target]: { metadataSha256: metadataHash } } } }
  const cachedFiles = { ...Object.fromEntries(Object.entries(files).map(([name, hash]) =>
    [name === metadata.addon ? `LuckyLillia.NTQQ.${hash}.node` : name, hash])), 'build.json': metadataHash }
  return { bundle, cache, cachedFiles }
}

describe('native cache recovery', () => {
  for (const target of Object.keys(TARGETS)) {
    it(`${target}: restores every missing artifact without replacing files that are still present`, () => {
      const { bundle, cache, cachedFiles } = fixture(target)
      const directory = loader.copyTarget(bundle, cache)
      for (const missing of Object.keys(cachedFiles)) {
        const missingPath = path.join(directory, missing)
        try { fs.chmodSync(missingPath, 0o644) } catch {}
        fs.unlinkSync(missingPath)
        const unchanged = Object.keys(cachedFiles).filter(name => name !== missing)
          .map(name => [name, fs.statSync(path.join(directory, name)).mtimeMs] as const)
        expect(loader.copyTarget(bundle, cache)).toBe(directory)
        loader.verifyFiles(directory, cachedFiles)
        for (const [name, time] of unchanged) expect(fs.statSync(path.join(directory, name)).mtimeMs).toBe(time)
      }
      // A cleaner can leave a directory behind after removing all its files.
      for (const name of Object.keys(cachedFiles)) {
        const filePath = path.join(directory, name)
        try { fs.chmodSync(filePath, 0o644) } catch {}
        fs.unlinkSync(filePath)
      }
      expect(loader.copyTarget(bundle, cache)).toBe(directory)
      loader.verifyFiles(directory, cachedFiles)
    })
  }

  it('rejects modified cached files even when another artifact is missing', () => {
    const { bundle, cache, cachedFiles } = fixture('win-x64')
    const directory = loader.copyTarget(bundle, cache)
    fs.unlinkSync(path.join(directory, 'build.json'))
    fs.appendFileSync(path.join(directory, Object.keys(cachedFiles)[0]), 'modified')
    expect(() => loader.copyTarget(bundle, cache)).toThrow(/Integrity mismatch/)
    expect(fs.existsSync(path.join(directory, 'build.json'))).toBe(false)
  })

  it('refuses to restore from damaged installation files', () => {
    const { bundle, cache } = fixture('win-x64')
    const directory = loader.copyTarget(bundle, cache)
    fs.unlinkSync(path.join(directory, 'build.json'))
    fs.appendFileSync(path.join(bundle.directory, 'build.json'), 'modified')
    expect(() => loader.copyTarget(bundle, cache)).toThrow(/Integrity mismatch/)
    expect(fs.existsSync(path.join(directory, 'build.json'))).toBe(false)
  })

  it('still rejects an undeclared injection sidecar in an incomplete cache', () => {
    const { bundle, cache } = fixture('win-x64')
    const directory = loader.copyTarget(bundle, cache)
    fs.unlinkSync(path.join(directory, 'build.json'))
    fs.writeFileSync(path.join(directory, 'pmhq.dll'), 'untrusted')
    expect(() => loader.copyTarget(bundle, cache)).toThrow(/Unanchored/)
  })

  it('allows multiple workers to recover the same incomplete cache atomically', async () => {
    const { bundle, cache, cachedFiles } = fixture('linux-x64-musl')
    const directory = loader.copyTarget(bundle, cache)
    for (const name of ['build.json', 'libpmhq.so', 'libpmhq-preload.so']) fs.unlinkSync(path.join(directory, name))
    const gate = new Int32Array(new SharedArrayBuffer(4))
    const workers = Array.from({ length: 6 }, () => new Worker(`
      const { parentPort, workerData } = require('node:worker_threads');
      const loader = require(workerData.loaderPath);
      parentPort.postMessage('ready');
      Atomics.wait(workerData.gate, 0, 0);
      const directory = loader.copyTarget(workerData.bundle, workerData.cache);
      loader.verifyFiles(directory, workerData.cachedFiles);
    `, { eval: true, workerData: { loaderPath, bundle, cache, cachedFiles, gate } }))
    try {
      const ready = workers.map(worker => new Promise<void>((resolve, reject) => {
        worker.once('message', () => resolve()); worker.once('error', reject)
      }))
      const exited = workers.map(worker => new Promise<void>((resolve, reject) => {
        worker.once('error', reject)
        worker.once('exit', code => code ? reject(new Error('Worker exit ' + code)) : resolve())
      }))
      await Promise.all(ready)
      Atomics.store(gate, 0, 1)
      Atomics.notify(gate, 0)
      await Promise.all(exited)
      loader.verifyFiles(directory, cachedFiles)
      expect(fs.readdirSync(cache).filter(name => name.startsWith('.native-'))).toEqual([])
    } finally {
      await Promise.all(workers.map(worker => worker.terminate()))
    }
  })
})
