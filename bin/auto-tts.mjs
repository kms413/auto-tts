#!/usr/bin/env node
/*
 * auto-tts command line entry point.
 *
 * `auto-tts web` prepares a private Python environment on first run, then
 * serves the API and the bundled frontend from a single port. `say`, `voices`
 * and `tones` run edge-tts directly, without a server, so scripts and agent
 * tools can synthesise audio and inspect voices on their own.
 */

import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const PACKAGE_ROOT = resolve(HERE, '..')
const BACKEND_DIR = join(PACKAGE_ROOT, 'backend')
const FRONTEND_DIST = join(PACKAGE_ROOT, 'frontend', 'dist')
const REQUIREMENTS = join(BACKEND_DIR, 'requirements.txt')

const STATE_HOME = process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share')
const STATE_DIR = join(STATE_HOME, 'auto-tts')
const VENV_DIR = resolve(process.env.AUTO_TTS_VENV_DIR || join(STATE_DIR, 'venv'))
const VENV_PYTHON = process.platform === 'win32'
  ? join(VENV_DIR, 'Scripts', 'python.exe')
  : join(VENV_DIR, 'bin', 'python')
const STAMP_FILE = join(VENV_DIR, '.requirements.sha256')
const DATA_DIR = join(STATE_DIR, 'data')

const DEFAULT_HOST = '127.0.0.1'
const DEFAULT_PORT = 8000
const MIN_PYTHON = [3, 9]
const LOCAL_COMMANDS = ['say', 'voices', 'tones']
const WEB_COMMANDS = ['web', 'serve', 'start']

function usage() {
  process.stdout.write(`auto-tts — unlimited text to speech

Usage
  auto-tts web [options]           serve the web UI (default command)
  auto-tts say <text> [options]    synthesise text to an mp3, no server needed
                                   (--batch: one mp3 per blank-line block)
  auto-tts voices [options]        list the available voices
  auto-tts tones                   list the speaking-tone presets
  auto-tts --help                  show this message
  auto-tts --version               show the version

Options for "web"
  --port <number>                  port to listen on (default ${DEFAULT_PORT})
  --host <address>                 address to bind (default ${DEFAULT_HOST})
  --no-open                        do not open a browser window
  --reset                          rebuild the Python environment before starting
  --json                           print one JSON line with the URL once ready

The web command is also available as "serve" and "start". say, voices and
tones support --json for machine-readable output, and "say --batch" writes one
mp3 (plus optional srt) per blank-line block; run "auto-tts say --help",
"auto-tts voices --help" or "auto-tts tones --help" for their options.
`)
}

function fail(message) {
  process.stderr.write(`auto-tts: ${message}\n`)
  process.exit(1)
}

function printVersion() {
  const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8'))
  process.stdout.write(`${manifest.version}\n`)
}

/**
 * Split argv into a command plus its remaining arguments. The command is the
 * first bare word; when it is missing the implicit "web" command is used, and
 * the value of a web option must not be mistaken for it.
 */
function splitCommand(argv) {
  const args = []
  let command = null
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (command === null && !arg.startsWith('-')) {
      command = arg
      continue
    }
    args.push(arg)
    if (command === null && (arg === '--port' || arg === '--host') && index + 1 < argv.length) {
      args.push(argv[index + 1])
      index += 1
    }
  }
  return { command: command ?? 'web', args }
}

function parseWebArgs(args) {
  const options = {
    host: process.env.AUTO_TTS_HOST || DEFAULT_HOST,
    port: Number(process.env.AUTO_TTS_PORT || DEFAULT_PORT),
    open: true,
    reset: false,
    json: false,
  }

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '-h' || arg === '--help') return { help: true }
    if (arg === '-v' || arg === '--version') return { version: true }

    const equals = arg.indexOf('=')
    const name = equals === -1 ? arg : arg.slice(0, equals)
    const inline = equals === -1 ? null : arg.slice(equals + 1)
    const value = () => {
      if (inline !== null) return inline
      index += 1
      if (index >= args.length) fail(`option ${name} requires a value`)
      return args[index]
    }
    const flag = () => {
      if (inline !== null) fail(`option ${name} does not take a value`)
    }

    switch (name) {
      case '--port': {
        const raw = value()
        const port = Number(raw)
        if (!Number.isInteger(port) || port < 1 || port > 65535) fail(`invalid port "${raw}"`)
        options.port = port
        break
      }
      case '--host':
        options.host = value()
        if (!options.host) fail('option --host requires a value')
        break
      case '--no-open':
        flag()
        options.open = false
        break
      case '--reset':
        flag()
        options.reset = true
        break
      case '--json':
        flag()
        options.json = true
        break
      default:
        fail(`unknown option "${arg}" (try "auto-tts --help")`)
    }
  }

  return { options }
}

