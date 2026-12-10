/**
 * apply-patch.spec.mjs — apply_patch 必须与 write/edit 走同一套 KB 判定。
 *
 * 背景（2026-12-10）：apply_patch 的路径写在补丁正文里，旧代码只认 file_path，
 * 于是它既不触发体检/同步，也不受索引硬上限与「删除只归档」约束。
 * 每条断言的是正确行为：修好前 FAIL，修好后 PASS。
 *
 * 用法：node tests/apply-patch.spec.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HOME_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-apply-patch-home-'))
process.env.DSH_HOME = HOME_DIR
const PARENT = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-apply-patch-parent-'))
fs.mkdirSync(path.join(HOME_DIR, 'local-kb'), { recursive: true })
fs.writeFileSync(path.join(HOME_DIR, 'local-kb', 'settings.json'), JSON.stringify({ parent: PARENT }))

const ROOT = path.dirname(path.dirname(new URL(import.meta.url).pathname))
const mod = await import(path.join(ROOT, 'index.js'))
const { apply, patchPaths, patchDelta, patchWritesKb, judgeKbDelete, judgeIndexWrite } = mod

const KB = path.join(PARENT, '.local-kb')
const INDEX = path.join(KB, 'projects', 'demo', 'memory', 'MEMORY.md')
fs.mkdirSync(path.dirname(INDEX), { recursive: true })
const seed = ['# 记忆索引', '', '## project'].concat(
  Array.from({ length: 196 }, (_, i) => '- [n' + i + '](n' + i + '.md) — 钩子'),
).join('\n')
fs.writeFileSync(INDEX, seed + '\n')

const results = []
const add = (id, ok, detail) => results.push({ id, ok: Boolean(ok), detail: String(detail) })

// ---- 解析 ----
const patch = [
  '*** Begin Patch',
  '*** Update File: ' + INDEX,
  '*** Move to: ' + path.join(KB, 'projects', 'demo', 'memory', 'MEMORY2.md'),
  '@@',
  ' old',
  '+new',
  '*** Delete File: ' + path.join(KB, 'docs', 'a.md'),
  '*** Add File: /tmp/outside.md',
  '*** End Patch',
].join('\n')
const parsed = patchPaths(patch)
add('patch-parse', parsed.length === 3 && parsed[0].op === 'update' && parsed[0].moveTo !== undefined
  && parsed[1].op === 'delete' && parsed[2].op === 'add', JSON.stringify(parsed.map((p) => p.op)))
const delta = patchDelta('*** Update File: x\n+a\n+b\n-c\n*** End Patch')
add('patch-delta', delta.lineDelta === 1, 'lineDelta=' + delta.lineDelta)
add('patch-writes-kb', patchWritesKb(KB, { input: patch }) === true
  && patchWritesKb(KB, { input: '*** Update File: /tmp/x.md\n@@\n+a\n*** End Patch' }) === false,
'KB 内 true / KB 外 false')

// ---- 经真 guard 判定（与线上同一条路径） ----
const handlers = {}
const ctx = {
  on(name, handler) { (handlers[name] ??= []).push(handler) },
  get() { return undefined },
  inject() {},
  effect() {},
  tools: { guard(fn) { ctx.tools._guard = fn } },
}
apply(ctx)
const guard = (input) => ctx.tools._guard({ name: 'apply_patch', arguments: { input } })

const overIndex = ['*** Begin Patch', '*** Update File: ' + INDEX].concat(
  Array.from({ length: 10 }, (_, i) => '+- [x' + i + '](x' + i + '.md) — 超限'),
  ['*** End Patch'],
).join('\n')
const denied = guard(overIndex)
add('apply-patch-index-cap', typeof denied === 'string' && denied.includes('硬上限'), 'guard=' + String(denied))

const shrink = ['*** Begin Patch', '*** Update File: ' + INDEX, '@@', '-# 记忆索引', '+# 记忆索引', '*** End Patch'].join('\n')
add('apply-patch-shink-pass', guard(shrink) === undefined, 'guard=' + String(guard(shrink)))

const del = ['*** Begin Patch', '*** Delete File: ' + INDEX, '*** End Patch'].join('\n')
const delVerdict = guard(del)
add('apply-patch-delete-denied', typeof delVerdict === 'string' && delVerdict.includes('归档'), 'guard=' + String(delVerdict))

const moveOut = ['*** Begin Patch', '*** Update File: ' + INDEX, '*** Move to: /tmp/kb-escaped.md', '*** End Patch'].join('\n')
const moveVerdict = guard(moveOut)
add('apply-patch-move-out-denied', typeof moveVerdict === 'string' && moveVerdict.includes('归档'), 'guard=' + String(moveVerdict))

const normal = ['*** Begin Patch', '*** Update File: ' + path.join(KB, 'docs', 'a.md'), '@@', '-old', '+new', '*** End Patch'].join('\n')
add('apply-patch-normal-pass', judgeKbDelete(KB, 'apply_patch', { input: normal }) === undefined
  && judgeIndexWrite(KB, 'apply_patch', { input: normal }) === undefined, 'KB 内普通改写放行')

const outside = ['*** Begin Patch', '*** Delete File: /tmp/not-kb.md', '*** End Patch'].join('\n')
add('apply-patch-outside-pass', judgeKbDelete(KB, 'apply_patch', { input: outside }) === undefined, 'KB 外不拦')

let failed = 0
for (const r of results) {
  if (!r.ok) failed++
  console.log((r.ok ? 'PASS' : 'FAIL') + '  ' + r.id.padEnd(30) + ' | ' + r.detail)
}
console.log('---- ' + (results.length - failed) + ' passed, ' + failed + ' failed ----')
process.exit(failed === 0 ? 0 : 1)