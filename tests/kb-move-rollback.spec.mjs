import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// ---- kb-move-project 回滚与跨项目引用改写 ----
// 锁两条行为：
//   B) 多项目一次 --scan 时，「B 目录里的文档引用 A」不能依赖 paths.yaml 顺序
//      （旧实现用 plan 期快照路径打开，A 先搬走就 isfile=false 静默丢改写）
//   A) promotion 失败的回滚只按「已成功 tmp→dst 登记表」走
//      （旧实现用 isdir(dst) 反推归属，dst 可能是前一条已 promotion 成功的目录）

const here = path.dirname(fileURLToPath(import.meta.url))
const tool = path.join(here, '..', 'skills', 'local-kb', 'tools', 'kb-move-project.py')
const py = process.env.PYTHON ?? 'python3'

const results = []
const check = (name, ok, detail = '') => {
  results.push(ok)
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  ' + detail))
}

const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8')
const exists = (root, rel) => fs.existsSync(path.join(root, rel))

// ---------- B：引用改写与 paths.yaml 顺序无关 ----------
// 造两个都因路径后缀变化而改名的项目；beta 的 docs 里引用 alpha 的路径与裸 id。
const orderCases = [
  { label: '顺序 alpha→beta', order: ['alpha-old', 'beta-old'] },
  { label: '顺序 beta→alpha', order: ['beta-old', 'alpha-old'] },
]
for (const c of orderCases) {
  const kb = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-move-rb-'))
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-move-rb-src-'))
  const write = (rel, text) => {
    const abs = path.join(kb, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, text)
  }
  const pAlpha = path.join(base, 'alpha-new')
  const pBeta = path.join(base, 'beta-new')
  const paths = { 'alpha-old': pAlpha, 'beta-old': pBeta }
  write('paths.yaml', c.order.map((id) => id + ':\n  path: ' + paths[id] + '\n  git_remote: none\n').join(''))
  write('memory/MEMORY.md', '# 全局\n')
  write('projects/alpha-old/alpha-old.md', '---\ntitle: alpha-old\nproject_id: alpha-old\n---\n\n## 项目资料\n\nalpha 项目页\n')
  write('projects/beta-old/beta-old.md', '---\ntitle: beta-old\nproject_id: beta-old\n---\n\n## 项目资料\n\nbeta 项目页\n')
  write('projects/beta-old/docs/ref.md', [
    '---',
    'title: 引用',
    'type: doc',
    '---',
    '',
    '见 projects/alpha-old/alpha-old.md 与 alpha-old 的结论',
    '',
  ].join('\n'))
  const planPath = path.join(kb, 'plan.json')
  const scan = spawnSync(py, [tool, kb, '--scan', '--plan', planPath], { encoding: 'utf8' })
  check(c.label + '：scan 识别出两项改名', scan.status === 0 && (scan.stdout.match(/改名/g) || []).length === 2, scan.stdout + scan.stderr)
  const applied = spawnSync(py, [tool, kb, '--apply', '--plan', planPath, '--allow-body-rewrite'], { encoding: 'utf8' })
  check(c.label + '：apply 成功', applied.status === 0, String(applied.status) + ' ' + applied.stdout + applied.stderr)
  check(c.label + '：两个项目目录都改名', exists(kb, 'projects/alpha-new/alpha-new.md') && exists(kb, 'projects/beta-new/beta-new.md'))
  const ref = exists(kb, 'projects/beta-new/docs/ref.md') ? read(kb, 'projects/beta-new/docs/ref.md') : ''
  check(c.label + '：跨项目路径引用被改写', ref.includes('projects/alpha-new/alpha-new.md'), ref)
  check(c.label + '：跨项目裸 id 引用被改写', ref.includes('alpha-new 的结论') && !ref.includes('alpha-old'), ref)
  fs.rmSync(kb, { recursive: true, force: true })
  fs.rmSync(base, { recursive: true, force: true })
}

