/**
 * Host half of the 我的资料库 bundle.
 *
 * Owns one authenticated exact Fetch route on Connection's `/api` channel and
 * the folder/Markdown-file operations behind it. The library lives in 百度网盘
 * 「我的应用数据 / bdpan」: every folder and file the page shows is reached
 * through the bdpan command line installed on this machine. The browser half
 * never touches the cloud itself — it only calls this route.
 *
 * Configuration (`config` on the plugin row):
 * - `rootFolderName` folder name under /apps/bdpan; defaults to 我的资料库.
 * - `binaryPath`     optional explicit bdpan binary (tests and unusual layouts).
 */
import { execFile } from 'node:child_process'
import { NAME_ERROR, normalizeNodeName, withMarkdownExtension } from './src/names.js'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/** Authenticated route: absolute pathname on the shared `/api` channel. */
const ROUTE_PATH = '/api/baidu-library'
/** Library folder created under /apps/bdpan (「我的应用数据 / bdpan」) on first use. */
const DEFAULT_ROOT_NAME = '我的资料库'
/** Hidden folder inside the library holding deleted items until cleared in Baidu Netdisk. */
const TRASH_DIR_NAME = '_回收站'
/** Bounded tree walk and per-call budget. */
const MAX_DEPTH = 8
const MAX_ENTRIES = 3000
const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024
/** How long one read tree is reused before the next cloud walk. */
const TREE_CACHE_TTL_MS = 30 * 1000
/** Concurrent folder listings; every listing is one bdpan process. */
const FOLDER_CONCURRENCY = 4
/** 工具读文档时的正文上限：超过就截断并标记，避免一次塞爆上下文。 */
const MAX_TOOL_DOCUMENT_CHARS = 30000
const BDPAN_TIMEOUT_MS = 30000
const BDPAN_TRANSFER_TIMEOUT_MS = 180000
const BDPAN_MAX_BUFFER = 8 * 1024 * 1024
const MARKDOWN_NAME = /\.(md|markdown)$/i
const OFFICE_NAME = /\.(doc|docx|xls|xlsx|ppt|pptx)$/i
const PDF_NAME = /\.pdf$/i
const HTML_NAME = /\.(html|htm)$/i
/** Maximum Office file size for upload, preview, and write-back (matches officeKit input limit). */
const MAX_OFFICE_BYTES = 50 * 1024 * 1024
/** One preview page is rendered at this DPI and bounded before crossing the route. */
const PREVIEW_DPI = 120
const MAX_PREVIEW_IMAGE_BYTES = 8 * 1024 * 1024
const PREVIEW_CACHE_ENTRIES = 4
const PREVIEW_CACHE_TTL_MS = 30 * 60 * 1000
/** Local root where external-editor copies live until they are written back or discarded. */
const EDIT_ROOT = path.join(os.tmpdir(), 'dsh-baidu-library-edit')
const EDIT_STALE_MS = 12 * 60 * 60 * 1000
/** Shown to bdpan login as the calling skill; keep in sync with package.json. */
const PLUGIN_VERSION = '1.2.0'
/** Oldest bdpan CLI whose auth flow and JSON output this plugin relies on. */
const MIN_BDPLAN_VERSION = '3.9.0'
/** Official Baidu CDN installer used by the setup guide's copyable command. */
const BDPLAN_INSTALLER_BASE = 'https://issuecdn.baidupcs.com/issue/netdisk/ai-bdpan/installer/3.8.4'
/** Environment a bdpan child may inherit: no app credentials, no ambient tokens. */
const INHERITED_ENV = new Set([
  'HOME', 'USERPROFILE', 'PATH', 'SystemRoot', 'WINDIR', 'HOMEDRIVE', 'HOMEPATH',
  'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE',
  'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY',
  'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'BDPAN_CONFIG_DIR',
])
const SENSITIVE_ENV = /(?:API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AWS_)/iu
/** Fields that look like credentials in CLI output. */
const CREDENTIAL_FIELDS = 'access[_-]?token|refresh[_-]?token|client[_-]?secret|app[_-]?secret|api[_-]?key|token|secret|password|cookie|authorization|credentials?'

/** Required Host services: the authenticated `/api` Fetch registry and the tool registry. */
export const inject = ['connection', 'tools']

/** One business failure carried back to the browser as a JSON result. */
class LibraryError extends Error {
  /**
   * @param {string} code - stable failure code.
   * @param {string} message - message shown to the user.
   */
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

/** Remove credential-shaped text from anything this plugin echoes or logs. */
function redact(value) {
  return String(value)
    .replace(/Bearer\s+[A-Za-z0-9+/=._~-]+/giu, 'Bearer <redacted>')
    .replace(/[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/gu, '<redacted>')
    .replace(new RegExp(String.raw`("(?:${CREDENTIAL_FIELDS})"\s*:\s*)"(?:\\.|[^"\\])*"`, 'giu'), '$1"<redacted>"')
    .replace(new RegExp(String.raw`\b((?:${CREDENTIAL_FIELDS}))=([^\s&"']+)`, 'giu'), '$1=<redacted>')
}

/** Build the isolated environment a bdpan child receives. */
function childEnvironment() {
  const env = { TERM: 'dumb' }
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (SENSITIVE_ENV.test(key)) continue
    if (INHERITED_ENV.has(key)) env[key] = value
  }
  return env
}

/** Candidate bdpan binaries, most specific first. */
function binaryCandidates() {
  const exeName = process.platform === 'win32' ? 'bdpan.exe' : 'bdpan'
  const home = os.homedir()
  const candidates = []
  const pathValue = process.env.PATH ?? ''
  for (const dir of pathValue.split(path.delimiter)) {
    if (dir !== '') candidates.push(path.join(dir, exeName))
  }
  candidates.push(
    path.join(home, '.local', 'bin', exeName),
    path.join(home, 'bin', exeName),
    path.join('/usr/local/bin', exeName),
    path.join('/opt/homebrew/bin', exeName),
  )
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA ?? ''
    const profile = process.env.USERPROFILE ?? home
    if (local !== '') {
      candidates.push(path.join(local, 'Programs', 'bdpan', exeName), path.join(local, 'bdpan', exeName))
    }
    candidates.push(path.join(profile, '.local', 'bin', exeName))
  }
  return [...new Set(candidates)]
}

let cachedBinary = null
let cachedBinaryKey = ''

/**
 * Resolve the bdpan binary: explicit config, else PATH and the usual install
 * locations. Never searched inside the application bundle — bdpan is installed
 * by the user.
 * @param {{ binaryPath?: string } | undefined} config - row config.
 * @returns {Promise<string>} absolute binary path.
 */
async function resolveBinary(config) {
  const configured = typeof config?.binaryPath === 'string' ? config.binaryPath.trim() : ''
  if (configured !== '') return path.resolve(configured)
  const key = `${process.env.PATH ?? ''}\u0000${os.homedir()}`
  if (cachedBinary !== null && cachedBinaryKey === key) return cachedBinary
  for (const candidate of binaryCandidates()) {
    const ok = await fs.access(candidate).then(() => true).catch(() => false)
    if (ok) {
      cachedBinary = candidate
      cachedBinaryKey = key
      return candidate
    }
  }
  throw new LibraryError('bdpan_missing',
    '找不到 bdpan 命令行：请先安装百度网盘 bdpan CLI（3.9.0 及以上）并完成登录，再重试')
}

/** Extract the JSON document from bdpan stdout (progress bars may precede it). */
function parseBdpanOutput(stdout) {
  const text = String(stdout ?? '').trim()
  if (text === '') throw new LibraryError('bad_output', '百度网盘命令行没有返回内容')
  try {
    return JSON.parse(text)
  } catch {
    // Fall through: tolerate progress lines before the JSON document.
  }
  const start = text.search(/^[\[{]/m)
  if (start >= 0) {
    const candidate = text.slice(start).trim()
    try {
      return JSON.parse(candidate)
    } catch {
      const end = Math.max(candidate.lastIndexOf('}'), candidate.lastIndexOf(']'))
      if (end > 0) {
        try {
          return JSON.parse(candidate.slice(0, end + 1))
        } catch {
          // Still not JSON: fall through.
        }
      }
    }
  }
  throw new LibraryError('bad_output', redact(text.slice(0, 400)))
}

/** Turn a bdpan failure message into a typed error, hinting login for auth problems. */
function bdpanError(message, fallbackCode = 'bdpan_failed') {
  const text = redact(String(message ?? '')).trim()
  if (/(未登录|未授权|授权|登录|token|auth|credentials?)/iu.test(text)) {
    return new LibraryError('bdpan_auth', `${text}（请在本机终端完成 bdpan 登录后重试）`)
  }
  return new LibraryError(fallbackCode, text === '' ? '百度网盘命令行调用失败' : text)
}

/** Turn one bdpan exec failure into a user-facing error. */
function failureOfBdpan(error) {
  if (error !== null && typeof error === 'object' && error.code === 'ENOENT') {
    return new LibraryError('bdpan_missing',
      '找不到 bdpan 命令行：请先安装百度网盘 bdpan CLI（3.9.0 及以上）并完成登录，再重试')
  }
  const stdout = typeof error?.stdout === 'string' ? error.stdout.trim() : ''
  if (stdout !== '') {
    try {
      const payload = parseBdpanOutput(stdout)
      const message = payload?.error || payload?.errorMsg || payload?.message || payload?.data?.message
      if (typeof message === 'string' && message !== '') return bdpanError(message)
    } catch {
      return bdpanError(stdout.slice(0, 400))
    }
  }
  const stderr = typeof error?.stderr === 'string' ? error.stderr.trim() : ''
  if (stderr !== '') {
    const lastLine = stderr.split(/\r?\n/).filter(line => line.trim() !== '').pop() ?? stderr
    return bdpanError(lastLine.slice(0, 400))
  }
  if (error?.killed === true || error?.signal !== undefined) {
    return new LibraryError('bdpan_timeout', '百度网盘命令行调用超时，请稍后重试')
  }
  return new LibraryError('bdpan_failed', redact(error instanceof Error ? error.message : String(error)))
}

/**
 * Run one bdpan command with structured argv and an isolated environment.
 * @param {object} config - row config.
 * @param {string} command - bdpan subcommand (e.g. `ls`, `upload`, `mkdir`).
 * @param {string[]} args - command argv.
 * @param {{ cwd?: string, timeout?: number, keepEnvelope?: boolean }} [options] - working directory,
 *   timeout, and whether a non-zero exit with a JSON envelope is returned instead of thrown.
 * @returns {Promise<any>} parsed JSON result.
 */
async function runBdpan(config, command, args, options = {}) {
  const argv = [command, ...args, '--json', '--no-check-update']
  const binary = await resolveBinary(config)
  try {
    const { stdout } = await execFileAsync(binary, argv, {
      cwd: options.cwd,
      env: childEnvironment(),
      timeout: options.timeout ?? BDPAN_TIMEOUT_MS,
      maxBuffer: BDPAN_MAX_BUFFER,
      windowsHide: true,
    })
    return parseBdpanOutput(stdout)
  } catch (error) {
    if (error instanceof LibraryError) throw error
    if (options.keepEnvelope === true) {
      const stdout = typeof error?.stdout === 'string' ? error.stdout.trim() : ''
      if (stdout !== '') {
        try {
          return parseBdpanOutput(stdout)
        } catch {
          // Not a complete JSON envelope: fall through to the normal failure path.
        }
      }
    }
    throw failureOfBdpan(error)
  }
}

/** Compare two dotted numeric versions; returns negative, zero or positive. */
function compareVersions(left, right) {
  const parse = value => String(value).split(/[.-]/u).slice(0, 3).map(part => Number.parseInt(part, 10) || 0)
  const a = parse(left)
  const b = parse(right)
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index]
  }
  return 0
}

