import { useState, useEffect, useCallback } from 'react'

export interface UpdateInfo {
  hasUpdate: boolean
  currentVersion: string
  latestVersion?: string
  releaseDate?: string
  downloadUrl?: string
  backupDownloadUrl?: string
  changelog?: string[] | string
  mandatory?: boolean
  fileSize?: number
  error?: string
}

export interface DownloadProgress {
  status: 'idle' | 'downloading' | 'downloaded' | 'error'
  pct: number
  downloadedBytes: number
  totalBytes: number
  error?: string
  filePath?: string
}

let globalUpdateInfo: UpdateInfo = {
  hasUpdate: false,
  currentVersion: '2.2.2',
}

let globalProgress: DownloadProgress = {
  status: 'idle',
  pct: 0,
  downloadedBytes: 0,
  totalBytes: 0,
}

const listeners = new Set<() => void>()

function notifyListeners() {
  listeners.forEach(fn => fn())
}

let isChecking = false

export async function fetchUpdateCheck(force = false): Promise<UpdateInfo> {
  if (isChecking) return globalUpdateInfo
  isChecking = true
  notifyListeners()
  try {
    const res = await fetch(`/api/system/update/check?force=${force}`)
    if (res.ok) {
      const data = (await res.json()) as UpdateInfo
      globalUpdateInfo = data
    }
  } catch (err) {
    globalUpdateInfo = {
      ...globalUpdateInfo,
      error: String(err),
    }
  } finally {
    isChecking = false
    notifyListeners()
  }
  return globalUpdateInfo
}

let pollTimer: ReturnType<typeof setInterval> | null = null

export function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

export function ensurePolling() {
  if (pollTimer) return
  pollTimer = setInterval(async () => {
    const p = await pollDownloadStatus()
    if (p.status !== 'downloading') {
      stopPolling()
    }
  }, 800)
}

export async function pollDownloadStatus(): Promise<DownloadProgress> {
  try {
    const res = await fetch('/api/system/update/status')
    if (res.ok) {
      const data = (await res.json()) as { currentVersion: string; progress: DownloadProgress }
      globalProgress = data.progress
      notifyListeners()
      if (globalProgress.status === 'downloading') {
        ensurePolling()
      } else {
        stopPolling()
      }
    }
  } catch {
    // ignore
  }
  return globalProgress
}

export async function triggerDownload(downloadUrl?: string, sha256?: string, backupDownloadUrl?: string): Promise<boolean> {
  try {
    const res = await fetch('/api/system/update/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ downloadUrl, sha256, backupDownloadUrl }),
    })
    if (res.ok) {
      globalProgress = { ...globalProgress, status: 'downloading', pct: 0 }
      notifyListeners()
      ensurePolling()
      void pollDownloadStatus()
      return true
    }
  } catch {
    // ignore
  }
  return false
}

export async function triggerApply(): Promise<{ success: boolean; restarting?: boolean; error?: string }> {
  try {
    const res = await fetch('/api/system/update/apply', { method: 'POST' })
    const data = await res.json().catch(() => null)
    if (res.ok && data?.success) {
      return { success: true, restarting: true }
    }
    return { success: false, error: data?.error || `请求升级失败 (HTTP ${res.status})` }
  } catch {
    // If the server process terminated immediately upon launching installer, the socket can close prematurely.
    // In that case, treat it as a successful restart initiation.
    return { success: true, restarting: true }
  }
}

// Auto check after app start
if (typeof window !== 'undefined') {
  setTimeout(() => {
    void fetchUpdateCheck(false)
    void pollDownloadStatus()
  }, 3000)
}

export function useUpdateManager() {
  const [, setTick] = useState(0)

  useEffect(() => {
    const onUpdate = () => {
      setTick(t => t + 1)
    }
    listeners.add(onUpdate)
    return () => {
      listeners.delete(onUpdate)
    }
  }, [])

  // Poll progress when downloading
  useEffect(() => {
    if (globalProgress.status === 'downloading') {
      ensurePolling()
    }
  }, [globalProgress.status])

  const check = useCallback((force = true) => {
    return fetchUpdateCheck(force)
  }, [])

  const download = useCallback((url?: string, sha256?: string, backupUrl?: string) => {
    return triggerDownload(url, sha256, backupUrl)
  }, [])

  const apply = useCallback(() => {
    return triggerApply()
  }, [])

  return {
    updateInfo: globalUpdateInfo,
    progress: globalProgress,
    isChecking,
    check,
    download,
    apply,
  }
}