// ---------- A：promotion 失败的回滚不串目录 ----------
// 造法：两条 move 的 dir_new 相同（同名 id_new）。计划校验只要求 dst 开始不存在，
// 于是第一条 promotion 成功后，第二条 rename 必然因目标是非空目录而失败——
// 这正是「失败条目的 dst 是前一条已 promotion 成功的目录」。旧实现回滚会把它
// 塞进第二条的 dir_old，导致两个项目内容串位、beta 原目录变成 .__mv__ 残留。
const rb = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-move-rb-'))
const w = (rel, text) => {
  const abs = path.join(rb, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, text)
}
w('paths.yaml', 'alpha-old:\n  path: /tmp/x/alpha-new\n  git_remote: none\nbeta-old:\n  path: /tmp/x/beta-new\n  git_remote: none\n')
w('projects/alpha-old/alpha-old.md', '---\ntitle: alpha-old\nproject_id: alpha-old\n---\n\nalpha 项目页\n')
w('projects/beta-old/beta-old.md', '---\ntitle: beta-old\nproject_id: beta-old\n---\n\nbeta 项目页\n')
const mv = (idOld, idNew) => ({
  id_old: idOld,
  id_new: idNew,
  path_old: '/tmp/x/' + idOld,
  path_new: '/tmp/x/' + idNew,
  dir_old: 'projects/' + idOld,
  dir_new: 'projects/' + idNew,
  page_old: 'projects/' + idOld + '/' + idOld + '.md',
  page_new: 'projects/' + idNew + '/' + idNew + '.md',
  ref_files: [],
  body_hits: {},
})
const planFile = path.join(rb, 'rollback-plan.json')
const planObj = { version: 1, kind: 'scan', kb_root: rb, created: '2026-01-01T00:00:00+0800', moves: [mv('alpha-old', 'collide'), mv('beta-old', 'collide')] }
fs.writeFileSync(planFile, JSON.stringify(planObj, null, 2))
// 指纹按 apply_plan 同款算法算：sha256(json.dumps(moves, ensure_ascii=False, sort_keys=True))
const fpCode = [
  'import hashlib, json, sys',
  'd = json.load(open(sys.argv[1]))',
  'print(hashlib.sha256(json.dumps(d["moves"], ensure_ascii=False, sort_keys=True).encode()).hexdigest())',
].join('\n')
const fp = spawnSync(py, ['-c', fpCode, planFile], { encoding: 'utf8' })
check('回滚用例：指纹计算成功', fp.status === 0, fp.stderr)
planObj.fingerprint = fp.stdout.trim()
fs.writeFileSync(planFile, JSON.stringify(planObj, null, 2))
const rbRun = spawnSync(py, [tool, rb, '--apply', '--plan', planFile], { encoding: 'utf8' })
check('回滚用例：promotion 失败返回 1', rbRun.status === 1, String(rbRun.status) + ' ' + rbRun.stdout + rbRun.stderr)
const alphaText = exists(rb, 'projects/alpha-old/alpha-old.md') ? read(rb, 'projects/alpha-old/alpha-old.md') : ''
const betaText = exists(rb, 'projects/beta-old/beta-old.md') ? read(rb, 'projects/beta-old/beta-old.md') : ''
check('回滚后 alpha 回到原位且内容未串位', alphaText.includes('alpha 项目页') && !alphaText.includes('beta 项目页'), alphaText)
check('回滚后 beta 回到原位且内容未串位', betaText.includes('beta 项目页') && !betaText.includes('alpha 项目页'), betaText)
check('回滚后没有共享目标目录残留', !exists(rb, 'projects/collide'))
const leftovers = []
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.endsWith('.__mv__')) { leftovers.push(path.join(dir, e.name)); continue }
    if (e.isDirectory()) walk(path.join(dir, e.name))
  }
}
if (exists(rb, 'projects')) walk(path.join(rb, 'projects'))
check('回滚后没有 .__mv__ 残留', leftovers.length === 0, leftovers.join(','))

const failed = results.filter((ok) => !ok).length
console.log('\n---- ' + (results.length - failed) + ' passed, ' + failed + ' failed ----')
fs.rmSync(rb, { recursive: true, force: true })
if (failed > 0) process.exitCode = 1