/** Shell command that installs the official bdpan CLI for this machine's platform. */
function installCommandForPlatform(platform = process.platform, arch = process.arch) {
  if (platform === 'darwin') {
    const name = arch === 'arm64' ? 'darwin-arm64' : arch === 'x64' ? 'darwin-amd64' : ''
    if (name === '') return ''
    return `curl -fsSL ${BDPLAN_INSTALLER_BASE}/bdpan-installer-${name} -o /tmp/bdpan-installer && chmod +x /tmp/bdpan-installer && /tmp/bdpan-installer --yes`
  }
  if (platform === 'win32' && arch === 'x64') {
    return `curl.exe -fsSL ${BDPLAN_INSTALLER_BASE}/bdpan-installer-windows-amd64.exe -o "$env:TEMP\\bdpan-installer.exe"; & "$env:TEMP\\bdpan-installer.exe" --yes`
  }
  return ''
}

/** Run `bdpan version` and read the CLI version from its first line. */
async function readBinaryVersion(binary) {
  const { stdout, stderr } = await execFileAsync(binary, ['version', '--no-check-update'], {
    env: childEnvironment(),
    timeout: 8000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  })
  const text = `${stdout ?? ''}\n${stderr ?? ''}`
  const match = text.match(/bdpan[:\s]+v?([0-9]+(?:\.[0-9]+){1,3})/iu)
    ?? text.match(/\bv?([0-9]+\.[0-9]+\.[0-9]+)\b/u)
  return match === null ? null : match[1]
}

/**
 * Report whether bdpan is installed, recent enough, and signed in, plus the
 * platform-specific install command for the setup guide.
 * @param {object} config - row config.
 */
async function inspectEnvironment(config) {
  const platform = process.platform
  const arch = process.arch
  const base = {
    platform,
    arch,
    minVersion: MIN_BDPLAN_VERSION,
    installCommand: installCommandForPlatform(platform, arch),
  }
  let binary
  try {
    binary = await resolveBinary(config)
  } catch (error) {
    if (error instanceof LibraryError && error.code === 'bdpan_missing') {
      return { ...base, installed: false, version: null, supported: false, authenticated: false, username: '' }
    }
    throw error
  }
  let version = null
  try {
    version = await readBinaryVersion(binary)
  } catch (error) {
    if (error instanceof Error && error.code === 'ENOENT') {
      return { ...base, installed: false, version: null, supported: false, authenticated: false, username: '' }
    }
    if (error?.killed === true || error?.signal !== undefined) {
      return { ...base, installed: true, version: null, supported: false, authenticated: false, username: '', error: 'bdpan 响应超时' }
    }
    return {
      ...base,
      installed: true,
      version: null,
      supported: false,
      authenticated: false,
      username: '',
      error: redact(error instanceof Error ? error.message : String(error)),
    }
  }
  const supported = version !== null && compareVersions(version, MIN_BDPLAN_VERSION) >= 0
  if (!supported) {
    return { ...base, installed: true, version, supported: false, authenticated: false, username: '' }
  }
  let authenticated = false
  let username = ''
  let authError
  try {
    const who = await runBdpan(config, 'whoami', [])
    authenticated = who?.authenticated === true && who?.has_valid_token !== false
    username = typeof who?.username === 'string' ? who.username : ''
  } catch (error) {
    authError = error instanceof LibraryError ? error.message : redact(error instanceof Error ? error.message : String(error))
  }
  return { ...base, installed: true, version, supported, authenticated, username, ...(authError === undefined ? {} : { error: authError }) }
}

/**
 * Ask the official CLI for a Baidu Netdisk authorization link. The caller's UI
 * must have confirmed the safety notice first (passed as --auth-confirmed).
 * @param {object} config - row config.
 * @returns {Promise<{ status: 'authenticated' } | { status: 'pending', url: string }>}
 */
async function beginLogin(config) {
  const result = await runBdpan(
    config,
    'login',
    ['--auth-flow', 'cli', '--skill-name', 'dsh-baidu-library', '--skill-version', PLUGIN_VERSION, '--auth-confirmed'],
    { keepEnvelope: true, timeout: 30000 },
  )
  const data = result?.data !== undefined && result.data !== null && typeof result.data === 'object'
    ? result.data
    : result !== null && typeof result === 'object' ? result : {}
  const status = typeof data.status === 'string' ? data.status : ''
  if (status === 'authenticated' || data.authenticated === true || result?.authenticated === true) {
    return { status: 'authenticated' }
  }
  const url = typeof data.auth_url === 'string' && data.auth_url !== ''
    ? data.auth_url
    : typeof data.authUrl === 'string' && data.authUrl !== ''
      ? data.authUrl
      : typeof data.url === 'string' ? data.url : ''
  if (url !== '') return { status: 'pending', url }
  if (status === 'confirmation_required') {
    throw new LibraryError('bdpan_auth', '需要确认安全须知后才能发起百度网盘授权')
  }
  const message = typeof data.message === 'string' && data.message !== ''
    ? data.message
    : typeof result?.error === 'string' && result.error !== ''
      ? result.error
      : typeof result?.message === 'string' && result.message !== '' ? result.message : ''
  throw bdpanError(message || '获取百度网盘授权链接失败')
}

/** Accept only a command result that reports success. */
function assertOk(result, fallbackMessage) {
  if (Array.isArray(result)) return result
  if (result === null || typeof result !== 'object') throw new LibraryError('bdpan_failed', fallbackMessage)
  const message = typeof result.error === 'string' && result.error.trim() !== ''
    ? result.error
    : typeof result.errorMsg === 'string' && result.errorMsg.trim() !== ''
      ? result.errorMsg
      : typeof result.message === 'string' && result.message.trim() !== ''
        ? result.message
        : ''
  if (result.ok === false || result.success === false) {
    throw bdpanError(message || fallbackMessage)
  }
  if (typeof result.code === 'number' && result.code !== 0) {
    throw bdpanError(message || fallbackMessage)
  }
  if (typeof result.outcome === 'string' && result.outcome !== 'success') {
    throw new LibraryError('bdpan_failed', fallbackMessage)
  }
  if (typeof result.status === 'string' && result.status !== 'ok' && result.status !== 'success'
    && result.status !== 'authenticated') {
    throw bdpanError(message || fallbackMessage)
  }
  return result
}

/** File id of one bdpan listing entry or command result (string, never a JS number). */
function nodeIdOf(item) {
  const candidate = item?.fsid ?? item?.fs_id ?? item?.nodeId
  if (typeof candidate === 'string' && candidate !== '') return candidate
  if (typeof candidate === 'number' && Number.isFinite(candidate)) return String(candidate)
  return null
}

/** Display name of one bdpan listing entry. */
function nodeNameOf(item) {
  const candidate = item?.server_filename ?? item?.name ?? item?.fileName
  return typeof candidate === 'string' ? candidate : ''
}

/** Whether one bdpan listing entry is a folder. */
function isFolderNode(item) {
  if (item?.isdir === true) return true
  const type = item?.type ?? item?.nodeType ?? item?.fileType
  if (typeof type === 'string') {
    const normalized = type.toUpperCase()
    if (normalized === 'FOLDER' || normalized === 'DIR' || normalized === 'DIRECTORY') return true
    if (normalized === 'FILE') return false
  }
  return item?.isFolder === true
}

/** Parse bdpan's ISO server_mtime into epoch milliseconds. */
function modifyTimeOf(item) {
  const raw = item?.server_mtime ?? item?.modifyTime
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string' && raw !== '') {
    const parsed = Date.parse(raw)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

/** Reader-facing text for each naming rule in `src/names.js`. */
const NAME_ERROR_TEXT = {
  [NAME_ERROR.empty]: '名称不能为空',
  [NAME_ERROR.reserved]: '名称不合法',
  [NAME_ERROR.separator]: '名称不能包含路径分隔符',
  [NAME_ERROR.control]: '名称不能包含控制字符',
  [NAME_ERROR.tooLong]: '名称过长',
}

/** Validate one user-supplied folder or file name. */
function entryName(value) {
  const result = normalizeNodeName(value)
  if (result.ok !== true) {
    throw new LibraryError('invalid_name', NAME_ERROR_TEXT[result.reason] ?? '名称不合法')
  }
  return result.name
}

/** Markdown file name: append `.md` when the user did not type an extension. */
function markdownName(value) {
  return withMarkdownExtension(entryName(value))
}

/** Classify one supported library file by its name; unsupported names return null. */
function fileKindOf(name) {
  if (typeof name !== 'string' || name === '') return null
  if (MARKDOWN_NAME.test(name)) return 'markdown'
  if (OFFICE_NAME.test(name)) return 'office'
  if (PDF_NAME.test(name)) return 'pdf'
  if (HTML_NAME.test(name)) return 'html'
  return null
}

/**
 * Keep a non-Markdown file's original extension when it is renamed. A missing
 * extension is appended from the current name; typing another supported
 * extension is rejected instead of silently changing the file type.
 */
function keepExtensionName(value, currentName) {
  const name = entryName(value)
  const currentExt = path.extname(typeof currentName === 'string' ? currentName : '').toLowerCase()
  if (currentExt === '') return name
  if (name.toLowerCase().endsWith(currentExt)) return name
  if (OFFICE_NAME.test(name) || PDF_NAME.test(name) || HTML_NAME.test(name)) {
    throw new LibraryError('invalid_name', `重命名请保留原扩展名（${currentExt}）`)
  }
  return `${name}${currentExt}`
}

/** Normalize one browser-supplied display path (never used as a filesystem path). */
function displayPath(value) {
  if (typeof value !== 'string' || value === '') return ''
  return value.replace(/\\/g, '/').split('/').filter(part => part !== '' && part !== '.' && part !== '..').join('/')
}

/** Require a node id for operations that address one node. */
function requireNodeId(value) {
  if (typeof value !== 'string' || value.trim() === '') throw new LibraryError('invalid_node', '缺少节点 ID')
  return value.trim()
}

/** Parent relative path of one library-relative path. */
function parentPathOf(relativePath) {
  const index = relativePath.lastIndexOf('/')
  return index < 0 ? '' : relativePath.slice(0, index)
}

/** Private scratch directory for the files bdpan uploads and downloads. */
async function withScratch(run) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-baidu-library-'))
  try {
    return await run(directory)
  } finally {
    await fs.rm(directory, { recursive: true, force: true }).catch(() => {})
  }
}

