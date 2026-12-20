import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'

export const CURRENT_VERSION = '2.3.7'

export interface UpdateManifest {
  version: string
  releaseDate?: string | undefined
  minSupportedVersion?: string | undefined
  mandatory?: boolean | undefined
  downloadUrl: string
  /** Mirror of the same installer, tried when {@link downloadUrl} fails. */
  backupDownloadUrl?: string | undefined
  sha256?: string | undefined
  fileSize?: number | undefined
  patchUrl?: string | undefined
  changelog: string[] | string
}

export interface CheckUpdateResult {
  hasUpdate: boolean
  currentVersion: string
  latestVersion?: string | undefined
  releaseDate?: string | undefined
  downloadUrl?: string | undefined
  backupDownloadUrl?: string | undefined
  changelog?: string[] | string | undefined
  mandatory?: boolean | undefined
  fileSize?: number | undefined
  sha256?: string | undefined
  error?: string | undefined
}

export interface DownloadProgress {
  status: 'idle' | 'downloading' | 'downloaded' | 'error'
  pct: number
  downloadedBytes: number
  totalBytes: number
  error?: string | undefined
  filePath?: string | undefined
}

/**
 * Compare two semver strings: '1.0.1' vs '1.0.0'.
 * Returns:
 *  1 if a > b
 * -1 if a < b
 *  0 if a === b
 */
export function compareSemver(a: string, b: string): number {
  const cleanA = a.replace(/^v/, '').split('.').map(n => parseInt(n, 10) || 0)
  const cleanB = b.replace(/^v/, '').split('.').map(n => parseInt(n, 10) || 0)
  const maxLen = Math.max(cleanA.length, cleanB.length)

  for (let i = 0; i < maxLen; i++) {
    const numA = cleanA[i] ?? 0
    const numB = cleanB[i] ?? 0
    if (numA > numB) return 1
    if (numA < numB) return -1
  }
  return 0
}

let cachedCheckResult: CheckUpdateResult | null = null
let currentProgress: DownloadProgress = {
  status: 'idle',
  pct: 0,
  downloadedBytes: 0,
  totalBytes: 0,
}

export function getCachedUpdate(): CheckUpdateResult {
  if (cachedCheckResult) {
    return cachedCheckResult
  }
  return {
    hasUpdate: false,
    currentVersion: CURRENT_VERSION,
  }
}

export function getDownloadStatus(): DownloadProgress {
  if (currentProgress.status === 'downloaded' && (!currentProgress.filePath || !existsSync(currentProgress.filePath))) {
    currentProgress = {
      status: 'idle',
      pct: 0,
      downloadedBytes: 0,
      totalBytes: 0,
    }
  }
  return currentProgress
}

export const DEFAULT_UPDATE_URLS = [
  'https://ukapi.cc/downloads/latest.json',
  'https://raw.githubusercontent.com/wensheng-ai/mowan-agent-releases/main/releases/latest.json',
  'https://cdn.jsdelivr.net/gh/wensheng-ai/mowan-agent-releases@main/releases/latest.json',
]

function fetchSingleUrl(updateUrl: string): Promise<CheckUpdateResult> {
  return new Promise<CheckUpdateResult>((resolve) => {
    try {
      const client = updateUrl.startsWith('https') ? https : http
      const req = client.get(updateUrl, { timeout: 6000 }, (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          void fetchSingleUrl(res.headers.location).then(resolve)
          return
        }

        if (res.statusCode !== 200) {
          resolve({
            hasUpdate: false,
            currentVersion: CURRENT_VERSION,
            error: `Update server returned status ${res.statusCode}`,
          })
          return
        }

        let body = ''
        res.on('data', (chunk) => { body += chunk })
        res.on('end', () => {
          try {
            const manifest = JSON.parse(body) as UpdateManifest
            const hasUpdate = compareSemver(manifest.version, CURRENT_VERSION) > 0

            const result: CheckUpdateResult = {
              hasUpdate,
              currentVersion: CURRENT_VERSION,
              latestVersion: manifest.version,
              releaseDate: manifest.releaseDate,
              downloadUrl: manifest.downloadUrl,
              backupDownloadUrl: manifest.backupDownloadUrl,
              changelog: manifest.changelog,
              mandatory: Boolean(manifest.mandatory),
              fileSize: manifest.fileSize,
              sha256: manifest.sha256,
            }
            resolve(result)
          } catch (err) {
            resolve({
              hasUpdate: false,
              currentVersion: CURRENT_VERSION,
              error: `Invalid manifest format: ${String(err)}`,
            })
          }
        })
      })

      req.on('error', (err) => {
        resolve({
          hasUpdate: false,
          currentVersion: CURRENT_VERSION,
          error: `Network error: ${err.message}`,
        })
      })

      req.on('timeout', () => {
        req.destroy()
        resolve({
          hasUpdate: false,
          currentVersion: CURRENT_VERSION,
          error: 'Update check timed out',
        })
      })
    } catch (err) {
      resolve({
        hasUpdate: false,
        currentVersion: CURRENT_VERSION,
        error: String(err),
      })
    }
  })
}

