import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

function resolveEdge(): string | null {
  const candidates = [
    process.env.PLAYWRIGHT_EXECUTABLE_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ].filter((p): p is string => Boolean(p))
  for (const p of candidates) if (fs.existsSync(p)) return p
  return null
}

function contentType(file: string): string {
  if (file.endsWith('.html')) return 'text/html; charset=utf-8'
  if (file.endsWith('.js')) return 'application/javascript; charset=utf-8'
  if (file.endsWith('.css')) return 'text/css; charset=utf-8'
  if (file.endsWith('.json')) return 'application/json; charset=utf-8'
  if (file.endsWith('.svg')) return 'image/svg+xml'
  if (file.endsWith('.png')) return 'image/png'
  if (file.endsWith('.woff2')) return 'font/woff2'
  return 'application/octet-stream'
}

test('V5 F1 UI E2E: task monitor → ④段 reads real eval summary', { timeout: 120_000 }, async (t) => {
  const edge = resolveEdge()
  if (!edge) {
    t.skip('no Edge/Chrome executable')
    return
  }
  const dist = path.resolve(import.meta.dirname, '..', '..', 'demo-ui', 'dist')
  if (!fs.existsSync(path.join(dist, 'index.html'))) {
    t.skip('demo-ui/dist not built')
    return
  }
  const prev = {
    PANEL_DATA_ROOT: process.env.PANEL_DATA_ROOT,
    EVAL_SERVICE_URL: process.env.EVAL_SERVICE_URL,
    EVAL_BRIDGE_ENABLED: process.env.EVAL_BRIDGE_ENABLED,
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'v5-ui-e2e-'))
  process.env.PANEL_DATA_ROOT = root
  process.env.EVAL_BRIDGE_ENABLED = '1'

  const summary = {
    ok: true,
    status: 'ready',
    overallScore: 88,
    gateVerdict: 'PASS',
    availableWeightRatio: 1,
    summaryV2: {
      kpis: [{ label: '综合效能', value: '88.0' }],
      compareNote: 'E2E 体系 v1.0.0 · 蓝方',
      bars: [{ label: '火力', value: 86, unit: '分' }],
      radar: { dimensions: ['火力'], scores: [86], benchmark: [], benchmarkSource: 'none' },
      conclusionTitle: 'A 级 · PASS',
      conclusion: 'E2E 评估结论',
      judgement: '门控裁决 PASS',
      evidenceTimeline: [],
    },
    health: {
      csvDir: '',
      totalFiles: 44,
      totalBytes: 0,
      missingRecommendedTables: [],
      missingGatedTables: [],
      bomCount: 0,
      d6SuspectedMissing: false,
      warnings: [],
    },
    deepLink: { cockpit: 'http://127.0.0.1:7280/?tab=cockpit&evalId=e2e', data: 'http://127.0.0.1:7280' },
    freshness: { stale: false, csvMtime: '', evaluatedAt: null },
  }
  const mock = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    if (req.url === '/api/v5/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
      return
    }
    if (req.url?.startsWith('/api/v5/tasks/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(summary))
      return
    }
    res.writeHead(404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: false }))
  })
  await new Promise<void>((resolve) => mock.listen(0, '127.0.0.1', () => resolve()))
  const { port: mockPort } = mock.address() as AddressInfo
  process.env.EVAL_SERVICE_URL = `http://127.0.0.1:${mockPort}`

  // @ts-expect-error untyped ESM proxy module
  const { createApp } = (await import('../../demo-ui/proxy/server.mjs')) as {
    createApp: () => http.Server
  }
  const proxy = createApp()
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', () => resolve()))
  const { port: proxyPort } = proxy.address() as AddressInfo

  const staticServer = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (url.pathname === '/config/demo.config.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          mode: 'live',
          f1bsUrl: 'http://127.0.0.1:8085/',
          proxyUrl: `http://127.0.0.1:${proxyPort}`,
        }),
      )
      return
    }
    let file = path.join(dist, decodeURIComponent(url.pathname))
    if (url.pathname === '/' || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(dist, 'index.html')
    }
    try {
      res.writeHead(200, { 'Content-Type': contentType(file) })
      res.end(fs.readFileSync(file))
    } catch {
      res.writeHead(404)
      res.end('not found')
    }
  })
  await new Promise<void>((resolve) => staticServer.listen(0, '127.0.0.1', () => resolve()))
  const { port: webPort } = staticServer.address() as AddressInfo

  const { chromium } = await import('playwright-core')
  const browser = await chromium.launch({ executablePath: edge, headless: true, args: ['--no-sandbox'] })
  try {
    const taskId = 'e2e-ui'
    const created = await fetch(`http://127.0.0.1:${proxyPort}/api/conversations/rounds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId, taskName: 'E2E 任务', title: 'E2E 轮次' }),
    })
    assert.equal(created.status, 200)

    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    await page.addInitScript((id: string) => {
      localStorage.setItem('f1-ai-current-task-v1', id)
    }, taskId)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text())
    })
    await page.goto(`http://127.0.0.1:${webPort}/`, {
      waitUntil: 'domcontentloaded',
    })
    await page.waitForSelector('text=E2E 任务', { timeout: 20_000 })
    const monitorLink = page.getByRole('link', { name: /进入监控/ }).first()
    if (await monitorLink.count()) {
      await monitorLink.click()
    } else {
      await page.goto(`http://127.0.0.1:${webPort}/#/tasks/${taskId}/monitor`, {
        waitUntil: 'domcontentloaded',
      })
    }
    await page.waitForSelector('button[title="统计评估"]', { timeout: 20_000 })
    await page.click('button[title="统计评估"]')
    await page.waitForSelector('text=评估中台深度分析', { timeout: 20_000 })
    const body = await page.textContent('body')
    assert.ok(body?.includes('A 级 · PASS'), 'summary conclusion should be visible')
    assert.ok(body?.includes('火力'), 'dimension bar should be visible')
    assert.equal(body?.includes('评估中台未连接'), false)
    // F1BS 显示引擎未启动会产生外部 ERR_CONNECTION_REFUSED，与评估中台无关
    const meaningfulErrors = errors.filter((e) => !/ERR_CONNECTION_REFUSED/.test(e))
    assert.deepEqual(meaningfulErrors, [])
  } finally {
    await browser.close()
    await new Promise((resolve) => staticServer.close(resolve))
    await new Promise((resolve) => proxy.close(resolve))
    await new Promise((resolve) => mock.close(resolve))
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    fs.rmSync(root, { recursive: true, force: true })
  }
})