/** Sleep without timers from the Host plugin context. */
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Run `run` over every item with at most `limit` promises in flight, preserving
 * input order. Sibling folder listings are independent cloud reads.
 * @template T, R
 * @param {T[]} items - inputs.
 * @param {number} limit - maximum concurrent runs.
 * @param {(item: T, index: number) => Promise<R>} run - per-item work.
 * @returns {Promise<R[]>} results in input order.
 */
async function mapBounded(items, limit, run) {
  const results = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const index = next
      next += 1
      if (index >= items.length) return
      results[index] = await run(items[index], index)
    }
  })
  await Promise.all(workers)
  return results
}

/** Drop the cached tree after a write so the next read sees the change. */
function invalidateTree(cache) {
  if (cache === undefined || cache === null) return
  cache.tree = null
  cache.treeAt = 0
  cache.paths = new Map()
}

/**
 * bdpan's overwrite upload replaces the remote node with a new fsid. Keep old
 * ids working by aliasing them to the node's new id (transitively).
 */
function recordReplacement(cache, oldId, newId) {
  if (cache === undefined || cache === null) return
  if (typeof oldId !== 'string' || oldId === '' || oldId === newId) return
  if (!(cache.aliases instanceof Map)) cache.aliases = new Map()
  cache.aliases.set(oldId, newId)
  for (const [key, value] of cache.aliases) {
    if (value === oldId) cache.aliases.set(key, newId)
  }
}

/** Follow recorded overwrite aliases to the node's current id. */
function resolveAlias(cache, nodeId) {
  const aliases = cache?.aliases
  if (!(aliases instanceof Map)) return nodeId
  let id = nodeId
  const seen = new Set()
  while (aliases.has(id) && !seen.has(id)) {
    seen.add(id)
    id = aliases.get(id)
  }
  return id
}

/** Resolve the configured display name of the library root folder. */
function rootFolderName(config) {
  return typeof config?.rootFolderName === 'string' && config.rootFolderName.trim() !== ''
    ? config.rootFolderName.trim()
    : DEFAULT_ROOT_NAME
}

/** Map a library-relative path ('' is the library root) to a bdpan path relative to /apps/bdpan. */
function joinRemote(config, relativePath) {
  const root = rootFolderName(config)
  return relativePath === '' ? root : `${root}/${relativePath}`
}

/**
 * List one remote folder (path relative to /apps/bdpan). '' lists the
 * 「我的应用数据 / bdpan」 root.
 * @param {object} config - row config.
 * @param {string} remoteRel - path under /apps/bdpan.
 * @returns {Promise<object[]>} listing entries.
 */
async function listRemote(config, remoteRel) {
  const args = remoteRel === '' ? [] : [remoteRel]
  const result = await runBdpan(config, 'ls', args)
  if (!Array.isArray(result)) {
    assertOk(result, '读取百度网盘目录失败')
    throw new LibraryError('bdpan_failed', '读取百度网盘目录失败')
  }
  // bdpan ls on an empty folder answers with the folder's own entry; drop that
  // self entry so an empty folder reads as empty.
  const selfPath = remoteRel === '' ? '/apps/bdpan' : `/apps/bdpan/${remoteRel}`
  return result.filter(item => {
    const itemPath = typeof item?.path === 'string' ? item.path.replace(/\/+$/u, '') : ''
    return itemPath === '' || itemPath !== selfPath
  })
}

/**
 * Resolve the library root folder id: the named folder under /apps/bdpan,
 * created on first use.
 * @param {object} config - row config.
 * @param {{ current: string | null }} cache - per-activation id cache.
 * @returns {Promise<string>} root folder id.
 */
async function resolveRootFolder(config, cache) {
  if (cache.current !== null) return cache.current
  const name = entryName(rootFolderName(config))
  let entries = await listRemote(config, '')
  let hit = entries.find(item => isFolderNode(item) && nodeNameOf(item) === name)
  if (hit === undefined) {
    assertOk(await runBdpan(config, 'mkdir', [name]), `创建云端文件夹“${name}”失败`)
    for (let attempt = 0; attempt < 5 && hit === undefined; attempt += 1) {
      if (attempt > 0) await sleep(150 * attempt)
      entries = await listRemote(config, '')
      hit = entries.find(item => isFolderNode(item) && nodeNameOf(item) === name)
    }
  }
  const rootId = nodeIdOf(hit)
  if (rootId === null) throw new LibraryError('bdpan_failed', `创建云端文件夹“${name}”后没有取到节点 ID`)
  cache.current = rootId
  return rootId
}

/**
 * Read the cloud folder tree: folders plus Markdown and Office files, bounded in
 * depth and entry count.
 * @param {object} config - row config.
 * @param {string} rootId - library root folder id.
 * @param {string} rootName - display name of the root folder.
 * @param {{ tree?: object | null, treeAt?: number, paths?: Map<string, string> } | undefined} cache - per-activation tree cache.
 * @param {boolean} [fresh] - skip the cache, for an explicit reader-triggered sync.
 * @returns {Promise<{ root: object, nodes: object[] }>} tree payload.
 */
async function readCloudTree(config, rootId, rootName, cache, fresh) {
  const cachedTree = cache?.tree
  if (fresh !== true && cachedTree !== null && cachedTree !== undefined
    && Date.now() - (cache.treeAt ?? 0) < TREE_CACHE_TTL_MS) return cachedTree
  let visited = 0
  const paths = new Map([[rootId, '']])
  const walk = async (folderRel, prefix, depth) => {
    if (depth > MAX_DEPTH) return []
    const entries = await listRemote(config, joinRemote(config, folderRel))
    const folders = []
    const files = []
    for (const entry of entries) {
      if (visited >= MAX_ENTRIES) break
      const id = nodeIdOf(entry)
      const name = nodeNameOf(entry)
      if (id === null || name === '') continue
      if (name.startsWith('.')) continue
      if (depth === 0 && name === TRASH_DIR_NAME && isFolderNode(entry)) continue
      visited += 1
      const entryPath = prefix === '' ? name : `${prefix}/${name}`
      paths.set(id, entryPath)
      if (isFolderNode(entry)) {
        folders.push({ id, name, path: entryPath, type: 'folder', children: [] })
        continue
      }
      const kind = fileKindOf(name)
      if (kind === null) continue
      files.push({
        id,
        name,
        path: entryPath,
        type: 'file',
        kind,
        size: typeof entry.size === 'number' ? entry.size : undefined,
        modifyTime: modifyTimeOf(entry),
      })
    }
    const children = await mapBounded(folders, FOLDER_CONCURRENCY, folder => walk(folder.path, folder.path, depth + 1))
    folders.forEach((folder, index) => {
      folder.children = children[index]
    })
    folders.sort((left, right) => left.name.localeCompare(right.name, 'zh-Hans-CN'))
    files.sort((left, right) => left.name.localeCompare(right.name, 'zh-Hans-CN'))
    return [...folders, ...files]
  }
  const nodes = await walk('', '', 0)
  const tree = { root: { id: rootId, name: rootName }, nodes }
  if (cache !== undefined && cache !== null) {
    cache.tree = tree
    cache.treeAt = Date.now()
    cache.paths = paths
  }
  return tree
}

/**
 * Resolve a node id (fsid) to its library-relative path, refreshing the tree
 * once when the cache does not know the id yet.
 * @param {object} config - row config.
 * @param {object} cache - activation cache.
 * @param {string} nodeId - cloud node id.
 * @returns {Promise<string>} library-relative path ('' for the root).
 */
async function relativePathOf(config, cache, nodeId) {
  const rootId = await resolveRootFolder(config, cache)
  const currentId = resolveAlias(cache, nodeId)
  if (currentId === rootId || nodeId === rootId) return ''
  let rel = cache.paths instanceof Map ? cache.paths.get(currentId) : undefined
  if (rel === undefined) {
    await readCloudTree(config, rootId, rootFolderName(config), cache, true)
    rel = cache.paths instanceof Map ? cache.paths.get(currentId) : undefined
  }
  if (rel === undefined) throw new LibraryError('not_found', '资料库里找不到这个文件或文件夹')
  return rel
}

/** Find one node by id in a loaded tree. */
function findNodeInTree(nodes, nodeId) {
  for (const node of nodes ?? []) {
    if (node.id === nodeId) return node
    if (Array.isArray(node.children)) {
      const nested = findNodeInTree(node.children, nodeId)
      if (nested !== null) return nested
    }
  }
  return null
}

/** Find one cloud node after a fresh tree read; used when metadata matters. */
async function findCloudNodeFresh(config, cache, nodeId) {
  const rootId = await resolveRootFolder(config, cache)
  const tree = await readCloudTree(config, rootId, rootFolderName(config), cache, true)
  const node = findNodeInTree(tree.nodes, resolveAlias(cache, nodeId))
  if (node === null) throw new LibraryError('not_found', '资料库里找不到这个文件或文件夹')
  if (node.type !== 'file') throw new LibraryError('not_a_file', '这不是文件')
  return node
}

/** Find one cloud node (file or folder) after a fresh tree read. */
async function findCloudNodeAnyFresh(config, cache, nodeId) {
  const rootId = await resolveRootFolder(config, cache)
  const tree = await readCloudTree(config, rootId, rootFolderName(config), cache, true)
  const node = findNodeInTree(tree.nodes, resolveAlias(cache, nodeId))
  if (node === null) throw new LibraryError('not_found', '资料库里找不到这个文件或文件夹')
  return node
}