export async function checkForUpdate(overrideUrl?: string): Promise<CheckUpdateResult> {
  const validOverride = typeof overrideUrl === 'string' && overrideUrl ? overrideUrl : undefined
  const candidates = validOverride
    ? [validOverride]
    : process.env.MOWAN_UPDATE_URL
      ? [process.env.MOWAN_UPDATE_URL]
      : DEFAULT_UPDATE_URLS

  let lastResult: CheckUpdateResult = {
    hasUpdate: false,
    currentVersion: CURRENT_VERSION,
  }

  for (const url of candidates) {
    const res = await fetchSingleUrl(url)
    lastResult = res
    if (!res.error) {
      cachedCheckResult = res
      return res
    }
  }

  cachedCheckResult = lastResult
  return lastResult
}

/**
 * Download the installer, falling back to the manifest's mirror address.
 * A dead primary address leaves progress in `error` only after every candidate fails.
 * @param downloadUrl - Primary installer address.
 * @param expectedSha256 - Digest the installer must match, defaulting to the cached check result's.
 * @param backupDownloadUrl - Mirror of the same installer, tried when the primary fails.
 */
export function startDownload(downloadUrl: string, expectedSha256?: string, backupDownloadUrl?: string): void {
  if (currentProgress.status === 'downloading') {
    return
  }

  const resolvedSha256 = expectedSha256 ?? cachedCheckResult?.sha256
  const versionTag = cachedCheckResult?.latestVersion?.replace(/[^a-zA-Z0-9._-]/g, '_')
  const fileName = versionTag ? `Mowan-Agent-Setup-${versionTag}.exe` : 'Mowan-Agent-Setup.exe'
  const candidates = backupDownloadUrl && backupDownloadUrl !== downloadUrl
    ? [downloadUrl, backupDownloadUrl]
    : [downloadUrl]

  const tmpDir = path.join(os.tmpdir(), 'mowan-update')
  if (!existsSync(tmpDir)) {
    mkdirSync(tmpDir, { recursive: true })
  }
  for (const entry of readdirSync(tmpDir)) {
    if (entry.endsWith('.exe')) {
      try { unlinkSync(path.join(tmpDir, entry)) } catch { /* ignore */ }
    }
  }
  const destPath = path.join(tmpDir, fileName)

  currentProgress = {
    status: 'downloading',
    pct: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    filePath: destPath,
  }

  let attempt = 0
  const failures: string[] = []

  function fail(error: string, from: number): void {
    if (from !== attempt) {
      return
    }
    failures.push(error)
    if (attempt + 1 >= candidates.length) {
      currentProgress = {
        status: 'error',
        pct: 0,
        downloadedBytes: 0,
        totalBytes: 0,
        error: [...new Set(failures)].join(' / '),
      }
      return
    }
    attempt += 1
    currentProgress = {
      status: 'downloading',
      pct: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      filePath: destPath,
    }
    executeDownload(candidates[attempt] as string, 0, attempt)
  }

  function executeDownload(targetUrl: string, redirectCount: number, id: number): void {
    if (redirectCount > 5) {
      fail('Too many redirects during download', id)
      return
    }

    const client = targetUrl.startsWith('https') ? https : http
    const req = client.get(targetUrl, {
      headers: {
        'User-Agent': 'Mowan-Agent-Updater/1.0',
      },
    }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        executeDownload(res.headers.location, redirectCount + 1, id)
        return
      }

      if (res.statusCode !== 200) {
        fail(`Download failed with HTTP ${res.statusCode}`, id)
        return
      }

      const totalBytes = parseInt(res.headers['content-length'] ?? '0', 10) || 0
      if (id === attempt) {
        currentProgress.totalBytes = totalBytes
      }

      const fileStream = createWriteStream(destPath)
      const hash = createHash('sha256')
      let downloaded = 0

      res.on('data', (chunk: Buffer) => {
        if (id !== attempt) {
          return
        }
        downloaded += chunk.length
        hash.update(chunk)
        fileStream.write(chunk)
        currentProgress.downloadedBytes = downloaded
        if (totalBytes > 0) {
          currentProgress.pct = Math.min(99, Math.round((downloaded / totalBytes) * 100))
        }
      })

      res.on('end', () => {
        fileStream.end(() => {
          if (id !== attempt) {
            return
          }
          const computedSha = hash.digest('hex').toLowerCase()
          if (resolvedSha256 && resolvedSha256.toLowerCase() !== computedSha) {
            try { unlinkSync(destPath) } catch { /* ignore */ }
            fail(`SHA-256 verification failed! Expected ${resolvedSha256}, got ${computedSha}`, id)
            return
          }

          currentProgress = {
            status: 'downloaded',
            pct: 100,
            downloadedBytes: downloaded,
            totalBytes,
            filePath: destPath,
          }
        })
      })

      res.on('error', (err) => {
        fileStream.close()
        fail(err.message, id)
      })
    })

    req.on('error', (err) => {
      fail(err.message, id)
    })
  }

  executeDownload(candidates[0] as string, 0, 0)
}

