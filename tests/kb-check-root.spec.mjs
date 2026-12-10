import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// ---- kb-check：库根硬前置 + 注入预警线必须早于截断 ----
// 两条都写「正确行为」，修好前 FAIL：
//   A 传普通目录（插件仓库根/任意临时目录）必须拒绝：exit 1 且进 errors，
//     绝不能打印「通过（0 警告）」——否则闸门失效，写入方以为库是好的。
//   B 预警线必须严格小于注入截断点：到 110 行就告警，不能等 120 行内容已被截断才响。

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')
const tool = path.join(root, 'skills', 'local-kb', 'tools', 'kb-check.py')
const py = process.env.PYTHON ?? 'python3'

const results = []
const check = (name, ok, detail = '') => {
  results.push(ok)
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  ' + detail))
}

// 隔离 DSH_HOME：校验器会读库位置设置，绝不落到真实 ~/.dsh / ~/.local-kb
const dshHome = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-check-root-home-'))
const env = { ...process.env, DSH_HOME: dshHome }
const tmpDirs = [dshHome]
const newDir = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}
const write = (kb, rel, text) => {
  const abs = path.join(kb, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, text)
}
// 用 --json 拿结构化结果，避免靠中文输出断言语义（输出文案会改，errors 语义不会）
const run = (kb, ...args) => spawnSync(py, [tool, kb, ...args], { encoding: 'utf8', env })
const parsedOf = (kb, ...args) => {
  const out = run(kb, '--json', ...args)
  let json = null
  try { json = JSON.parse(out.stdout) } catch { json = null }
  return { out, json }
}

// ---------- A. 库根硬前置 ----------

// A1 空目录：没有 paths.yaml，也没有 memory/MEMORY.md
const emptyDir = newDir('kb-check-root-empty-')
const a1 = parsedOf(emptyDir)
check('普通目录 exit 1', a1.out.status === 1, 'status=' + a1.out.status + ' stdout=' + a1.out.stdout)
check('普通目录不打印「通过」', !a1.out.stdout.includes('通过'), a1.out.stdout)
check('普通目录报缺 paths.yaml', (a1.json?.errors ?? []).some((e) => e.includes('paths.yaml')), a1.out.stdout)
check('普通目录 JSON ok=false', a1.json?.ok === false, a1.out.stdout)

// A2 有 paths.yaml、缺 memory/MEMORY.md：同样不是完整库根
const noMemDir = newDir('kb-check-root-nomem-')
write(noMemDir, 'paths.yaml', '')
const a2 = parsedOf(noMemDir)
check('缺 memory/MEMORY.md 拒绝', a2.out.status === 1, 'status=' + a2.out.status + ' stdout=' + a2.out.stdout)
check('缺 memory/MEMORY.md 报清楚', (a2.json?.errors ?? []).some((e) => e.includes('memory') && e.includes('MEMORY.md')), a2.out.stdout)

// A3 只有 memory/MEMORY.md、缺 paths.yaml（旧夹具的形态）：缺登记表照样拒绝
const noPathsDir = newDir('kb-check-root-nopaths-')
write(noPathsDir, 'memory/MEMORY.md', '# 全局记忆索引\n')
const a3 = parsedOf(noPathsDir)
check('缺 paths.yaml 拒绝', a3.out.status === 1, 'status=' + a3.out.status + ' stdout=' + a3.out.stdout)
check('缺 paths.yaml 报清楚', (a3.json?.errors ?? []).some((e) => e.includes('paths.yaml')), a3.out.stdout)

// A4 三件套齐全才是库：0 错误、放行（警告不影响退出码）
const realKb = newDir('kb-check-root-ok-')
write(realKb, 'paths.yaml', '')
write(realKb, 'memory/MEMORY.md', '# 全局记忆索引\n\n## feedback\n')
const a4 = parsedOf(realKb)
check('完整库根放行', a4.out.status === 0, 'status=' + a4.out.status + ' stdout=' + a4.out.stdout)
check('完整库根不再报缺前置', !(a4.json?.errors ?? []).some((e) => e.includes('不是知识库根') || e.includes('paths.yaml')), a4.out.stdout)
const a4text = run(realKb)
check('完整库根打印通过', a4text.stdout.includes('通过'), a4text.stdout)

// ---------- B. 预警线(110) 必须早于注入截断(120) ----------

const injectJs = fs.readFileSync(path.join(root, 'inject.js'), 'utf8')
const memDoc = fs.readFileSync(path.join(root, 'skills', 'local-kb', 'references', 'memory.md'), 'utf8')
const checkPy = fs.readFileSync(tool, 'utf8')
const mInject = injectJs.match(/DEFAULT_INDEX_MAX_LINES\s*=\s*(\d+)/)
const injectLines = mInject ? Number(mInject[1]) : null
const mNear = checkPy.match(/NEAR_INJECT_LINES\s*=\s*(\d+)/)
const nearLines = mNear ? Number(mNear[1]) : null
const mDoc = memDoc.match(/注入截断点是\s*(\d+)\s*行/)
const docLines = mDoc ? Number(mDoc[1]) : null

// 关系而不是相等：注入上限仍是 120，预警线必须严格更小
check('注入上限为 120 行', injectLines === 120, 'inject.js DEFAULT_INDEX_MAX_LINES=' + injectLines)
check('预警线为 110 行', nearLines === 110, 'kb-check.py NEAR_INJECT_LINES=' + nearLines)
check('预警线严格早于注入上限', nearLines !== null && injectLines !== null && nearLines < injectLines,
  'near=' + nearLines + ' inject=' + injectLines)
check('文档写的截断点与 inject.js 同源', docLines === injectLines,
  'memory.md=' + docLines + ' inject.js=' + injectLines)

// B2 行为：110 行 = 已达预警线（>=），此时还没到 120 行截断
const fill = (n) => {
  const lines = ['# 全局记忆索引', '']
  for (let i = lines.length; i < n; i++) lines.push('- 第 ' + (i + 1) + ' 行占位')
  return lines.join('\n')
}
const nearKb = newDir('kb-check-near-')
write(nearKb, 'paths.yaml', '')
write(nearKb, 'memory/MEMORY.md', fill(110) + '\n')
const near = parsedOf(nearKb)
const nearWarns = (near.json?.warns ?? []).filter((w) => w.includes('预警线'))
check('110 行触发预警', nearWarns.length > 0, near.out.stdout)
check('预警文案是「已达预警线」', nearWarns.some((w) => w.includes('已达预警线')), nearWarns.join(' | '))
check('不再用旧文案「接近注入上限」', !(near.json?.warns ?? []).some((w) => w.includes('接近注入上限')), nearWarns.join(' | '))
check('预警带上注入截断行数', nearWarns.some((w) => w.includes('110') && w.includes('120')), nearWarns.join(' | '))
check('纯预警不改退出码', near.out.status === 0, 'status=' + near.out.status + ' ' + near.out.stdout)

// B3 边界：109 行不报（恰好低于预警线）
const belowKb = newDir('kb-check-below-')
write(belowKb, 'paths.yaml', '')
write(belowKb, 'memory/MEMORY.md', fill(109) + '\n')
const below = parsedOf(belowKb)
check('109 行不触发预警', !(below.json?.warns ?? []).some((w) => w.includes('预警线')), below.out.stdout)

const failed = results.filter((ok) => !ok).length
console.log('\n---- ' + (results.length - failed) + ' passed, ' + failed + ' failed ----')
for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true })
if (failed > 0) process.exitCode = 1