/**
 * Create one cloud folder under the given parent.
 * @param {object} config - row config.
 * @param {object} cache - activation cache.
 * @param {string} parentId - parent folder id (root id for the library root).
 * @param {unknown} rawName - name the user typed.
 * @returns {Promise<{ id: string, name: string }>} the created folder.
 */
async function createCloudFolder(config, cache, parentId, rawName) {
  const name = entryName(rawName)
  const parentRel = await relativePathOf(config, cache, parentId)
  const parentRemote = joinRemote(config, parentRel)
  const siblings = await listRemote(config, parentRemote)
  if (siblings.some(item => isFolderNode(item) && nodeNameOf(item) === name)) {
    throw new LibraryError('already_exists', `已存在同名文件夹：${name}`)
  }
  const targetRemote = joinRemote(config, parentRel === '' ? name : `${parentRel}/${name}`)
  assertOk(await runBdpan(config, 'mkdir', [targetRemote]), `创建“${name}”失败`)
  let hit
  for (let attempt = 0; attempt < 5 && hit === undefined; attempt += 1) {
    if (attempt > 0) await sleep(150 * attempt)
    const entries = await listRemote(config, parentRemote)
    hit = entries.find(item => isFolderNode(item) && nodeNameOf(item) === name)
  }
  const id = nodeIdOf(hit)
  if (id === null) throw new LibraryError('bdpan_failed', `创建“${name}”后没有取到节点 ID`)
  return { id, name }
}

/**
 * Upload one local file by explicit remote path through bdpan.
 * @param {object} config - row config.
 * @param {string} localPath - absolute local file path.
 * @param {string} remoteRel - path relative to /apps/bdpan.
 * @param {boolean} overwrite - pass `--overwrite`.
 * @returns {Promise<{ action: string, fsid: string }>} upload result.
 */
async function uploadViaCli(config, localPath, remoteRel, overwrite) {
  const name = path.posix.basename(remoteRel)
  const args = [localPath, remoteRel]
  if (overwrite) args.push('--overwrite')
  const result = assertOk(await runBdpan(config, 'upload', args, { timeout: BDPAN_TRANSFER_TIMEOUT_MS }), `上传“${name}”失败`)
  const data = result.data ?? result
  const action = typeof data.action === 'string' ? data.action : ''
  const fsid = typeof data.fsid === 'string' && data.fsid !== ''
    ? data.fsid
    : typeof data.fs_id === 'number' && Number.isFinite(data.fs_id) ? String(data.fs_id) : ''
  if (fsid === '') throw new LibraryError('bdpan_failed', `上传“${name}”后没有取到文件 ID`)
  return { action, fsid }
}

/**
 * Upload one file, either as a new file or over an existing node. The request
 * body is written to a private scratch file so Office binaries are not decoded
 * as text.
 * @param {object} config - row config.
 * @param {object} cache - activation cache.
 * @param {{ parentId?: string, name: string, bytes: Buffer | string, nodeId?: string, overwrite?: boolean, localName?: string }} input - upload target.
 * @returns {Promise<{ id: string, name: string }>} the cloud file.
 */
async function uploadCloudBinary(config, cache, input) {
  return withScratch(async directory => {
    const localName = input.localName ?? 'document.bin'
    const localPath = path.join(directory, localName)
    await fs.writeFile(localPath, input.bytes)
    const overwrite = input.overwrite === true || (typeof input.nodeId === 'string' && input.nodeId !== '')
    let relPath
    if (typeof input.nodeId === 'string' && input.nodeId !== '') {
      relPath = await relativePathOf(config, cache, input.nodeId)
    } else {
      const parentRel = typeof input.parentId === 'string' && input.parentId !== ''
        ? await relativePathOf(config, cache, input.parentId)
        : ''
      if (!overwrite) {
        const siblings = await listRemote(config, joinRemote(config, parentRel))
        if (siblings.some(item => !isFolderNode(item) && nodeNameOf(item) === input.name)) {
          throw new LibraryError('already_exists', `已存在同名文件：${input.name}`)
        }
      }
      relPath = parentRel === '' ? input.name : `${parentRel}/${input.name}`
    }
    const remoteRel = joinRemote(config, relPath)
    const replacedId = typeof input.nodeId === 'string' && input.nodeId !== '' ? input.nodeId : ''
    const uploaded = await uploadViaCli(config, localPath, remoteRel, overwrite)
    if (!overwrite && uploaded.action !== 'created') {
      throw new LibraryError('already_exists', `已存在同名文件：${input.name}`)
    }
    if (overwrite && uploaded.action === 'renamed') {
      throw new LibraryError('conflict', `云端存在同名文件，保存“${input.name}”失败`)
    }
    if (replacedId !== '' && replacedId !== uploaded.fsid) {
      recordReplacement(cache, replacedId, uploaded.fsid)
    }
    return { id: uploaded.fsid, name: input.name ?? path.posix.basename(relPath) }
  })
}

/** Upload one Markdown document written as UTF-8 text. */
async function uploadCloudFile(config, cache, input) {
  return uploadCloudBinary(config, cache, {
    ...input,
    bytes: input.content,
    localName: 'document.md',
  })
}

/** Download one remote file to a local destination through bdpan. */
async function downloadRemote(config, remoteRel, localPath) {
  const result = assertOk(
    await runBdpan(config, 'download', [remoteRel, localPath], { timeout: BDPAN_TRANSFER_TIMEOUT_MS }),
    '读取云端文件失败',
  )
  return result
}

/**
 * Download one cloud file and return its text.
 * @param {object} config - row config.
 * @param {object} cache - activation cache.
 * @param {string} nodeId - cloud file id.
 * @returns {Promise<string>} document text.
 */
async function downloadCloudFile(config, cache, nodeId) {
  const relPath = await relativePathOf(config, cache, nodeId)
  return withScratch(async directory => {
    const localPath = path.join(directory, 'document.md')
    await downloadRemote(config, joinRemote(config, relPath), localPath)
    const stat = await fs.stat(localPath).catch(() => undefined)
    if (stat === undefined || stat.size === 0) throw new LibraryError('bdpan_failed', '云端文件下载后为空')
    if (stat.size > MAX_DOCUMENT_BYTES) throw new LibraryError('too_large', '文件过大，无法在页面中打开')
    return fs.readFile(localPath, 'utf8')
  })
}

/**
 * Download one cloud file as bytes with a caller-supplied size limit.
 * @param {object} config - row config.
 * @param {object} cache - activation cache.
 * @param {string} nodeId - cloud file id.
 * @param {number} maxBytes - largest accepted file.
 * @returns {Promise<Buffer>} file bytes.
 */
async function downloadCloudBytes(config, cache, nodeId, maxBytes = MAX_OFFICE_BYTES) {
  const relPath = await relativePathOf(config, cache, nodeId)
  return withScratch(async directory => {
    const localPath = path.join(directory, 'document.bin')
    await downloadRemote(config, joinRemote(config, relPath), localPath)
    const stat = await fs.stat(localPath).catch(() => undefined)
    if (stat === undefined || stat.size === 0) throw new LibraryError('bdpan_failed', '云端文件下载后为空')
    if (stat.size > maxBytes) throw new LibraryError('too_large', `文件超过 ${Math.round(maxBytes / 1024 / 1024)} MB，无法在线打开`)
    return fs.readFile(localPath)
  })
}

/**
 * Download one cloud file straight into a local destination without decoding it.
 * Used by file/folder export so Office binaries stay byte-identical.
 * @param {object} config - row config.
 * @param {object} cache - activation cache.
 * @param {string} nodeId - cloud file id.
 * @param {string} target - absolute local destination.
 * @returns {Promise<number>} bytes written.
 */
async function downloadCloudToTarget(config, cache, nodeId, target) {
  const relPath = await relativePathOf(config, cache, nodeId)
  return withScratch(async directory => {
    const localPath = path.join(directory, 'document.bin')
    await downloadRemote(config, joinRemote(config, relPath), localPath)
    const stat = await fs.stat(localPath).catch(() => undefined)
    if (stat === undefined || stat.size === 0) throw new LibraryError('bdpan_failed', '云端文件下载后为空')
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.copyFile(localPath, target)
    return stat.size
  })
}

/** Link (return_url) of one cloud node, read from its parent listing. */
async function cloudLink(config, cache, nodeId) {
  const node = await findCloudNodeAnyFresh(config, cache, nodeId)
  const parentRel = parentPathOf(node.path)
  const entries = await listRemote(config, joinRemote(config, parentRel))
  const item = entries.find(entry => nodeIdOf(entry) === nodeId)
    ?? entries.find(entry => nodeNameOf(entry) === node.name)
  const url = typeof item?.return_url === 'string' ? item.return_url.trim() : ''
  if (url === '') throw new LibraryError('link_missing', '百度网盘没有返回该文档的链接')
  return url
}

/** Pick a name that does not collide inside the recycle folder. */
function uniqueTrashName(name, taken) {
  if (!taken.has(name)) return name
  const ext = path.posix.extname(name)
  const stem = name.slice(0, name.length - ext.length) || name
  for (let n = 2; n < 1000; n += 1) {
    const candidate = `${stem} (${n})${ext}`
    if (!taken.has(candidate)) return candidate
  }
  return `${stem} (${Date.now()})${ext}`
}

/** Make sure the library root's `_回收站` folder exists. */
async function ensureTrashFolder(config) {
  const rootRemote = rootFolderName(config)
  const entries = await listRemote(config, rootRemote)
  if (entries.some(item => isFolderNode(item) && nodeNameOf(item) === TRASH_DIR_NAME)) return
  assertOk(await runBdpan(config, 'mkdir', [`${rootRemote}/${TRASH_DIR_NAME}`]), `创建“${TRASH_DIR_NAME}”文件夹失败`)
}

/**
 * Delete one file or folder by moving it into the library's `_回收站` folder,
 * so it stays recoverable from Baidu Netdisk. A name collision inside the
 * recycle folder gets a numeric suffix first.
 */
async function moveToRecycle(config, cache, nodeId) {
  const node = await findCloudNodeAnyFresh(config, cache, nodeId)
  let relPath = node.path
  const trashRemote = `${rootFolderName(config)}/${TRASH_DIR_NAME}`
  await ensureTrashFolder(config)
  const trashEntries = await listRemote(config, trashRemote)
  const taken = new Set(trashEntries.map(nodeNameOf))
  const name = path.posix.basename(relPath)
  if (taken.has(name)) {
    const unique = uniqueTrashName(name, taken)
    assertOk(await runBdpan(config, 'rename', [joinRemote(config, relPath), unique]), '删除失败：无法重命名同名文件')
    const parent = parentPathOf(relPath)
    relPath = parent === '' ? unique : `${parent}/${unique}`
  }
  assertOk(await runBdpan(config, 'mv', [joinRemote(config, relPath), trashRemote]), '删除失败')
  return { id: nodeId }
}

