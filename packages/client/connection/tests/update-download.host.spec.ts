import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getDownloadStatus, startDownload } from '../src/updater.ts'

const payload = Buffer.from('mowan-installer-payload')
const payloadSha = createHash('sha256').update(payload).digest('hex')
const wrongSha = createHash('sha256').update('another-installer').digest('hex')

let server: Server
let base = ''
const hits: string[] = []

async function waitForTerminal(): Promise<string> {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    const status = getDownloadStatus().status
    if (status === 'downloaded' || status === 'error') {
      return status
    }
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error('download did not settle')
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = req.url ?? '/'
    hits.push(url)
    if (url === '/installer') {
      res.writeHead(200, { 'content-length': payload.length })
      res.end(payload)
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', () => { resolve() }) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
})

describe('installer download', () => {
  it('falls back to the mirror address when the primary returns HTTP 404', async () => {
    hits.length = 0
    startDownload(`${base}/missing`, payloadSha, `${base}/installer`)
    expect(await waitForTerminal()).toBe('downloaded')
    expect(hits).toEqual(['/missing', '/installer'])
    const status = getDownloadStatus()
    expect(status.pct).toBe(100)
    expect(status.filePath).toBeDefined()
    expect(readFileSync(status.filePath as string).equals(payload)).toBe(true)
  })

  it('reports the failure after every candidate address fails', async () => {
    hits.length = 0
    startDownload(`${base}/missing`, payloadSha, `${base}/also-missing`)
    expect(await waitForTerminal()).toBe('error')
    expect(hits).toEqual(['/missing', '/also-missing'])
    expect(getDownloadStatus().error).toBe('Download failed with HTTP 404')
  })

  it('attempts the primary only once when the mirror repeats its address', async () => {
    hits.length = 0
    startDownload(`${base}/missing`, payloadSha, `${base}/missing`)
    expect(await waitForTerminal()).toBe('error')
    expect(hits).toEqual(['/missing'])
  })

  it('falls back to the mirror when the primary violates the expected digest', async () => {
    hits.length = 0
    startDownload(`${base}/installer`, wrongSha, `${base}/missing`)
    expect(await waitForTerminal()).toBe('error')
    expect(getDownloadStatus().error).toContain('SHA-256 verification failed')
    expect(getDownloadStatus().error).toContain('Download failed with HTTP 404')
    expect(hits).toEqual(['/installer', '/missing'])
  })
})