function hashFile(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/** Find a usable Python interpreter, newest naming first. */
function findPython() {
  const candidates = process.platform === 'win32'
    ? [['python3', []], ['python', []], ['py', ['-3']]]
    : [['python3', []], ['python', []]]

  for (const [command, prefix] of candidates) {
    const probe = spawnSync(
      command,
      [...prefix, '-c', 'import sys; print("%d.%d" % sys.version_info[:2])'],
      { encoding: 'utf8' },
    )
    if (probe.status !== 0 || !probe.stdout) continue
    const [major, minor] = probe.stdout.trim().split('.').map(Number)
    if (major > MIN_PYTHON[0] || (major === MIN_PYTHON[0] && minor >= MIN_PYTHON[1])) {
      return [command, prefix]
    }
  }
  fail(
    `Python ${MIN_PYTHON[0]}.${MIN_PYTHON[1]} or newer is required but was not found on PATH.\n` +
    '  Install it, then run this command again.',
  )
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' })
  return !result.error && result.status === 0
}

/**
 * The dependency set is current when the recorded hash of requirements.txt
 * matches and every package still imports.
 */
function pythonEnvIsReady() {
  if (!existsSync(VENV_PYTHON)) return false
  if (!existsSync(STAMP_FILE)) return false
  if (readFileSync(STAMP_FILE, 'utf8').trim() !== hashFile(REQUIREMENTS)) return false

  const probe = spawnSync(VENV_PYTHON, ['-c', 'import edge_tts, fastapi, uvicorn'], {
    stdio: 'ignore',
  })
  return probe.status === 0
}

function createPythonEnv() {
  mkdirSync(dirname(VENV_DIR), { recursive: true })
  process.stderr.write('==> Setting up the Python environment (first run only)\n')

  const [command, prefix] = findPython()
  if (!run(command, [...prefix, '-m', 'venv', VENV_DIR])) {
    fail(
      'could not create a Python virtualenv. On Debian or Ubuntu install python3-venv, then retry.',
    )
  }
}

function installPythonDeps() {
  process.stderr.write('==> Installing Python dependencies\n')
  run(VENV_PYTHON, ['-m', 'pip', 'install', '--quiet', '--upgrade', 'pip'])
  if (!run(VENV_PYTHON, ['-m', 'pip', 'install', '--quiet', '-r', REQUIREMENTS])) {
    fail('could not install the Python dependencies (check your network connection).')
  }
  writeFileSync(STAMP_FILE, `${hashFile(REQUIREMENTS)}\n`)
}

function ensurePythonEnv(options = {}) {
  if (options.reset && existsSync(VENV_DIR)) {
    process.stderr.write('==> Resetting the Python environment\n')
    rmSync(VENV_DIR, { recursive: true, force: true })
  }
  if (!existsSync(VENV_PYTHON)) createPythonEnv()
  if (!pythonEnvIsReady()) installPythonDeps()
}

/** Run one of the local commands through the backend's Python environment. */
function runLocal(command, args) {
  ensurePythonEnv()
  const env = {
    ...process.env,
    AUTO_TTS_DATA_DIR: DATA_DIR,
    PYTHONPATH: process.env.PYTHONPATH
      ? `${BACKEND_DIR}${delimiter}${process.env.PYTHONPATH}`
      : BACKEND_DIR,
  }
  const result = spawnSync(VENV_PYTHON, ['-m', 'app.cli', command, ...args], {
    stdio: 'inherit',
    env,
  })
  if (result.error) fail(`could not start the Python backend: ${result.error.message}`)
  process.exit(result.status ?? 1)
}

function isPortFree(host, port) {
  const script = [
    'import socket, sys',
    'sock = socket.socket()',
    'sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)',
    'try:',
    '    sock.bind((sys.argv[1], int(sys.argv[2])))',
    'except OSError:',
    '    sys.exit(1)',
    'finally:',
    '    sock.close()',
  ].join('\n')
  return spawnSync(VENV_PYTHON, ['-c', script, host, String(port)]).status === 0
}

/** Candidate opener commands for the current platform, most preferred first. */
function browserCandidates(url) {
  if (process.platform === 'darwin') {
    return [['open', [url]]]
  }
  if (process.platform === 'win32') {
    return [['cmd', ['/c', 'start', '', url]]]
  }
  // Linux. Under WSL xdg-open usually is not installed, so prefer the helpers
  // that bridge to the Windows host.
  const candidates = []
  if (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) {
    candidates.push(['wslview', [url]], ['cmd.exe', ['/c', 'start', '', url]])
  }
  candidates.push(['xdg-open', [url]], ['gio', ['open', url]], ['sensible-browser', [url]])
  return candidates
}

/** Resolve true when the command actually started, false when it is missing. */
function tryOpen(command, args) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: 'ignore', detached: true })
    child.once('error', () => resolve(false))
    child.once('spawn', () => {
      child.unref()
      resolve(true)
    })
  })
}