/** File name that is safe on the local filesystem yet keeps the original title and extension. */
function safeLocalName(name) {
  const ext = path.extname(name)
  const stem = name.slice(0, name.length - ext.length)
  const safeStem = stem.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/^\.+/, '_').trim() || 'document'
  const safeExt = ext.replace(/[^.\w-]/g, '') || '.bin'
  return `${safeStem.slice(0, 150)}${safeExt}`
}

/** Open one local file in the OS default application without going through a shell. */
async function openInSystemApp(filePath) {
  const options = { timeout: 15000, windowsHide: true, env: childEnvironment() }
  if (process.platform === 'darwin') {
    await execFileAsync('open', [filePath], options)
    return
  }
  if (process.platform === 'win32') {
    await execFileAsync('cmd.exe', ['/c', 'start', '', filePath], options)
    return
  }
  await execFileAsync('xdg-open', [filePath], options)
}

/** Drop one external-editing session and its private local copy. */
async function removeEditSession(cache, nodeId) {
  const session = cache.edits?.get(nodeId)
  if (session === undefined) return
  cache.edits.delete(nodeId)
  await fs.rm(session.dir, { recursive: true, force: true }).catch(() => {})
}

/** Status of an external-editing session, reported with Office preview responses. */
async function editStatusOf(cache, nodeId) {
  const session = cache.edits?.get(nodeId)
  if (session === undefined) return { active: false }
  const stat = await fs.stat(session.path).catch(() => undefined)
  if (stat === undefined) {
    return { active: true, name: session.name, modified: true, missing: true }
  }
  return {
    active: true,
    name: session.name,
    modified: stat.size !== session.size || stat.mtimeMs !== session.mtimeMs,
    missing: false,
  }
}

/** Remove local edit copies older than the retention window (best effort). */
async function cleanupStaleEditDirs() {
  const entries = await fs.readdir(EDIT_ROOT, { withFileTypes: true }).catch(() => [])
  const cutoff = Date.now() - EDIT_STALE_MS
  await Promise.all(entries.map(async entry => {
    if (!entry.isDirectory()) return
    const target = path.join(EDIT_ROOT, entry.name)
    const stat = await fs.stat(target).catch(() => undefined)
    if (stat !== undefined && stat.mtimeMs < cutoff) {
      await fs.rm(target, { recursive: true, force: true }).catch(() => {})
    }
  }))
}

/** Translate an officeKit failure into a message the panel can show. */
function previewKitFailure(error) {
  if (error instanceof LibraryError) return error
  const code = typeof error?.code === 'string' ? error.code : ''
  switch (code) {
    case 'unavailable':
      return new LibraryError('office_unavailable', '当前环境无法预览 Office 文件：Office 引擎不可用')
    case 'invalid-document':
      return new LibraryError('preview_failed', '文件已损坏，或不是受支持的 Office 文档')
    case 'unsupported-format':
      return new LibraryError('preview_failed', '暂不支持该 Office 文件格式')
    case 'input-too-large':
    case 'output-too-large':
      return new LibraryError('too_large', '文件或页面过大，无法在线预览')
    case 'invalid-request':
      return new LibraryError('invalid_page', '页码超出范围，请刷新预览后重试')
    case 'timeout':
      return new LibraryError('preview_timeout', 'Office 文件转换超时，请稍后重试')
    default:
      return new LibraryError('preview_failed', `Office 预览失败：${redact(error instanceof Error ? error.message : String(error))}`)
  }
}

/** Download and cache the source bytes of one cloud Office file. */
async function ensureOfficeSource(config, cache, nodeId, name, force) {
  if (cache.previews === undefined) cache.previews = new Map()
  if (force === true) cache.previews.delete(nodeId)
  let entry = cache.previews.get(nodeId)
  if (entry !== undefined && Date.now() - entry.at > PREVIEW_CACHE_TTL_MS) {
    cache.previews.delete(nodeId)
    entry = undefined
  }
  if (entry === undefined) {
    const bytes = await downloadCloudBytes(config, cache, nodeId, MAX_OFFICE_BYTES)
    const version = createHash('sha256').update(bytes).digest('hex')
    entry = {
      bytes,
      version,
      extension: path.extname(name).slice(1).toLowerCase(),
      name,
      at: Date.now(),
    }
    cache.previews.set(nodeId, entry)
    while (cache.previews.size > PREVIEW_CACHE_ENTRIES) {
      const oldest = cache.previews.keys().next().value
      if (oldest === nodeId) break
      cache.previews.delete(oldest)
    }
  } else {
    entry.at = Date.now()
  }
  return entry
}

/** Source object handed to officeKit for the cached bytes. */
function officeKitSource(entry, nodeId) {
  return {
    key: nodeId,
    version: entry.version,
    bytes: entry.bytes.length,
    read: async (_signal, maxBytes) => {
      if (typeof maxBytes === 'number' && entry.bytes.length > maxBytes) {
        throw new LibraryError('too_large', '文件超过 Office 引擎的输入限制，无法在线预览')
      }
      return { bytes: entry.bytes, version: entry.version }
    },
  }
}

/** Return one cloud PDF file's bytes for the client's PDF.js viewer (no Office conversion). */
async function previewPdfFile(config, cache, request) {
  const nodeId = requireNodeId(request.nodeId)
  const name = typeof request.name === 'string' ? request.name : ''
  if (fileKindOf(name) !== 'pdf') {
    throw new LibraryError('not_pdf', '这不是可预览的 PDF 文件')
  }
  const entry = await ensureOfficeSource(config, cache, nodeId, name, request.force === true)
  return { pdf: entry.bytes, version: entry.version }
}

/** Convert one cloud Office file to PDF through the application's officeKit service. */
async function previewOfficePdf(ctx, config, cache, request) {
  const nodeId = requireNodeId(request.nodeId)
  const name = typeof request.name === 'string' ? request.name : ''
  if (fileKindOf(name) !== 'office') {
    throw new LibraryError('not_office', '这不是可预览的 Office 文件')
  }
  const entry = await ensureOfficeSource(config, cache, nodeId, name, request.force === true)
  const officeKit = typeof ctx?.get === 'function' ? ctx.get('officeKit') : undefined
  if (officeKit === undefined || typeof officeKit.convert !== 'function') {
    throw new LibraryError('office_unavailable', '当前环境无法预览 Office 文件：缺少 Office 转换服务')
  }
  let result
  try {
    result = await officeKit.convert({
      extension: entry.extension,
      priority: 'foreground',
      source: officeKitSource(entry, nodeId),
    })
  } catch (error) {
    throw previewKitFailure(error)
  }
  if (result === null || typeof result !== 'object' || !(result.pdf instanceof Uint8Array)) {
    throw new LibraryError('preview_failed', 'Office 文件转换失败')
  }
  return {
    pdf: Buffer.from(result.pdf),
    version: entry.version,
    missingFonts: Array.isArray(result.missingFonts) ? result.missingFonts : [],
  }
}

/** Render one page of a cloud Office file through the application's officeKit service. */
async function previewOfficePage(ctx, config, cache, request) {
  const nodeId = requireNodeId(request.nodeId)
  const page = Number.isInteger(request.page) && request.page > 0 ? request.page : 1
  const name = typeof request.name === 'string' ? request.name : ''
  if (fileKindOf(name) !== 'office') {
    throw new LibraryError('not_office', '这不是可预览的 Office 文件')
  }
  const entry = await ensureOfficeSource(config, cache, nodeId, name, request.force === true)
  const officeKit = typeof ctx?.get === 'function' ? ctx.get('officeKit') : undefined
  if (officeKit === undefined || typeof officeKit.renderImages !== 'function') {
    throw new LibraryError('office_unavailable', '当前环境无法预览 Office 文件：缺少 Office 转换服务')
  }
  let result
  try {
    result = await officeKit.renderImages({
      extension: entry.extension,
      source: officeKitSource(entry, nodeId),
      pages: [page],
      dpi: PREVIEW_DPI,
      maxImages: 1,
      maxPixels: 16_000_000,
      maxDimension: 4096,
      maxBytes: MAX_PREVIEW_IMAGE_BYTES,
    })
  } catch (error) {
    throw previewKitFailure(error)
  }
  const image = Array.isArray(result?.images) ? result.images[0] : undefined
  if (image === undefined || !(image.png instanceof Uint8Array)) {
    throw new LibraryError('preview_failed', 'Office 文件渲染失败')
  }
  const pageCount = typeof result.pageCount === 'number' && result.pageCount > 0 ? result.pageCount : page
  if (page > pageCount) throw new LibraryError('invalid_page', `页码超出范围：文档共 ${pageCount} 页`)
  return {
    id: nodeId,
    page,
    pageCount,
    width: image.width,
    height: image.height,
    dataUrl: `data:image/png;base64,${Buffer.from(image.png).toString('base64')}`,
    editing: await editStatusOf(cache, nodeId),
  }
}

/** Download one Office file to a private local copy and open it in the default app. */
async function openForEdit(config, cache, request) {
  const nodeId = requireNodeId(request.nodeId)
  if (cache.edits === undefined) cache.edits = new Map()
  let session = cache.edits.get(nodeId)
  let created = false
  if (session !== undefined) {
    const exists = await fs.stat(session.path).then(stat => stat.isFile()).catch(() => false)
    if (!exists) {
      await removeEditSession(cache, nodeId)
      session = undefined
    }
  }
  if (session === undefined) {
    const node = await findCloudNodeFresh(config, cache, nodeId)
    if (fileKindOf(node.name) !== 'office') {
      throw new LibraryError('not_office', '只能编辑 Word、PowerPoint 或 Excel 文件')
    }
    const bytes = await downloadCloudBytes(config, cache, nodeId, MAX_OFFICE_BYTES)
    await fs.mkdir(EDIT_ROOT, { recursive: true, mode: 0o700 }).catch(() => {})
    const dir = await fs.mkdtemp(path.join(EDIT_ROOT, 'edit-'))
    await fs.chmod(dir, 0o700).catch(() => {})
    const localPath = path.join(dir, safeLocalName(node.name))
    await fs.writeFile(localPath, bytes, { mode: 0o600 })
    const stat = await fs.stat(localPath)
    session = {
      nodeId,
      name: node.name,
      path: localPath,
      dir,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      originalHash: createHash('sha256').update(bytes).digest('hex'),
      cloudModifyTime: typeof node.modifyTime === 'number' ? node.modifyTime : undefined,
      cloudSize: typeof node.size === 'number' ? node.size : undefined,
      openedAt: Date.now(),
    }
    cache.edits.set(nodeId, session)
    created = true
  }
  try {
    await openInSystemApp(session.path)
  } catch (error) {
    if (created) await removeEditSession(cache, nodeId)
    throw new LibraryError('open_failed', `无法用本机应用打开文件：${redact(error instanceof Error ? error.message : String(error))}`)
  }
  return {
    active: true,
    name: session.name,
    modified: false,
    localPath: session.path,
  }
}

