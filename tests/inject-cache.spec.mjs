/**
 * inject-cache.spec.mjs — 注入缓存必须按文件 mtime/size 判新鲜度。
 *
 * 背景（2026-12-10）：旧实现是 10 秒纯 TTL。模型刚 write 完 MEMORY.md，
 * 下一步注入的还是写入前的内容，看起来像「写了没生效」，于是重复追加同一行。
 *
 * 用法：node tests/inject-cache.spec.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.dirname(path.dirname(new URL(import.meta.url).pathname))
const { memoryIndexText } = await import(path.join(ROOT, 'inject.js'))

const KB = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kb-inject-cache-')), '.local-kb')
fs.mkdirSync(path.join(KB, 'memory'), { recursive: true })
const INDEX = path.join(KB, 'memory', 'MEMORY.md')
fs.writeFileSync(INDEX, '# 全局记忆\n\n## feedback\n- [旧条目](old.md) — 钩子\n')

const results = []
const add = (id, ok, detail) => results.push({ id, ok: Boolean(ok), detail: String(detail) })

const cache = new Map()
const first = memoryIndexText({ kbRoot: KB, cwd: undefined, cache })
add('baseline', first.includes('旧条目'), '首次注入含旧条目')

// 同一 cache、同一进程、立刻再读：文件已改，必须反映新内容（旧实现在 TTL 内返回旧文本）
fs.writeFileSync(INDEX, '# 全局记忆\n\n## feedback\n- [新条目](new.md) — 钩子\n')
const second = memoryIndexText({ kbRoot: KB, cwd: undefined, cache })
add('fresh-after-write', second.includes('新条目') && !second.includes('旧条目'),
  '写入后立即反映: ' + (second.includes('新条目') ? 'ok' : '仍是旧内容'))

// 删除文件：不能继续注入已删除的条目
fs.rmSync(INDEX)
const third = memoryIndexText({ kbRoot: KB, cwd: undefined, cache })
add('no-stale-after-delete', !third.includes('新条目'), '删除后未残留: ' + JSON.stringify(third.slice(0, 60)))

let failed = 0
for (const r of results) {
  if (!r.ok) failed++
  console.log((r.ok ? 'PASS' : 'FAIL') + '  ' + r.id.padEnd(24) + ' | ' + r.detail)
}
console.log('---- ' + (results.length - failed) + ' passed, ' + failed + ' failed ----')
process.exit(failed === 0 ? 0 : 1)