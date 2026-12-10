import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// ---- kb-search 守卫：显式库根校验 + 记忆层词边界 ----
// A) 位置参数 kb_root 传错（不存在 / 缺 paths.yaml / 缺 memory/）时必须 exit 2 并说清缺什么，
//    不能把「路径错」伪装成「这个主题没入库」——那会让调用方把环境问题当成结论。
// B) 记忆层曾用裸子串：查 oa 命中 oaid/caid，查 ai 命中 email。必须与卡片层同一套
//    term_matcher 词边界，且 df 与 primary_hit 用同一判定（否则打分和入选条件会打架）。

const here = path.dirname(fileURLToPath(import.meta.url))
const tool = path.join(here, '..', 'skills', 'local-kb', 'tools', 'kb-search.py')
const py = process.env.PYTHON ?? 'python3'

const results = []
const check = (name, ok, detail = '') => {
  results.push(ok)
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  ' + detail))
}

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-search-guard-'))
const mk = (rel) => fs.mkdirSync(path.join(base, rel), { recursive: true })
const writeIn = (root, rel, text) => {
  const abs = path.join(root, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, text)
}
const run = (args, env) => spawnSync(py, [tool, ...args], { encoding: 'utf8', env: { ...process.env, ...(env || {}) } })

// 合法库根 = paths.yaml + memory/，与真实库同构；测试全部落在临时目录，不碰 ~/.local-kb
const kb = path.join(base, 'kb')
writeIn(kb, 'paths.yaml', '')
writeIn(kb, 'memory/MEMORY.md', '# Index\n')

// A1. 路径根本不存在：旧实现在这里打印「未命中：这个主题多半没入库」并 exit 0
const noSuch = path.join(base, 'no-such-kb')
const a1 = run(['任意词', noSuch, '--no-auto'])
check('缺库路径 exit 2', a1.status === 2, 'status=' + a1.status + ' stdout=' + a1.stdout)
check('缺库路径说明缺 paths.yaml/memory', (a1.stderr || '').includes('paths.yaml') && (a1.stderr || '').includes('memory'), a1.stderr)
check('缺库路径不冒充「未入库」', !(a1.stdout || '').includes('未命中'), a1.stdout)

// A2. 有 memory/ 但没有 paths.yaml：不是库根
const noPaths = path.join(base, 'no-paths')
mk('no-paths/memory')
const a2 = run(['任意词', noPaths, '--no-auto'])
check('缺 paths.yaml 被拒', a2.status === 2 && (a2.stderr || '').includes('paths.yaml'), 'status=' + a2.status + ' ' + a2.stderr)

// A3. 有 paths.yaml 但没有 memory/：不是库根
const noMemory = path.join(base, 'no-memory')
mk('no-memory')
fs.writeFileSync(path.join(noMemory, 'paths.yaml'), '')
const a3 = run(['任意词', noMemory, '--no-auto'])
check('缺 memory/ 被拒', a3.status === 2 && (a3.stderr || '').includes('memory'), 'status=' + a3.status + ' ' + a3.stderr)

// A4. 合法库根不能被误杀：正常检索记忆并 exit 0
writeIn(kb, 'memory/zebra-note.md', ['---', 'name: zebra-note', 'description: 斑马线配色约定', 'type: reference', '---', '', '全局记忆：zebra 指斑马线配色。', ''].join('\n'))
const a4 = run(['zebra', kb, '--no-auto'])
check('合法库根 exit 0', a4.status === 0, 'status=' + a4.status + ' ' + a4.stderr)
check('合法库根仍能搜到记忆', (a4.stdout || '').includes('zebra-note.md'), a4.stdout)

// A5. 默认根（没传位置参数）不受这层显式校验影响：设置指向不存在的库时照旧走「未入库」
const cfgHome = path.join(base, 'cfg-home')
fs.mkdirSync(path.join(cfgHome, 'local-kb'), { recursive: true })
fs.writeFileSync(path.join(cfgHome, 'local-kb', 'settings.json'), JSON.stringify({ parent: path.join(base, 'cfg-parent') }))
const a5 = run(['任意词', '--no-auto'], { DSH_HOME: cfgHome })
check('默认根缺库不报 exit 2', a5.status === 0, 'status=' + a5.status + ' ' + a5.stderr)