/** Upload the edited local copy back over the same cloud file. */
async function writeEditedFile(config, cache, request) {
  const nodeId = requireNodeId(request.nodeId)
  const session = cache.edits?.get(nodeId)
  if (session === undefined) {
    throw new LibraryError('no_edit', '没有正在编辑的本地副本，请先点击「用本机应用编辑」')
  }
  const stat = await fs.stat(session.path).catch(() => undefined)
  if (stat === undefined) {
    throw new LibraryError('edit_missing', '本地编辑文件已被移走或删除，请重新打开编辑')
  }
  if (stat.size === 0) throw new LibraryError('bdpan_failed', '本地文件为空，未写回百度网盘')
  if (stat.size > MAX_OFFICE_BYTES) {
    throw new LibraryError('too_large', `文件超过 ${Math.round(MAX_OFFICE_BYTES / 1024 / 1024)} MB，无法写回百度网盘`)
  }
  const bytes = await fs.readFile(session.path)
  const hash = createHash('sha256').update(bytes).digest('hex')
  if (hash === session.originalHash) {
    return { written: false, unchanged: true, name: session.name }
  }
  const node = await findCloudNodeFresh(config, cache, nodeId)
  const cloudChanged =
    (typeof session.cloudModifyTime === 'number' && typeof node.modifyTime === 'number'
      && node.modifyTime !== session.cloudModifyTime)
    || (typeof session.cloudSize === 'number' && typeof node.size === 'number'
      && node.size !== session.cloudSize)
  if (cloudChanged && request.force !== true) {
    throw new LibraryError('conflict', '云端文件在编辑期间已发生变化。如确认覆盖，请选择“仍然覆盖”')
  }
  const uploadName = fileKindOf(node.name) === 'office' ? node.name : session.name
  const remoteRel = joinRemote(config, node.path)
  const uploaded = await uploadViaCli(config, session.path, remoteRel, true)
  if (uploaded.action === 'renamed') {
    throw new LibraryError('conflict', `写回“${uploadName}”时云端返回了意外文件名`)
  }
  if (uploaded.fsid !== nodeId) recordReplacement(cache, nodeId, uploaded.fsid)
  await removeEditSession(cache, nodeId)
  invalidateTree(cache)
  cache.previews?.delete(nodeId)
  return { written: true, unchanged: false, name: uploadName, bytes: bytes.length }
}

/**
 * Run one library operation against Baidu Netdisk storage.
 * @param {object} config - row config.
 * @param {{ current: string | null, tree?: object | null, paths?: Map<string, string>, previews?: Map<string, object>, edits?: Map<string, object> }} cache - per-activation caches.
 * @param {Record<string, unknown>} request - `{ op, ... }` payload.
 * @param {object} ctx - Host plugin context (for the optional officeKit service).
 * @returns {Promise<Record<string, unknown>>} the operation value.
 */
async function operate(config, cache, request, ctx) {
  const op = request.op
  // Setup-guide operations run before any cloud call so a missing CLI or a
  // signed-out account can be reported instead of failing the whole request.
  if (op === 'env') return inspectEnvironment(config)
  if (op === 'loginStart') return beginLogin(config)
  const rootId = await resolveRootFolder(config, cache)
  const rootName = rootFolderName(config)
  switch (op) {
    case 'tree': {
      return readCloudTree(config, rootId, rootName, cache, request.force === true)
    }
    case 'createFolder': {
      const parentId = typeof request.parentId === 'string' && request.parentId !== '' ? request.parentId : rootId
      const created = await createCloudFolder(config, cache, parentId, request.name)
      invalidateTree(cache)
      return { id: created.id, name: created.name }
    }
    case 'createFile': {
      const parentId = typeof request.parentId === 'string' && request.parentId !== '' ? request.parentId : rootId
      const name = markdownName(request.name)
      const created = await uploadCloudFile(config, cache, {
        parentId,
        name,
        content: `# ${name.replace(MARKDOWN_NAME, '')}\n\n`,
      })
      invalidateTree(cache)
      return { id: created.id, name, path: displayPath(request.path) }
    }
    case 'upload': {
      const parentId = typeof request.parentId === 'string' && request.parentId !== '' ? request.parentId : rootId
      const name = entryName(request.name)
      const kind = fileKindOf(name)
      if (kind === null) {
        throw new LibraryError('invalid_name', '只能上传 Markdown、PDF、HTML 或 Word、PowerPoint、Excel 文件（.md/.markdown/.pdf/.html/.htm/.doc/.docx/.xls/.xlsx/.ppt/.pptx）')
      }
      const bytes = request.bytes
      if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) {
        throw new LibraryError('invalid_request', '没有收到文件内容')
      }
      if (bytes.length === 0) throw new LibraryError('invalid_request', '文件内容为空')
      if (bytes.length > MAX_OFFICE_BYTES) {
        throw new LibraryError('too_large', `文件超过 ${Math.round(MAX_OFFICE_BYTES / 1024 / 1024)} MB，暂不支持上传`)
      }
      const created = await uploadCloudBinary(config, cache, {
        parentId,
        name,
        bytes: Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes),
        localName: `upload${path.extname(name).toLowerCase() || '.bin'}`,
      })
      invalidateTree(cache)
      return { id: created.id, name: created.name, kind, parentId, size: bytes.length }
    }
    case 'read': {
      const nodeId = requireNodeId(request.nodeId)
      const content = await downloadCloudFile(config, cache, nodeId)
      return { id: nodeId, content }
    }
    case 'link': {
      const nodeId = requireNodeId(request.nodeId)
      const url = await cloudLink(config, cache, nodeId)
      return { id: nodeId, url }
    }
    case 'save': {
      const nodeId = requireNodeId(request.nodeId)
      const name = markdownName(request.name)
      const content = typeof request.content === 'string' ? request.content : ''
      if (Buffer.byteLength(content, 'utf8') > MAX_DOCUMENT_BYTES) {
        throw new LibraryError('too_large', '内容过大，无法保存')
      }
      const relPath = await relativePathOf(config, cache, nodeId)
      const currentName = path.posix.basename(relPath)
      if (name !== currentName) {
        assertOk(await runBdpan(config, 'rename', [joinRemote(config, relPath), name]), `保存“${name}”失败`)
        invalidateTree(cache)
      }
      const saved = await uploadCloudFile(config, cache, {
        nodeId,
        name,
        content,
      })
      invalidateTree(cache)
      return { id: saved.id, name: saved.name }
    }
    case 'preview': {
      return previewOfficePage(ctx, config, cache, request)
    }
    case 'previewHtml': {
      const nodeId = requireNodeId(request.nodeId)
      const node = await findCloudNodeAnyFresh(config, cache, nodeId)
      if (fileKindOf(node.name) !== 'html') throw new LibraryError('not_html', '这不是可预览的 HTML 文件')
      const content = await downloadCloudFile(config, cache, nodeId)
      return { id: nodeId, content }
    }
    case 'editStatus': {
      const nodeId = requireNodeId(request.nodeId)
      return editStatusOf(cache, nodeId)
    }
    case 'editOpen': {
      return openForEdit(config, cache, request)
    }
    case 'editWrite': {
      return writeEditedFile(config, cache, request)
    }
    case 'editDiscard': {
      const nodeId = requireNodeId(request.nodeId)
      await removeEditSession(cache, nodeId)
      return { id: nodeId, discarded: true }
    }
    case 'export': {
      const dir = exportDirectory(request.dir)
      if (request.kind === 'folder') {
        const folderPath = displayPath(request.path)
        if (folderPath === '') throw new LibraryError('invalid_path', '请选择一个文件夹')
        return exportFolder(config, cache, { dir, folderPath, overwrite: request.overwrite === true })
      }
      const name = exportName(request.name)
      const stat = await fs.stat(dir).catch(() => undefined)
      if (stat === undefined) throw new LibraryError('dir_missing', `目录不存在：${dir}`)
      if (!stat.isDirectory()) throw new LibraryError('dir_invalid', `不是目录：${dir}`)
      const target = path.join(dir, name)
      if (request.overwrite !== true) {
        const exists = await fs.access(target).then(() => true).catch(() => false)
        if (exists) throw new LibraryError('exists', `目标已存在：${target}`)
      }
      if (typeof request.content === 'string') {
        await fs.writeFile(target, request.content, 'utf8')
        return { path: target, name, bytes: Buffer.byteLength(request.content, 'utf8') }
      }
      const bytes = await downloadCloudToTarget(config, cache, requireNodeId(request.nodeId), target)
      return { path: target, name, bytes }
    }
    case 'rename': {
      const nodeId = requireNodeId(request.nodeId)
      const file = request.kind === 'file'
      const relPath = await relativePathOf(config, cache, nodeId)
      const currentName = path.posix.basename(relPath)
      // Markdown keeps its extension rule; PDF/HTML/Office keep their original extension.
      const kind = typeof request.fileKind === 'string' && request.fileKind !== ''
        ? request.fileKind
        : fileKindOf(currentName)
      const name = !file
        ? entryName(request.name)
        : kind === 'markdown'
          ? markdownName(request.name)
          : keepExtensionName(request.name, currentName)
      const result = assertOk(
        await runBdpan(config, 'rename', [joinRemote(config, relPath), name]),
        `重命名“${name}”失败`,
      )
      invalidateTree(cache)
      const renamed = typeof result.new_name === 'string' && result.new_name !== '' ? result.new_name : name
      const editSession = cache.edits?.get(nodeId)
      if (editSession !== undefined) editSession.name = renamed
      return { id: nodeId, name: renamed }
    }
    case 'move': {
      const nodeId = requireNodeId(request.nodeId)
      const parentId = requireNodeId(request.parentId)
      if (nodeId === parentId) throw new LibraryError('invalid_move', '不能把节点移动到它自己里面')
      const sourceRel = await relativePathOf(config, cache, nodeId)
      const targetRel = await relativePathOf(config, cache, parentId)
      if (sourceRel === '') throw new LibraryError('invalid_move', '不能移动资料库根目录')
      if (targetRel === sourceRel || targetRel.startsWith(`${sourceRel}/`)) {
        throw new LibraryError('invalid_move', '不能把节点移动到它自己里面')
      }
      if (parentPathOf(sourceRel) === targetRel) return { id: nodeId, parentId }
      assertOk(await runBdpan(config, 'mv', [joinRemote(config, sourceRel), joinRemote(config, targetRel)]), '移动失败')
      invalidateTree(cache)
      return { id: nodeId, parentId }
    }
    case 'delete': {
      const nodeId = requireNodeId(request.nodeId)
      await moveToRecycle(config, cache, nodeId)
      invalidateTree(cache)
      cache.previews?.delete(nodeId)
      await removeEditSession(cache, nodeId)
      return { id: nodeId }
    }
    default:
      throw new LibraryError('unknown_op', '不支持的操作')
  }
}

