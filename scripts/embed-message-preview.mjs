import { readFileSync, writeFileSync } from 'node:fs'

// DSH loads this Client as one synchronous module factory with no relative imports.
const preview = readFileSync(new URL('../src/message-preview.js', import.meta.url), 'utf8')
  .trimEnd()
  .replace(/^export function /gm, 'function ')
  .split('\n')
  .map(line => line ? `    ${line}` : '')
  .join('\n')
const clientUrl = new URL('../lib/client.js', import.meta.url)
const client = readFileSync(clientUrl, 'utf8')
const marker = /^    \/\/ BEGIN GENERATED MESSAGE PREVIEW\n[\s\S]*?^    \/\/ END GENERATED MESSAGE PREVIEW$/m
const section = `    // BEGIN GENERATED MESSAGE PREVIEW\n${preview}\n    // END GENERATED MESSAGE PREVIEW`
if (!marker.test(client)) throw new Error('Missing preview markers in lib/client.js')
const expected = client.replace(marker, () => section)

if (process.argv.includes('--check')) {
  if (client !== expected) throw new Error('Update the bundled preview with pnpm build:client')
} else {
  writeFileSync(clientUrl, expected)
}