function launchInstallerAndExit(filePath: string): void {
  try {
    if (process.platform === 'win32') {
      // Use WMI Win32_Process.Create via PowerShell to decouple the installer from our process tree.
      // Otherwise, the installer's internal `taskkill /F /IM Mowan-Agent.exe /T` would kill the installer itself as a child process!
      const cmdLine = `\"${filePath}\" --upgrade --silent`
      const psScript = `(Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine = '${cmdLine.replace(/'/g, "''")}'}).ReturnValue`
      let launchedViaWmi = false
      try {
        const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
          windowsHide: true,
          timeout: 5000,
        })
        const returnCode = res.stdout ? res.stdout.toString().trim() : ''
        if (returnCode === '0') {
          launchedViaWmi = true
        }
      } catch {
        // ignore and fallback
      }

      if (!launchedViaWmi) {
        const child = spawn(filePath, ['--upgrade', '--silent'], {
          detached: true,
          stdio: 'ignore',
        })
        child.unref()
      }
    } else {
      const child = spawn(filePath, ['--upgrade', '--silent'], {
        detached: true,
        stdio: 'ignore',
      })
      child.unref()
    }

    // Gracefully exit host process after 1.5 seconds so installer can overwrite files
    setTimeout(() => {
      process.exit(0)
    }, 1500)
  } catch (err) {
    console.error('Failed to launch installer:', err)
  }
}

export function applyAndRestart(): { success: boolean; error?: string } {
  const filePath = currentProgress.filePath
  if (currentProgress.status !== 'downloaded' || !filePath || !existsSync(filePath)) {
    currentProgress = {
      status: 'idle',
      pct: 0,
      downloadedBytes: 0,
      totalBytes: 0,
    }
    return { success: false, error: '安装程序文件不存在或未完成下载' }
  }

  const expectedSha256 = cachedCheckResult?.sha256
  if (expectedSha256) {
    const computedSha = createHash('sha256').update(readFileSync(filePath)).digest('hex').toLowerCase()
    if (computedSha !== expectedSha256.toLowerCase()) {
      try { unlinkSync(filePath) } catch { /* ignore */ }
      currentProgress = {
        status: 'idle',
        pct: 0,
        downloadedBytes: 0,
        totalBytes: 0,
      }
      return { success: false, error: '安装包 SHA-256 校验与最新版本不一致，请重新下载' }
    }
  }

  try {
    // Defer installer launch slightly to allow the HTTP response to be flushed cleanly across the socket
    const targetPath = filePath
    setTimeout(() => {
      launchInstallerAndExit(targetPath)
    }, 800)

    return { success: true }
  } catch (err) {
    return { success: false, error: `启动更新程序失败: ${String(err)}` }
  }
}