/* ------------------------------------------------------------------ *
 * 模型侧工具：list / read / write
 *
 * 与 UI 共用同一批底层函数（resolveRootFolder / readCloudTree /
 * uploadCloudFile / downloadCloudFile），不另写一套操作逻辑；
 * 区别只在寻址方式：工具用「相对资料库根目录的路径」，UI 用节点 ID。
 * 这里不使用 @deepseek-ai/dsh-tools 的 defineTool：本插件是 link 到 profile
 * 的本地包，不保证能解析到应用内置依赖，因此直接构造 register 需要的定义。
 * ------------------------------------------------------------------ */

/** 工具结果按纯文本回给模型，避免大对象撑上下文。 */
function toolText(text) {
  return [{ type: 'text', text }]
}

/** 展开 `~`，要求绝对路径。 */
function exportDirectory(value) {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (raw === '') throw new LibraryError('dir_required', '请填写保存目录')
  const expanded = raw === '~'
    ? os.homedir()
    : raw.startsWith('~/') ? path.join(os.homedir(), raw.slice(2)) : raw
  if (!path.isAbsolute(expanded)) throw new LibraryError('dir_invalid', '请填写绝对路径，例如 ~/Downloads')
  return path.normalize(expanded)
}

/** 只取文件名部分，拒绝路径穿越。 */
function exportName(value) {
  const raw = typeof value === 'string' ? value.trim() : ''
  const base = path.basename(raw)
  if (base === '' || base === '.' || base === '..' || base.includes('\0')) {
    throw new LibraryError('name_invalid', '文件名不合法')
  }
  return base
}

/**
 * 把一个云端文件夹递归导出到本地：保留子目录结构与文件名。
 * @param {object} config - row config.
 * @param {object} cache - activation cache (tree + root id).
 * @param {{ dir: string, folderPath: string, overwrite: boolean }} options - target.
 * @returns {Promise<{ path: string, files: number, bytes: number }>} export summary.
 */
async function exportFolder(config, cache, options) {
  const { dir, folderPath, overwrite } = options
  const tree = await readCloudTree(config, await resolveRootFolder(config, cache), rootFolderName(config), cache, true)
  const node = findByPath(tree, folderPath)
  if (node === null) throw new LibraryError('not_found', `资料库里没有这个文件夹：${folderPath}`)
  if (node.type !== 'folder') throw new LibraryError('not_a_folder', `这不是文件夹：${folderPath}`)
  const rootDir = dir
  const rootStat = await fs.stat(rootDir).catch(() => undefined)
  if (rootStat !== undefined && !rootStat.isDirectory()) {
    throw new LibraryError('dir_invalid', `不是目录：${rootDir}`)
  }
  const items = []
  const collect = (entry, prefix) => {
    for (const child of entry.children ?? []) {
      const relative = prefix === '' ? child.name : path.join(prefix, child.name)
      if (child.type === 'folder') {
        collect(child, relative)
        continue
      }
      items.push({ nodeId: child.id, relative })
    }
  }
  collect(node, '')
  if (items.length === 0) throw new LibraryError('empty_folder', '这个文件夹里没有可导出的文件')
  const targets = items.map(item => path.join(rootDir, item.relative))
  if (!overwrite) {
    for (const target of targets) {
      const exists = await fs.access(target).then(() => true).catch(() => false)
      if (exists) throw new LibraryError('exists', `目标已存在：${target}（可勾选覆盖）`)
    }
  }
  let bytes = 0
  for (const item of items) {
    const target = path.join(rootDir, item.relative)
    bytes += await downloadCloudToTarget(config, cache, item.nodeId, target)
  }
  return { path: rootDir, files: items.length, bytes }
}

