import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

export function writeArtifact(testId, filename, data) {
  const dir = join(PACKAGE_ROOT, 'artifacts', 'U-run-001', testId)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, filename)
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8')
  return file
}
