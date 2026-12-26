import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync, statSync } from 'node:fs'
import { resolve } from 'node:path'

/** Zips the built extension for a release. Run it through `bun run package`, which builds first. */
interface Manifest {
  readonly name: string
  readonly version: string
  readonly permissions: readonly string[]
  readonly side_panel: { readonly default_path: string }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }
const built = readFileSync('dist/manifest.json', 'utf8')
const manifest = JSON.parse(built) as Manifest
assert(manifest.version === version, `version mismatch: package.json is ${version}, dist/manifest.json is ${manifest.version}`)

const zip = resolve(`tab-declutter-v${version}.zip`)
rmSync(zip, { force: true })
// Zip from inside dist/ so that manifest.json is at the ZIP root.
execFileSync('zip', ['-qrX', zip, '.', '-x', '*.DS_Store'], { cwd: 'dist', stdio: 'inherit' })

execFileSync('unzip', ['-tq', zip], { stdio: 'inherit' })
const entries = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).trim().split('\n')
assert(entries.includes('manifest.json'), 'manifest.json must be at the ZIP root')
assert(!entries.some((entry) => entry.startsWith('dist/')), 'the ZIP must not contain a dist/ wrapper')
assert(execFileSync('unzip', ['-p', zip, 'manifest.json'], { encoding: 'utf8' }) === built, 'the zipped manifest differs from dist/manifest.json')

console.log(`${zip} (${(statSync(zip).size / 1024).toFixed(1)} KiB)`)
console.log(JSON.stringify({
  name: manifest.name,
  version: manifest.version,
  permissions: manifest.permissions,
  side_panel: manifest.side_panel,
}, null, 2))
