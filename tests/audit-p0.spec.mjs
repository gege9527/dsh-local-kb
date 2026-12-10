/**
 * audit-p0.spec.mjs — 6 条 P0 断言的可复现基线。
 *
 * 每条断言的都是「正确行为」：当前有 bug 的条目 FAIL，修好后 PASS。
 * 只读，全部隔离（临时 DSH_HOME / 临时库），不碰真实 ~/.local-kb。
 *
 * 用法：node tests/audit-p0.spec.mjs
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)

// 隔离 DSH_HOME：门禁会读库位置设置，绝不能落到真实 ~/.dsh
process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-audit-gate-'))

const results = []
const add = (id, ok, detail, ...args) => {
  let text = String(detail)
  for (const arg of args) text = text.replace('%s', String(arg))
  results.push({ id, ok: Boolean(ok), detail: text })
}

// ---- 5. 门禁：命令里出现 .local-kb 子串不等于「查过知识库」 ----
async function checkGateSubstring() {
  const { apply } = await import(path.join(ROOT, 'index.js'))
  const handlers = {}
  const ctx = {
    on(name, handler) { (handlers[name] ??= []).push(handler) },
    get() { return undefined },
    inject() {},
    effect() {},
  }
  apply(ctx)
  const pre = handlers['tools/pre-execute']?.[0]
  if (!pre) throw new Error('pre-execute handler 未注册')
  const allow = async () => ({ kind: 'allow' })
  let n = 0
  const fresh = () => ({ session: { id: 'audit' + (++n) } })
  const judge = async (command) =>
    (await pre({ name: 'bash', arguments: { command }, agent: fresh() }, allow)).kind

  const baseline = await judge('grep -rn x /')
  const comment = await judge('grep -rn x / # .local-kb')
  const fake = await judge('grep -rn x / --exclude-dir=.local-kb-fake')

  // 正确行为：只有真的在 KB 上操作才放行；注释/假目录名仍按全盘搜索拦
  add('gate-substring-bypass', baseline === 'deny' && comment === 'deny' && fake === 'deny',
    '基线=%s, 注释绕过=%s, 假目录名=%s（期望全部 deny）', baseline, comment, fake)
  add('gate-baseline', baseline === 'deny', 'grep -rn x / = %s（期望 deny）', baseline)
}

// ---- 其余 5 条在 Python 侧，这里合并输出 ----
function runPythonAudit() {
  const py = spawnSync(process.platform === 'win32' ? 'python' : 'python3',
    [path.join(HERE, 'audit-p0.py')], { encoding: 'utf8', timeout: 180000 })
  let parsed = []
  try {
    parsed = JSON.parse((py.stdout || '').trim().split('\n').pop() || '[]')
  } catch {
    add('python-audit', false, 'Python 验证脚本输出无法解析（exit=%s, stderr=%s）',
      py.status, (py.stderr || '').slice(0, 300))
    return
  }
  for (const item of parsed) add(item.id, item.ok, item.detail)
}

try {
  await checkGateSubstring()
} catch (error) {
  add('gate-substring-bypass', false, '调用门禁失败: ' + (error?.message ?? error))
}
runPythonAudit()

const pad = (s, n) => String(s).padEnd(n)
for (const item of results) {
  console.log((item.ok ? 'PASS  ' : 'FAIL  ') + pad(item.id, 28) + ' | ' + item.detail)
}
const failed = results.filter((r) => !r.ok).length
console.log('\n---- ' + (results.length - failed) + ' passed, ' + failed + ' failed ----')
process.exit(failed > 0 ? 1 : 0)