/** 可读的字节数。 */
function formatSize(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/**
 * 在一棵已读出的资料库里按相对路径找节点，路径区分大小写优先、忽略大小写兜底。
 * @param {{ nodes: object[] }} tree - readCloudTree 的结果。
 * @param {string} relativePath - 形如 `子目录/文件.md`。
 * @returns {object | null} 命中的节点。
 */
function findByPath(tree, relativePath) {
  const segments = displayPath(relativePath).split('/').filter(part => part !== '')
  if (segments.length === 0) return null
  let level = tree.nodes
  let current = null
  for (let index = 0; index < segments.length; index += 1) {
    const name = segments[index]
    const match = level.find(entry => entry.name === name)
      ?? level.find(entry => entry.name.toLowerCase() === name.toLowerCase())
    if (match === undefined) return null
    current = match
    if (index < segments.length - 1) {
      if (current.type !== 'folder') return null
      level = current.children
    }
  }
  return current
}

/**
 * 列出目录子项，供 baidu_library_list 使用。
 * @param {object[]} nodes - 当前层的节点。
 * @param {string} prefix - 当前目录的相对路径。
 * @param {number} depth - 继续展开的目录层数；0 表示只列直接子项。
 */
function describeEntries(nodes, prefix, depth = 0) {
  const lines = []
  for (const node of nodes) {
    const entryPath = prefix === '' ? node.name : `${prefix}/${node.name}`
    if (node.type === 'folder') {
      lines.push(`[目录] ${entryPath}/（${node.children.length} 项）`)
      if (depth > 0) lines.push(...describeEntries(node.children, entryPath, depth - 1))
      continue
    }
    const size = formatSize(node.size)
    const label = node.kind === 'office' ? '[Office]' : node.kind === 'pdf' ? '[PDF]' : node.kind === 'html' ? '[HTML]' : '[Markdown]'
    lines.push(`${label} ${entryPath}${size === '' ? '' : `（${size}）`}`)
  }
  return lines
}

/**
 * 把路径解析到「父文件夹 ID + 文件名」。
 * 缺失的中间目录默认报错（并提示资料库其他位置已存在的同名目录），
 * 只有显式传 createDirs=true 才会创建。
 * @param {object} config - row config.
 * @param {object} cache - activation cache.
 * @param {string} relativePath - 目标文件路径。
 * @param {{ createDirs?: boolean }} [options] - 缺失目录处理方式。
 * @returns {Promise<{ parentId: string, name: string, path: string, createdDirs: string[] }>} 上传位置。
 */
async function resolveWriteTarget(config, cache, relativePath, options = {}) {
  const createDirs = options.createDirs === true
  const segments = displayPath(relativePath).split('/').filter(part => part !== '')
  if (segments.length === 0) throw new LibraryError('invalid_path', '路径不能为空')
  const fileName = markdownName(segments[segments.length - 1])
  const rootId = await resolveRootFolder(config, cache)
  const tree = await readCloudTree(config, rootId, rootFolderName(config), cache)
  let parentId = rootId
  let level = tree.nodes
  const folders = segments.slice(0, -1)
  const createdDirs = []
  for (let index = 0; index < folders.length; index += 1) {
    const folder = folders[index]
    const hit = level.find(node => node.type === 'folder' && node.name === folder)
      ?? level.find(node => node.type === 'folder'
        && node.name.toLowerCase() === folder.toLowerCase())
    if (hit !== undefined) {
      parentId = hit.id
      level = hit.children
      continue
    }
    const missingPath = folders.slice(0, index + 1).join('/')
    if (!createDirs) {
      const wanted = folder.toLowerCase()
      const candidates = []
      const scan = nodes => {
        for (const node of nodes) {
          if (node.type !== 'folder') continue
          if (node.name.toLowerCase() === wanted) candidates.push(node.path)
          scan(node.children)
        }
      }
      scan(tree.nodes)
      const hint = candidates.length > 0
        ? `；资料库其他位置已存在同名文件夹：${candidates.map(path => `${path}/`).join('、')}`
        : ''
      throw new LibraryError('directory_not_found',
        `目录不存在：${missingPath}/${hint}。请先确认目标目录；如确认新建该目录，请传 createDirs=true`)
    }
    const created = await createCloudFolder(config, cache, parentId, folder)
    parentId = created.id
    createdDirs.push(missingPath)
    level = []
  }
  const folderPath = folders.join('/')
  return {
    parentId,
    name: fileName,
    path: folderPath === '' ? fileName : `${folderPath}/${fileName}`,
    createdDirs,
  }
}

/** 把工具内部失败翻成模型可读的错误。 */
function toolFailure(error) {
  if (error instanceof LibraryError) return new Error(`${error.code}: ${error.message}`)
  return new Error(`internal: ${redact(error instanceof Error ? error.message : String(error))}`)
}

/** 一次工具调用共用：解析根目录、读出整棵树、再按路径定位。 */
async function withTree(config, cache, run) {
  const rootId = await resolveRootFolder(config, cache)
  const tree = await readCloudTree(config, rootId, rootFolderName(config), cache)
  return run(tree)
}

/**
 * 注册资料库的三个模型侧工具（list / read / write）。
 * @param {{ tools: { register: Function } }} ctx - Host plugin context.
 * @param {object} config - row config.
 * @param {object} cache - activation cache.
 * @returns {Array<unknown>} ctx.tools.register 返回的 disposer。
 */
function registerLibraryTools(ctx, config, cache) {
  const disposers = []

  disposers.push(ctx.tools.register({
    name: 'baidu_library_list',
    description: '列出「我的资料库」（存储在百度网盘「我的应用数据 / bdpan / 我的资料库」）某个目录的直接子项，包含文件夹、Markdown、PDF、HTML 与 Office 文件。'
      + '传 depth（1-8）可同时展开下层目录，方便一次看清嵌套目录结构（如 中间件/清结算）。'
      + '写文档前建议先用本工具确认目标目录已存在，避免误建同名文件夹。'
      + 'Markdown 的相对路径可用于 baidu_library_read 与 baidu_library_write；PDF、HTML 与 Office 文件只能在页面里预览。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: {
          type: 'string',
          description: '相对资料库根目录的目录路径，如 `架构讨论`；省略或空字符串表示根目录。',
        },
        depth: {
          type: 'integer',
          minimum: 0,
          maximum: 8,
          description: '向下展开的目录层数，默认 0 只列直接子项；传 1 会同时列出所有直接子目录的内容，以此类推。',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string' },
          entries: { type: 'array', items: { type: 'string' } },
        },
        required: ['path', 'entries'],
      },
      render: (_args, value) => toolText(value.entries.length === 0
        ? `资料库目录为空：${value.path === '' ? '/' : value.path}`
        : value.entries.join('\n')),
    },
    async execute(args) {
      try {
        const folderPath = displayPath(args.path)
        const depth = args.depth === undefined ? 0 : args.depth
        if (!Number.isInteger(depth) || depth < 0 || depth > 8) {
          throw new LibraryError('invalid_argument', 'depth 必须是 0 到 8 的整数')
        }
        return await withTree(config, cache, tree => {
          if (folderPath === '') {
            return { path: '', entries: describeEntries(tree.nodes, '', depth) }
          }
          const node = findByPath(tree, folderPath)
          if (node === null) {
            throw new LibraryError('not_found', `资料库里没有这个目录：${folderPath}`)
          }
          if (node.type !== 'folder') {
            throw new LibraryError('not_a_folder', `这是文档不是目录：${folderPath}`)
          }
          return { path: folderPath, entries: describeEntries(node.children, folderPath, depth) }
        })
      } catch (error) {
        throw toolFailure(error)
      }
    },
  }))

  disposers.push(ctx.tools.register({
    name: 'baidu_library_read',
    description: '读取「我的资料库」里一篇 Markdown 文档的正文。'
      + `超过 ${MAX_TOOL_DOCUMENT_CHARS} 字符时截断并标记 truncated。`,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: {
          type: 'string',
          description: '相对资料库根目录的文件路径，如 `架构讨论/纪要.md`；不要带前导斜杠。',
        },
      },
      required: ['path'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string' },
          content: { type: 'string' },
          truncated: { type: 'boolean' },
          chars: { type: 'integer' },
        },
        required: ['path', 'content', 'truncated', 'chars'],
      },
      render: (_args, value) => toolText(value.truncated
        ? `${value.content}\n\n…（已截断，原文 ${value.chars} 字符）`
        : value.content),
    },
    async execute(args) {
      try {
        const filePath = displayPath(args.path)
        return await withTree(config, cache, async tree => {
          const node = findByPath(tree, filePath)
          if (node === null) throw new LibraryError('not_found', `资料库里没有这个文档：${filePath}`)
          if (node.type !== 'file') throw new LibraryError('not_a_file', `这是目录不是文档：${filePath}`)
          if (node.kind !== 'markdown') {
            throw new LibraryError('not_markdown', `这不是 Markdown 文件，只能在资料库页面里预览，不能读取正文：${filePath}`)
          }
          const content = await downloadCloudFile(config, cache, node.id)
          const truncated = content.length > MAX_TOOL_DOCUMENT_CHARS
          return {
            path: filePath,
            content: truncated ? content.slice(0, MAX_TOOL_DOCUMENT_CHARS) : content,
            truncated,
            chars: content.length,
          }
        })
      } catch (error) {
        throw toolFailure(error)
      }
    },
  }))

  disposers.push(ctx.tools.register({
    name: 'baidu_library_write',
    description: '把 Markdown 正文写入「我的资料库」：默认只新建，文档已存在时失败；'
      + '传 mode=overwrite 才覆盖。缺失的中间目录默认拒绝创建并返回已存在的同名目录候选；'
      + '确认要在新目录下写入时传 createDirs=true。内容超过 1 MiB 时拒写。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: {
          type: 'string',
          description: '相对资料库根目录的文件路径，如 `架构讨论/纪要.md`；不带扩展名时自动补 .md。',
        },
        content: { type: 'string', description: '完整的 Markdown 正文。' },
        mode: {
          type: 'string',
          enum: ['create', 'overwrite'],
          description: 'create（默认）只新建；overwrite 覆盖同名文档。',
        },
        createDirs: {
          type: 'boolean',
          description: '默认 false：路径中缺失的目录会报错并提示同名目录；只有确认新建这些目录时才传 true。',
        },
      },
      required: ['path', 'content'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string' },
          nodeId: { type: 'string' },
          bytes: { type: 'integer' },
          mode: { type: 'string' },
          createdDirs: { type: 'array', items: { type: 'string' } },
        },
        required: ['path', 'nodeId', 'bytes', 'mode'],
      },
      render: (_args, value) => toolText(
        `已${value.mode === 'created' ? '新建' : '覆盖'}：${value.path}（${formatSize(value.bytes)}）`
        + (Array.isArray(value.createdDirs) && value.createdDirs.length > 0
          ? `\n新建目录：${value.createdDirs.join('、')}`
          : ''),
      ),
    },
    async execute(args) {
      try {
        const content = typeof args.content === 'string' ? args.content : ''
        if (Buffer.byteLength(content, 'utf8') > MAX_DOCUMENT_BYTES) {
          throw new LibraryError('too_large', '内容过大（超过 1 MiB），无法保存')
        }
        const target = await resolveWriteTarget(config, cache, args.path, { createDirs: args.createDirs === true })
        return await withTree(config, cache, async tree => {
          const existing = findByPath(tree, target.path)
          if (existing !== null && existing.type !== 'file') {
            throw new LibraryError('not_a_file', `同名目录已存在：${target.path}`)
          }
          if (existing !== null && args.mode !== 'overwrite') {
            throw new LibraryError('already_exists',
              `文档已存在：${target.path}（覆盖请传 mode=overwrite）`)
          }
          const saved = await uploadCloudFile(config, cache, {
            parentId: target.parentId,
            name: target.name,
            content,
            nodeId: existing === null ? undefined : existing.id,
          })
          invalidateTree(cache)
          return {
            path: existing === null ? target.path : existing.path,
            nodeId: saved.id,
            bytes: Buffer.byteLength(content, 'utf8'),
            mode: existing === null ? 'created' : 'overwritten',
            createdDirs: target.createdDirs,
          }
        })
      } catch (error) {
        throw toolFailure(error)
      }
    },
  }))

  return disposers
}

/** No-store JSON response carrying one library result. */
function jsonResponse(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

/**
 * Answer one authenticated library request.
 * @param {object} config - row config.
 * @param {object} cache - per-activation caches.
 * @param {Request} request - authenticated Fetch request.
 * @param {object} ctx - Host plugin context.
 * @returns {Promise<Response>} JSON result.
 */
async function handleRequest(config, cache, request, ctx) {
  if (request.method !== 'POST') {
    return new Response('method not allowed', { status: 405, headers: { allow: 'POST' } })
  }
  const contentType = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  if (contentType === 'application/octet-stream') {
    try {
      const headerLength = Number(request.headers.get('content-length') ?? '')
      if (Number.isFinite(headerLength) && headerLength > MAX_OFFICE_BYTES) {
        throw new LibraryError('too_large', `文件超过 ${Math.round(MAX_OFFICE_BYTES / 1024 / 1024)} MB，暂不支持上传`)
      }
      const parentId = request.headers.get('x-baidu-library-parent-id') ?? ''
      const rawName = request.headers.get('x-baidu-library-name') ?? ''
      let name = ''
      try {
        name = decodeURIComponent(rawName)
      } catch {
        throw new LibraryError('invalid_request', '文件名格式不正确')
      }
      const bytes = Buffer.from(await request.arrayBuffer())
      return jsonResponse({
        ok: true,
        value: await operate(config, cache, { op: 'upload', parentId, name, bytes }, ctx),
      })
    } catch (error) {
      return errorResponse(error)
    }
  }
  let payload
  try {
    payload = await request.json()
  } catch {
    return jsonResponse({ ok: false, error: { code: 'invalid_request', message: '请求格式不正确' } })
  }
  if (payload === null || typeof payload !== 'object') {
    return jsonResponse({ ok: false, error: { code: 'invalid_request', message: '请求格式不正确' } })
  }
  if (payload.op === 'previewPdf') {
    try {
      const requestName = typeof payload.name === 'string' ? payload.name : ''
      const result = fileKindOf(requestName) === 'pdf'
        ? await previewPdfFile(config, cache, payload)
        : await previewOfficePdf(ctx, config, cache, payload)
      return new Response(result.pdf, {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-length': String(result.pdf.length),
          'cache-control': 'no-store',
          'x-baidu-library-version': result.version,
        },
      })
    } catch (error) {
      return errorResponse(error)
    }
  }
  try {
    return jsonResponse({ ok: true, value: await operate(config, cache, payload, ctx) })
  } catch (error) {
    return errorResponse(error)
  }
}

/** One JSON failure response carrying a user-facing reason. */
function errorResponse(error) {
  const known = error instanceof LibraryError
  return jsonResponse({
    ok: false,
    error: {
      code: known ? error.code : 'internal',
      message: known ? error.message : `操作失败：${redact(error instanceof Error ? error.message : String(error))}`,
    },
  })
}

/**
 * Register the authenticated library route on Connection's `/api` channel.
 * @param {import('@deepseek-ai/cordis').Context} ctx - Host plugin context.
 * @param {{ rootFolderName?: string, binaryPath?: string } | undefined} config - row config.
 */
export function apply(ctx, config) {
  const cache = { current: null, tree: null, treeAt: 0, paths: new Map(), aliases: new Map(), previews: new Map(), edits: new Map() }
  void cleanupStaleEditDirs().catch(() => {})
  ctx.effect(() => {
    const registration = ctx.connection.fetch.register({
      path: ROUTE_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: request => handleRequest(config ?? {}, cache, request, ctx),
    })
    return () => {
      void Promise.resolve(registration).then(dispose => (typeof dispose === 'function' ? dispose() : undefined))
    }
  }, 'baidu-library: authenticated library route')
  ctx.effect(() => {
    const disposers = registerLibraryTools(ctx, config ?? {}, cache)
    return () => {
      for (const dispose of disposers) {
        if (typeof dispose === 'function') dispose()
      }
    }
  }, 'baidu-library: agent tools')
}
