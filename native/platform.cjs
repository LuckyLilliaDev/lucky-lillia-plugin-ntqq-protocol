'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')
const { TARGETS: BUNDLED_TARGETS } = require('./production/targets.cjs')

// Keep aligned with LuckyLillia.node's scripts/templates/targets.cjs so android-arm64 resolves
// cleanly even before a synced native/production/targets.cjs includes it.
const EXTRA_TARGETS = Object.freeze({
  'android-arm64': Object.freeze({
    triple: 'aarch64-linux-android',
    platform: 'android',
    arch: 'arm64',
    sidecar: null,
    sidecarOptional: true,
    nativeQq: false,
  }),
})

const KNOWN_TARGETS = Object.freeze({ ...EXTRA_TARGETS, ...BUNDLED_TARGETS })

function allPlatformTargets(pkg) {
  return Object.fromEntries(Object.entries(KNOWN_TARGETS).map(([directory, target]) => {
    const key = [target.platform, target.arch, target.libc].filter(Boolean).join('-')
    return [key, {
      package: pkg.name + '-' + key,
      directory,
      os: [target.platform],
      cpu: [target.arch],
      ...(target.libc ? { libc: [target.libc] } : {}),
      nativeQq: target.nativeQq !== false,
    }]
  }))
}

// Binary directories are an implementation detail of this plugin. npm sees only standard optional dependencies.
function platformPackages(pkg) {
  return Object.fromEntries(
    Object.entries(allPlatformTargets(pkg))
      .filter(([, target]) => Object.hasOwn(pkg.optionalDependencies || {}, target.package))
      .map(([key, target]) => [key, { package: target.package, directory: target.directory }]),
  )
}

function platformKey(runtime = process) {
  let key = `${runtime.platform}-${runtime.arch}`
  if (runtime.platform === 'linux') {
    const report = runtime.report?.getReport()
    if (report?.header?.glibcVersionRuntime) key += '-glibc'
    else if (report?.sharedObjects?.some(file => /(?:ld|libc)[-.]musl/.test(file)) || /ld-musl/.test(runtime.execPath || '')) key += '-musl'
    else throw new Error('Cannot detect Linux libc for the native package')
  }
  return key
}

/** Source checkouts keep their complete native bundle; installed plugins resolve one exact platform dependency. */
function resolveNativeRoot(pluginRoot, bundledRoot, runtime = process) {
  const pkg = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'package.json'), 'utf8'))
  const key = platformKey(runtime)
  const known = allPlatformTargets(pkg)[key]
  if (!known) throw new Error(`${pkg.name}: unsupported native platform ${key}`)
  if (fs.existsSync(path.join(bundledRoot, known.directory, 'build.json'))) return bundledRoot
  const target = platformPackages(pkg)[key]
  if (!target) throw new Error(`${pkg.name}: unsupported native platform ${key}`)
  const expected = pkg.optionalDependencies?.[target.package]
  if (expected !== pkg.version) throw new Error(`${pkg.name}: native dependency version mismatch`)
  try {
    const require = createRequire(path.join(pluginRoot, 'package.json'))
    const manifestPath = require.resolve(target.package + '/package.json')
    // Read the current file, not require's cache, when upgrading a loaded plugin.
    const installed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    if (installed.name !== target.package || installed.version !== expected) throw new Error('installed version does not match')
    return path.join(path.dirname(manifestPath), 'native')
  } catch (error) {
    throw new Error(`缺少或不匹配的原生平台包 ${target.package}@${expected}，请重新安装插件并启用 optionalDependencies。`, { cause: error })
  }
}

module.exports = { KNOWN_TARGETS, allPlatformTargets, platformKey, platformPackages, resolveNativeRoot }