async function openBrowser(url) {
  for (const [command, args] of browserCandidates(url)) {
    if (await tryOpen(command, args)) return true
  }
  return false
}

/** Wait until something accepts TCP connections on the given address. */
function waitForServer(host, port, timeoutMs = 30000) {
  // A wildcard bind cannot be connected to directly on every platform.
  const probeHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host
  const deadline = Date.now() + timeoutMs
  return new Promise((resolve) => {
    const attempt = () => {
      const socket = net.createConnection({ host: probeHost, port })
      socket.once('connect', () => {
        socket.destroy()
        resolve(true)
      })
      socket.once('error', () => {
        socket.destroy()
        if (Date.now() >= deadline) resolve(false)
        else setTimeout(attempt, 120)
      })
    }
    attempt()
  })
}

async function startWeb(options) {
  if (!existsSync(join(FRONTEND_DIST, 'index.html'))) {
    fail('the bundled frontend is missing. Reinstall the package, or run npm run build in the repo.')
  }

  ensurePythonEnv({ reset: options.reset })

  if (!isPortFree(options.host, options.port)) {
    process.stderr.write(
      `auto-tts: port ${options.port} is already in use.\n` +
      `  If auto-tts is already running, open http://${options.host}:${options.port}\n` +
      `  Otherwise stop the process holding it, or pass --port <number>.\n`,
    )
    process.exit(1)
  }

  const url = `http://${options.host}:${options.port}`

  // The package directory is treated as read-only, so both the generated audio
  // and the frontend location are handed to the server explicitly. Warnings
  // still surface, but uvicorn's startup banner and access log stay hidden so
  // the only thing a user normally sees is the address below.
  const server = spawn(
    VENV_PYTHON,
    [
      '-m',
      'uvicorn',
      'app.main:app',
      '--app-dir',
      BACKEND_DIR,
      '--host',
      options.host,
      '--port',
      String(options.port),
      '--log-level',
      'warning',
    ],
    {
      stdio: 'inherit',
      env: {
        ...process.env,
        AUTO_TTS_DATA_DIR: DATA_DIR,
        AUTO_TTS_FRONTEND_DIST: FRONTEND_DIST,
      },
    },
  )

  const shutdown = (signal) => {
    server.kill(signal)
  }
  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  server.on('exit', (code) => process.exit(code ?? 0))

  // The address is only announced once the port actually answers, so neither
  // the browser nor a caller's next request races the server.
  if (!(await waitForServer(options.host, options.port))) {
    shutdown('SIGTERM')
    fail(`the server did not start within 30 seconds. Check the output above, then retry.`)
  }

  if (options.open && !(await openBrowser(url))) {
    process.stderr.write(`auto-tts: could not open a browser — visit ${url}\n`)
  }

  process.stdout.write(
    options.json
      ? `${JSON.stringify({ url, host: options.host, port: options.port })}\n`
      : `${url}\n`,
  )
}

async function main() {
  const { command, args } = splitCommand(process.argv.slice(2))

  if (command === 'help') {
    usage()
    return
  }
  if (command === 'version') {
    printVersion()
    return
  }
  if (WEB_COMMANDS.includes(command)) {
    const parsed = parseWebArgs(args)
    if (parsed.help) {
      usage()
      return
    }
    if (parsed.version) {
      printVersion()
      return
    }
    await startWeb(parsed.options)
    return
  }
  if (LOCAL_COMMANDS.includes(command)) {
    runLocal(command, args)
    return
  }

  usage()
  fail(`unknown command "${command}" (try "auto-tts --help")`)
}

main().catch((error) => fail(error.message))
