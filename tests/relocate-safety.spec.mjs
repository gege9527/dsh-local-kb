import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply, measureTree } from '../index.js'

// ---- 搬迁安全性：4 条断言，写的是「正确行为」----
// 1) 设置写盘失败时搬迁不得假成功，副本要清掉
// 2) 搬迁进行中不得允许 AI 写知识库
// 3) 搬迁必须单飞（第二次 409）
// 4) 复制校验必须比内容，不能只比文件数+字节

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-reloc-safe-home-'))
const DSH_HOME = process.env.DSH_HOME
const KB_PARENT = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-reloc-safe-'))
const KB_ROOT = path.join(KB_PARENT, '.local-kb')
fs.mkdirSync(path.join(KB_ROOT, 'memory'), { recursive: true })
fs.writeFileSync(path.join(KB_ROOT, 'paths.yaml'), 'demo:\n  path: /tmp/demo\n')
fs.writeFileSync(path.join(KB_ROOT, 'memory', 'MEMORY.md'), '- [a](a.md)\n')
fs.writeFileSync(path.join(KB_ROOT, 'README.md'), 'x')
fs.writeFileSync(path.join(KB_ROOT, 'note.md'), 'aaaa')
fs.mkdirSync(path.join(DSH_HOME, 'local-kb'), { recursive: true })
fs.writeFileSync(path.join(DSH_HOME, 'local-kb', 'settings.json'), JSON.stringify({ parent: KB_PARENT }))

const routes = []
const guards = []
const ctx = {
  on() {},
  get() { return undefined },
  effect(fn) { const d = fn(); return typeof d === 'function' ? d : () => {} },
  inject(names, cb) {
    if (names[0] === 'connection') {
      cb({
        connection: { fetch: { register(route) { routes.push(route); return () => {} } } },
        effect(fn) { const d = fn(); return typeof d === 'function' ? d : () => {} },
      })
    }
  },
  tools: { guard(fn) { guards.push(fn) } },
}
apply(ctx)

const results = []
const check = (name, ok, detail = '') => {
  results.push(ok)
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  ' + detail))
}
const byPath = new Map(routes.map((r) => [r.path, r]))
const relocate = byPath.get('/api/local-kb/relocate')
const state = byPath.get('/api/local-kb/state')
if (!relocate || !state) throw new Error('路由未注册')
const post = (parent) => new Request('http://local/api/local-kb/relocate', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ parent }),
})
const guardWrite = () => guards[0]({
  name: 'write',
  arguments: { file_path: path.join(KB_ROOT, 'note.md'), content: 'x' },
  agent: { session: { id: 's' } },
})

const targetParent = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-reloc-dest-'))
const target = path.join(targetParent, '.local-kb')

// ---- 2) 搬迁中拦写入（不 await，先同步判 guard）----
const pending = relocate.fetch(post(targetParent))
const blocked = guardWrite()
check('搬迁进行中拒绝 KB 写入', blocked !== undefined, JSON.stringify(blocked))
const done = await pending
check('搬迁正常完成', (await done.json()).ok === true)

// ---- 3) 并发单飞 ----
const p1 = relocate.fetch(post(fs.mkdtempSync(path.join(os.tmpdir(), 'kb-reloc-c1-'))))
const busy = await relocate.fetch(post(fs.mkdtempSync(path.join(os.tmpdir(), 'kb-reloc-c2-'))))
const busyBody = await busy.json()
check('并发第二次返回 409 BUSY', busy.status === 409 && busyBody.code === 'BUSY', busy.status + ' ' + JSON.stringify(busyBody))
await p1

// ---- 1) 设置写盘失败 → 不得假成功，副本清掉 ----
const dest2 = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-reloc-fail-'))
const settingsFile = path.join(DSH_HOME, 'local-kb', 'settings.json')
const fileMode = fs.statSync(settingsFile).mode
fs.chmodSync(settingsFile, 0o400) // 文件只读：覆盖写入会 EACCES（目录只读挡不住覆盖已有文件）
const failRes = await relocate.fetch(post(dest2))
const failBody = await failRes.json()
fs.chmodSync(settingsFile, fileMode)
check('设置写失败时搬迁报失败', failBody.ok === false && failBody.code === 'SETTINGS_FAILED', JSON.stringify(failBody))
check('设置写失败时副本被清理', !fs.existsSync(path.join(dest2, '.local-kb')), 'target still exists')
const stateNow = await (await state.fetch(new Request('http://local/api/local-kb/state'))).json()
check('设置写失败时内存根未切换', stateNow.kbRoot !== path.join(dest2, '.local-kb'), String(stateNow.kbRoot))

// ---- 4) 内容校验：同字节数不同内容必须能区分 ----
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-measure-'))
fs.writeFileSync(path.join(dir, 'a.md'), 'aaaa')
fs.writeFileSync(path.join(dir, 'b.md'), 'bbbb')
const t1 = await measureTree(dir, { hash: true })
fs.writeFileSync(path.join(dir, 'a.md'), 'cccc')
const t2 = await measureTree(dir, { hash: true })
check('measureTree 同字节数时字节数相等', t1.bytes === t2.bytes && t1.files === t2.files, JSON.stringify([t1, t2]))
check('measureTree 内容变化时 digest 变化', t1.digest !== t2.digest, JSON.stringify([t1.digest, t2.digest]))

const failed = results.filter((r) => !r).length
console.log('\n---- ' + (results.length - failed) + ' passed, ' + failed + ' failed ----')
fs.rmSync(KB_PARENT, { recursive: true, force: true })
fs.rmSync(targetParent, { recursive: true, force: true })
fs.rmSync(dest2, { recursive: true, force: true })
if (failed > 0) process.exitCode = 1
