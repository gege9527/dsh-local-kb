/**
 * sync-queue.spec.mjs — 手动上传必须走同一条串行链，不能并发跑两次 syncRoot。
 *
 * 背景（2026-12-10）：handlers.sync 曾直接调 runSync（绕过 syncChain），
 * 连点两次「立即同步」就是两个 syncRoot 并发 —— 模块级 _confirmedDirs 互相 clear、
 * fileMap 后写覆盖先写，下一轮增量基准变脏。这里用 credentials.resolve 的并发峰值证明串行。
 *
 * 用法：node tests/sync-queue.spec.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HOME_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-syncq-home-'))
process.env.DSH_HOME = HOME_DIR
const PARENT = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-syncq-parent-'))
fs.mkdirSync(path.join(HOME_DIR, 'local-kb'), { recursive: true })
fs.writeFileSync(path.join(HOME_DIR, 'local-kb', 'settings.json'), JSON.stringify({ parent: PARENT, autoSync: true }))
const KB_ROOT = path.join(PARENT, '.local-kb')
fs.mkdirSync(path.join(KB_ROOT, 'memory'), { recursive: true })
fs.writeFileSync(path.join(KB_ROOT, 'paths.yaml'), '')
fs.writeFileSync(path.join(KB_ROOT, 'memory', 'MEMORY.md'), '# 全局\n')

const ROOT = path.dirname(path.dirname(new URL(import.meta.url).pathname))
const { apply } = await import(path.join(ROOT, 'index.js'))

const routes = []
let active = 0
let peak = 0
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const ctx = {
  on() {},
  get(name) {
    if (name !== 'credentials') return undefined
    return {
      async resolve(ref) {
        active += 1
        peak = Math.max(peak, active)
        await sleep(80)   // 制造窗口：两个任务若并发，峰值必然 > 1
        active -= 1
        // 指向一定连不上的端口：runSync 会失败并落状态，不会碰真实 WebDAV
        if (ref === 'dsh_local_kb_webdav_url') return { value: 'http://127.0.0.1:9/dav' }
        return { value: '' }
      },
    }
  },
  effect(fn) { const d = fn(); return typeof d === 'function' ? d : () => {} },
  inject(names, cb) {
    if (names[0] !== 'connection') return
    cb({
      connection: { fetch: { register(route) { routes.push(route); return () => {} } } },
      effect(fn) { const d = fn(); return typeof d === 'function' ? d : () => {} },
    })
  },
}
apply(ctx)

const syncRoute = routes.find((r) => r.path === '/api/local-kb/sync')
const downloadRoute = routes.find((r) => r.path === '/api/local-kb/download')

const results = []
const add = (id, ok, detail) => results.push({ id, ok: Boolean(ok), detail: String(detail) })

// 并发两次「立即同步」：第二次必须排队，等第一次整条任务结束才开始。
const [r1, r2] = await Promise.all([
  syncRoute.fetch(new Request('http://local/api/local-kb/sync', { method: 'POST' })),
  syncRoute.fetch(new Request('http://local/api/local-kb/sync', { method: 'POST' })),
])
add('两次都返回 JSON', r1.status === 200 && r2.status === 200, r1.status + '/' + r2.status)
add('credentials 峰值并发 = 1（串行）', peak === 1, 'peak=' + peak)

// 上传与下载也互斥：同时点上传和下载，两个 handler 也必须排队
peak = 0
await Promise.all([
  syncRoute.fetch(new Request('http://local/api/local-kb/sync', { method: 'POST' })),
  downloadRoute.fetch(new Request('http://local/api/local-kb/download', { method: 'POST' })),
])
add('上传与下载互相排队', peak === 1, 'peak=' + peak)

let failed = 0
for (const r of results) {
  if (!r.ok) failed++
  console.log((r.ok ? 'PASS' : 'FAIL') + '  ' + r.id.padEnd(28) + ' | ' + r.detail)
}
console.log('---- ' + (results.length - failed) + ' passed, ' + failed + ' failed ----')
process.exit(failed === 0 ? 0 : 1)