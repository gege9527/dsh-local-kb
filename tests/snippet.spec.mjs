import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// ---- 检索片段定位：行号必须落在正文，不能停在 frontmatter ----
// 旧实现从头扫、命中任一词就收前 3 行：title/description 里的普通 bigram 命中后，
// 片段全落在元数据上（实测真实库 8 条查询 55 个片段里 19 个 L≤8），行号给 AI 也没用。

const here = path.dirname(fileURLToPath(import.meta.url))
const toolsDir = path.join(here, '..', 'skills', 'local-kb', 'tools')
const py = process.env.PYTHON ?? 'python3'
const kb = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-snippet-'))
const write = (rel, text) => {
  const abs = path.join(kb, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, text)
}
write('paths.yaml', '')
write('memory/MEMORY.md', '# Memory Index\n')
write('docs/body-hit.md', [
  '---',
  'title: "知识库检索 指南"',
  'description: "知识库检索的元数据说明"',
  'type: doc',
  '---',
  '',
  '# 正文标题',
  '',
  '这里讲知识库检索的实现细节与召回顺序。',
  '第二段是无关内容。',
].join('\n'))
write('docs/frontmatter-only.md', [
  '---',
  'title: "知识库检索 速查"',
  'description: "知识库检索"',
  'type: doc',
  '---',
  '',
  '# 另一个标题',
  '',
  '正文完全不提那两个词。',
].join('\n'))

const run = (q) => spawnSync(py, [path.join(toolsDir, 'kb-search.py'), q, kb, '--limit', '5'],
  { encoding: 'utf8', timeout: 120000 })

const results = []
const check = (name, ok, detail = '') => {
  results.push(ok)
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  ' + detail))
}

const out = (run('知识库检索').stdout || '')
// 按文档块解析：输出里每个文档以「序号. 路径」开头，其后的 L 行属于它
const blocks = out.split(/^\d+\. /m).slice(1)
const blockOf = (name) => blocks.find((b) => b.split('\n')[0].includes(name)) || ''
const linesIn = (b) => [...b.matchAll(/^\s+L(\d+):/gm)].map((m) => Number(m[1]))
const bodyHit = blockOf('body-hit.md')
const fmOnly = blockOf('frontmatter-only.md')
check('检索有片段', linesIn(bodyHit).length > 0, out.slice(0, 300))
check('正文有命中时片段都在正文（> 5）', linesIn(bodyHit).length > 0 && linesIn(bodyHit).every((n) => n > 5), JSON.stringify(linesIn(bodyHit)))
check('片段命中正文原句', /实现细节/.test(bodyHit), bodyHit.slice(0, 200))

// 兜底：正文一次都不命中时仍要给片段（否则只剩摘要，等于没定位）
check('正文无命中时仍有片段（frontmatter 兜底）', linesIn(fmOnly).length > 0, fmOnly.slice(0, 200))

const failed = results.filter((r) => !r).length
console.log('\n---- ' + (results.length - failed) + ' passed, ' + failed + ' failed ----')
fs.rmSync(kb, { recursive: true, force: true })
if (failed > 0) process.exitCode = 1
