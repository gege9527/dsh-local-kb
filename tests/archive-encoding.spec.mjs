import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// ---- kb-archive-project：非 UTF-8 的 md 不回写（不产生 U+FFFD），只报进「未改写（非 UTF-8）」 ----
// 以前用 errors="replace" 读、命中后整文件回写：任意一篇 GBK 笔记提到被归档项目，就被写成乱码，
// 而备份 tar 不含它 → 不可恢复。本 spec 用真实 GBK 字节（"中" = D6 D0）复现。

const here = path.dirname(fileURLToPath(import.meta.url))
const tool = path.join(here, '..', 'skills', 'local-kb', 'tools', 'kb-archive-project.py')
const py = process.env.PYTHON ?? 'python3'

const results = []
const check = (name, ok, detail = '') => {
  results.push(ok)
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  ' + detail))
}

const kb = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-arch-enc-'))
const write = (rel, data) => {
  const abs = path.join(kb, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, data)
}
const exists = (rel) => fs.existsSync(path.join(kb, rel))
const read = (rel) => fs.readFileSync(path.join(kb, rel), 'utf8')
const bytes = (rel) => fs.readFileSync(path.join(kb, rel))

// GBK 的 "中"：D6 D0，在 UTF-8 里是非法序列，严格解码必失败
const gbkZhong = Buffer.from([0xd6, 0xd0])
const legacy = (ref) => Buffer.concat([
  Buffer.from('---\ntitle: legacy\n---\n\n见 ' + ref + '\n', 'utf8'),
  gbkZhong,
  Buffer.from('\n', 'utf8'),
])

const page = (id) => '---\ntitle: ' + id + '\nproject_id: ' + id + '\n---\n\n## 项目资料\n'

write('paths.yaml', [
  'proj-gbk:',
  '  path: /tmp/does-not-matter/proj-gbk',
  '  git_remote: none',
  'proj-keep:',
  '  path: /tmp/does-not-matter/proj-keep',
  '  git_remote: none',
  '',
].join('\n'))
write('memory/MEMORY.md', '# Global Memory Index\n')
write('projects/proj-gbk/proj-gbk.md', page('proj-gbk'))
write('projects/proj-keep/proj-keep.md', page('proj-keep'))

// 1) 被归档项目目录里的 GBK 笔记（引用自己项目）
const inSrc = 'projects/proj-gbk/legacy-gbk.md'
write(inSrc, legacy('projects/proj-gbk/proj-gbk.md'))

// 2) 别的项目里的 GBK 笔记：这篇才是「命中后整文件回写」的直接受害者
const sibling = 'projects/proj-keep/docs/legacy-gbk.md'
write(sibling, legacy('projects/proj-gbk/proj-gbk.md'))

// 3) 正常 UTF-8 引用，必须照旧被改写（别为了安全把所有文件都跳过）
write('projects/proj-keep/docs/ref.md', '---\ntitle: ref\n---\n\n见 projects/proj-gbk/proj-gbk.md\n')

// 先确认造出来的确实是非法 UTF-8，否则后面断言没意义
let strictOk = true
try {
  new TextDecoder('utf-8', { fatal: true }).decode(bytes(sibling))
} catch { strictOk = false }
check('造出非法 UTF-8 样本', !strictOk)

const origInSrc = bytes(inSrc)
const origSibling = bytes(sibling)
const run = (args) => spawnSync(py, [tool, kb, ...args], { encoding: 'utf8' })

// dry-run 就要看得到，且不写盘
const dry = run(['--id', 'proj-gbk', '--dry-run'])
check('dry-run 成功', dry.status === 0, dry.stdout + dry.stderr)
check('dry-run 报告含「未改写（非 UTF-8）」', dry.stdout.includes('未改写（非 UTF-8）'), dry.stdout)
check('dry-run 列出项目内 GBK 路径', dry.stdout.includes(inSrc), dry.stdout)
check('dry-run 列出别处 GBK 路径', dry.stdout.includes(sibling), dry.stdout)
check('dry-run 不动目录', exists('projects/proj-gbk') && !exists('archive/projects/proj-gbk'), dry.stdout)
check('dry-run 不动字节', bytes(inSrc).equals(origInSrc) && bytes(sibling).equals(origSibling))

// apply
const apply = run(['--id', 'proj-gbk', '--apply', '--no-check'])
check('归档成功', apply.status === 0, apply.stdout + apply.stderr)
check('目录移入 archive',
  !exists('projects/proj-gbk') && exists('archive/projects/proj-gbk/proj-gbk.md'), apply.stdout)

// 项目内 GBK 笔记随目录搬走，字节必须一模一样
const movedInSrc = 'archive/projects/proj-gbk/legacy-gbk.md'
check('项目内 GBK 文件字节未改动', exists(movedInSrc) && bytes(movedInSrc).equals(origInSrc),
  exists(movedInSrc) ? bytes(movedInSrc).toString('hex') : 'missing')

// 别处 GBK 笔记被「命中」但绝不能回写（P0 回归点）
check('别处 GBK 文件字节未改动', bytes(sibling).equals(origSibling), bytes(sibling).toString('hex'))
check('别处 GBK 文件无 U+FFFD', !bytes(sibling).includes(Buffer.from([0xef, 0xbf, 0xbd])))

// 报告可见：section + 数量 + 路径
check('报告含「未改写（非 UTF-8）」', apply.stdout.includes('未改写（非 UTF-8）'), apply.stdout)
check('报告给出未改写数量 2', /未改写（非 UTF-8）[:：]\s*2\s*个/.test(apply.stdout), apply.stdout)
check('报告含项目内 GBK 路径', apply.stdout.includes(inSrc), apply.stdout)
check('报告含别处 GBK 路径', apply.stdout.includes(sibling), apply.stdout)
check('汇总行给出非 UTF-8 数量', /非 UTF-8 未改写 2 个/.test(apply.stdout), apply.stdout)

// 正常 UTF-8 引用照常改写
check('UTF-8 引用仍被改写',
  read('projects/proj-keep/docs/ref.md').includes('archive/projects/proj-gbk/proj-gbk.md'),
  read('projects/proj-keep/docs/ref.md'))

// 已登记的其它项目不受影响
check('保留其它 paths 条目', read('paths.yaml').includes('proj-keep:'), read('paths.yaml'))

const failed = results.filter((ok) => !ok).length
console.log('\n---- ' + (results.length - failed) + ' passed, ' + failed + ' failed ----')
fs.rmSync(kb, { recursive: true, force: true })
if (failed > 0) process.exitCode = 1