#!/usr/bin/env node
/*
 * Build the auto-tts desktop application.
 *
 * Steps: build the frontend, prepare a private build virtualenv, install the
 * packaging dependencies into it, then freeze the launcher with PyInstaller.
 * The result is a runnable directory under desktop/dist/auto-tts.
 *
 * PyInstaller is not a cross-compiler: run this on the platform you are
 * targeting, or let the desktop GitHub Actions workflow do it per platform.
 */

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const VENV_DIR = join(HERE, '.venv')
const REQUIREMENTS = join(HERE, 'requirements.txt')
const SPEC = join(HERE, 'auto-tts.spec')
const DIST_DIR = join(HERE, 'dist')
const WORK_DIR = join(HERE, 'build')

const IS_WINDOWS = process.platform === 'win32'
const IN_ACTIONS = process.env.GITHUB_ACTIONS === 'true'
const VENV_PYTHON = IS_WINDOWS
  ? join(VENV_DIR, 'Scripts', 'python.exe')
  : join(VENV_DIR, 'bin', 'python')

// How much of the failing output to surface in the CI annotation.
const MAX_TAIL = 4000

class BuildError extends Error {}

function fail(message) {
  process.stderr.write(`auto-tts: ${message}\n`)
  // process.exit() drops buffered pipe writes on Windows, so the failure
  // annotation printed just before the throw would never reach the runner.
  throw new BuildError(message)
}

/** Publish a check annotation so CI failures are readable without the raw log. */
function annotate(title, details) {
  const message = `${title}\n${details}`
    .replace(/%/g, '%25')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A')
  process.stdout.write(`::error::${message}\n`)
}

function run(command, args, { shell = false } = {}) {
  const label = `${command} ${args.join(' ')}`
  process.stdout.write(`==> ${label}\n`)
  const result = spawnSync(command, args, {
    cwd: ROOT,
    shell,
    // CI output is captured so the failure tail can travel as an annotation;
    // locally it streams straight to the terminal.
    ...(IN_ACTIONS
      ? { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
      : { stdio: 'inherit' }),
  })
  const output = `${result.stdout || ''}${result.stderr || ''}`
  if (IN_ACTIONS) {
    process.stdout.write(result.stdout || '')
    process.stderr.write(result.stderr || '')
  }
  if (result.error) {
    if (IN_ACTIONS) annotate(`${label} could not start`, result.error.message)
    fail(`command failed: ${label} (${result.error.message})`)
  }
  if (result.status !== 0) {
    if (IN_ACTIONS) {
      annotate(`${label} exited with status ${result.status}`, output.slice(-MAX_TAIL))
    }
    fail(`command failed: ${label}`)
  }
}

/** Find a Python 3 interpreter, newest naming first. */
function findPython() {
  for (const candidate of ['python3', 'python']) {
    // No shell: cmd.exe splits the -c payload on its spaces, so through a
    // shell every probe fails and Windows never finds an interpreter.
    const probe = spawnSync(candidate, ['-c', 'import sys; print(sys.version_info[0])'], {
      encoding: 'utf8',
    })
    if (probe.status === 0 && probe.stdout.trim() === '3') return candidate
  }
  fail('Python 3 is required to build the desktop application.')
}

function main() {
  if (!existsSync(join(ROOT, 'frontend', 'dist', 'index.html'))) {
    // The desktop bundle embeds the built frontend, so it must exist first.
    // npm is a .cmd shim on Windows, which node only runs through a shell.
    run('npm', ['--prefix', 'frontend', 'run', 'build'], { shell: IS_WINDOWS })
  }

  if (!existsSync(VENV_PYTHON)) {
    run(findPython(), ['-m', 'venv', VENV_DIR])
  }

  run(VENV_PYTHON, ['-m', 'pip', 'install', '--quiet', '--upgrade', 'pip'])
  run(VENV_PYTHON, ['-m', 'pip', 'install', '--quiet', '-r', REQUIREMENTS])

  run(VENV_PYTHON, [
    '-m',
    'PyInstaller',
    SPEC,
    '--noconfirm',
    '--distpath',
    DIST_DIR,
    '--workpath',
    WORK_DIR,
  ])

  process.stdout.write(`\nBuilt ${join(DIST_DIR, 'auto-tts')}\n`)
}

try {
  main()
} catch (error) {
  if (IN_ACTIONS && !(error instanceof BuildError)) {
    annotate('desktop build crashed', error?.stack || String(error))
  }
  process.exitCode = 1
}
