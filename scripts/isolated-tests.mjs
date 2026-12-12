import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Preload this same module in each Node test process before any DSH imports.
if (process.env.NODE_TEST_CONTEXT) {
  const home = mkdtempSync(join(tmpdir(), 'worker-'))
  process.chdir(home)
  Object.assign(process.env, isolatedEnv(home))
} else {
  const root = mkdtempSync(join(tmpdir(), 'dsh-agent-message-'))
  try {
    const result = spawnSync(process.execPath, ['--test', '--import', import.meta.url, ...process.argv.slice(2)], {
      env: isolatedEnv(root), stdio: 'inherit',
    })
    if (result.error) throw result.error
    process.exitCode = result.status ?? 1
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function isolatedEnv(home) {
  return {
    PATH: process.env.PATH,
    HOME: home, USERPROFILE: home, TMPDIR: home, TEMP: home, TMP: home,
    DSH_HOME: join(home, '.dsh'), DSH_AGENTS_HOME: join(home, '.agents'),
    XDG_CACHE_HOME: join(home, '.cache'), NO_PROXY: '*', GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(home, '.gitconfig'), npm_config_manage_package_manager_versions: 'false',
    ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
  }
}