// B. 记忆层词边界：与卡片层 term_matcher 同一判定
const kb2 = path.join(base, 'kb-mem')
writeIn(kb2, 'paths.yaml', '')
writeIn(kb2, 'memory/MEMORY.md', '# Index\n')
// 干扰样本：只含 oaid/caid/email 这类「把 oa、ai 包在更长 ASCII 词里」的正文
writeIn(kb2, 'memory/oauth-fields.md', ['---', 'name: oauth-fields', 'description: 登录字段', 'type: reference', '---', '', '第三方登录用 oaid 与 caid 定位用户，回调里校验 state。', ''].join('\n'))
writeIn(kb2, 'memory/email-note.md', ['---', 'name: email-note', 'description: 通知渠道', 'type: reference', '---', '', 'email 通知走 SMTP，失败重试三次。', ''].join('\n'))
// 正样本：真有独立词 oa / ai 的记忆，证明边界收紧后不是把所有结果都砍掉
writeIn(kb2, 'memory/oa-real.md', ['---', 'name: oa-real', 'description: 系统对接', 'type: reference', '---', '', 'OA 系统对接负责审批流与组织架构同步。', ''].join('\n'))
writeIn(kb2, 'memory/ai-real.md', ['---', 'name: ai-real', 'description: 模型接入', 'type: reference', '---', '', '用 ai 模型做摘要，输出走缓存。', ''].join('\n'))

const memOf = (out) => (out.split('相关记忆')[1] || '')
const oa = run(['oa', kb2, '--no-auto'])
const oaMem = memOf(oa.stdout || '')
check('查 oa 不命中 oaid/caid', !oaMem.includes('oauth-fields.md'), oa.stdout)
check('查 oa 仍命中独立词 OA', oaMem.includes('oa-real.md'), oa.stdout)

const ai = run(['ai', kb2, '--no-auto'])
const aiMem = memOf(ai.stdout || '')
check('查 ai 不命中 email/caid', !aiMem.includes('email-note.md') && !aiMem.includes('oauth-fields.md'), ai.stdout)
check('查 ai 仍命中独立词 ai', aiMem.includes('ai-real.md'), ai.stdout)

// P2. 片段定位也要词边界：正文里的 oaid 不能给「oa」贡献片段（否则行号指向无关行）
const snipFile = path.join(base, 'snip.md')
fs.writeFileSync(snipFile, ['oaid 字段说明', 'oa 系统对接', '普通行'].join('\n'))
const snipCode = [
  'import importlib.util, sys',
  'spec = importlib.util.spec_from_file_location("kbsearch", sys.argv[1])',
  'm = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)',
  'print(m.snippets(sys.argv[2], ["oa"], []))',
].join('\n')
const snip = spawnSync(py, ['-c', snipCode, tool, snipFile], { encoding: 'utf8' })
check('片段里 oa 不命中 oaid', snip.stdout.trim() === "[(2, 'oa 系统对接')]", snip.stdout + snip.stderr)

// C. 卡片重建失败：旧实现只打一句提示、吞掉子进程 stderr，仍用旧卡片打分并 exit 0。
// 用工具的临时副本 + 一个必定失败的 kb-card.py 来造失败，不改仓库文件、也不依赖权限位。
const toolsCopy = path.join(base, 'tools-copy')
fs.mkdirSync(toolsCopy, { recursive: true })
for (const name of ['kb-search.py', 'kb_common.py']) {
  fs.copyFileSync(path.join(path.dirname(tool), name), path.join(toolsCopy, name))
}
writeIn(toolsCopy, 'kb-card.py', ['import sys', 'sys.stderr.write("boom: 卡片目录不可写\\n")', 'sys.exit(3)', ''].join('\n'))

const kb3 = path.join(base, 'kb-cards')
writeIn(kb3, 'paths.yaml', '')
writeIn(kb3, 'memory/MEMORY.md', '# Index\n')
writeIn(kb3, 'docs/plugin.md', ['---', 'title: 插件检索', '---', '', '插件检索的实现细节。', ''].join('\n'))
// 先建好一批旧卡片，让失败后的检索有旧卡片可用（才能验证「来自旧卡片」的标注）
spawnSync(py, [path.join(path.dirname(tool), 'kb-card.py'), kb3], { encoding: 'utf8' })
check('造出旧卡片', fs.existsSync(path.join(kb3, '.kb-index', 'cards')), '旧卡片未生成')
const c = spawnSync(py, [path.join(toolsCopy, 'kb-search.py'), '插件', kb3, '--rebuild'], { encoding: 'utf8' })
check('重建失败 exit 1', c.status === 1, 'status=' + c.status + ' stdout=' + c.stdout)
check('重建失败透出子进程 stderr 尾部', (c.stderr || '').includes('卡片目录不可写'), c.stderr)
check('重建失败标注旧卡片', (c.stdout || '').includes('以下结果来自旧卡片（可能过期）'), c.stdout)
check('重建失败仍给出旧卡片结果', (c.stdout || '').includes('docs/plugin.md'), c.stdout)

const failed = results.filter((ok) => !ok).length
console.log('\n---- ' + (results.length - failed) + ' passed, ' + failed + ' failed ----')
fs.rmSync(base, { recursive: true, force: true })
if (failed > 0) process.exitCode = 1
