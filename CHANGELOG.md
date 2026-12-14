# Changelog

## 0.6.9 — 2026-12-14

### 随包技能加载入口

DSH 的模型侧技能目录只给名称与描述、不给路径；用户技能目录里没有 `local-kb`，
模型据此按 `~/.dsh/skills/<name>/SKILL.md` 猜路径，落空后继续枚举文件系统。

- 常驻规则新增「技能文件在哪」：技能随插件包分发，不在用户技能目录，也不在知识库目录；
  先调 `skill` 工具加载 `local-kb`，用返回的 base directory 拼相对路径，禁止 ls/find/grep 找技能文件。
- `SKILL.md` 描述补同一句加载方式，模型在目录阶段即可见。
- 知识地图、grep 提醒、长对话提醒、体检提醒统一改为「先调 skill 工具加载」。
- 回归断言：规则含加载入口、不含「见技能 `SKILL.md`」、描述含加载方式。
- 注入仍不写本机绝对路径（`tests/inject.spec.mjs` 既有断言不变）。

## 0.6.8 — 2026-12-10

> 这一版主题是「静默失败」：都是不报错、直接给错误结论的路径。

### apply_patch 接入知识库判定（P0）

`apply_patch` 的路径写在补丁正文里（没有 `file_path`），而四道闸只认 `file_path`：
写 KB 不进体检与自动同步、索引 200 行硬上限可绕过、`*** Delete File` 与 Move 到库外都不拦。
新增 `patchPaths()` / `patchDelta()` / `patchWritesKb()`，`judgeKbDelete` 与 `judgeIndexWrite` 各加分支；
`execWritesKb` 抽成导出的 `toolWritesKb()`（可以单测）。测试 `tests/apply-patch.spec.mjs`（9 条）。

### 脚本的根校验与编码（P0）

- **kb-check 只判 `isdir`**：传普通目录（插件仓库根）也打印「通过（0 警告）」exit 0，闸门等于失效。
  现在要求 `paths.yaml` 与 `memory/MEMORY.md` 同时存在，缺即 errors / exit 1（JSON `ok=false`）。
  与 `kb-add-project` / `kb-archive-project` 的「缺 paths.yaml 即拒绝」同口径。`tests/kb-check-root.spec.mjs`（21 条）。
- **kb-archive-project 用 `errors="replace"` 读 + 整文件回写**：库里一篇 GBK 文档提到该项目，
  归档时会被写成 U+FFFD，而备份 tar 不含它 —— 唯一的副本就这么没了。现在 strict 解码，
  失败的文件不回写并列进「未改写（非 UTF-8）」报告。`tests/archive-encoding.spec.mjs`（19 条）。
- **kb-search 显式库根不校验**：传不存在的路径会报「这个主题多半没入库」并 exit 0。现在缺库、缺 paths.yaml、
  缺 memory/ 一律 stderr 说明 + exit 2。`tests/kb-search-guard.spec.mjs`（18 条）。

### 同步与长任务（P0/P1）

- **手动上传没走队列**：`handlers.sync` 直接调 `runSync`，`download` 也不排队。连点两次「立即同步」
  就是两个 `syncRoot` 并发，模块级 `_confirmedDirs` 互相 clear、`fileMap` 后写覆盖先写。
  新增 `enqueue()`：自动同步、手动上传、云端下载走同一条链；搬迁期间 `runSync` / `download` 直接跳过。
- **前端 30 秒假超时**：大库首传（1547 文件 / 13MB）超 30s 就报红，服务端不感知取消、跑完还记 `ok`，
  用户再点一次又与它并发。上传 / 下载 / 迁移改 `postJsonLong`（不设超时）；迁移与上传/下载按钮互斥；
  `getJson` 判 `r.ok`；`refreshState` 失败不再静默，显示原因 + 重试；打开文件夹按平台选 app 并显示 4xx 原因；
  `autoSync` 开关不再顺带把未保存的 `remoteDir` 落盘。

### 注入（P1/P2）

- **缓存只按 10 秒 TTL**：写完索引的下一步注入的还是旧内容，看起来像「写了没生效」，于是重复追加。
  现在每步 `stat` 比对 mtime/size，文件删了也不再注入旧文本。`tests/inject-cache.spec.mjs`（3 条）。
- **注入总量无预算**：单段 120 行 × 项目/父项目/全局三段 = 名义 360 行。新增 `INDEX_TOTAL_LINES=200`、
  `INDEX_TOTAL_BYTES=20KB` 二次截断（项目段在前，先压末尾的全局段）。

### 体检与搬迁（P1）

- **预警线 = 截断线**：`NEAR_INJECT_LINES` 曾与注入上限同为 120 且判 `>`，121 行才提示，而 120 行就已截断 ——
  告警永远晚于内容丢失。现在预警 110 且判 `>=`；audit 的 cap 断言改成「文档镜像注入，预警必须严格小于注入」的关系式，
  不再死盯三个数字相等。
- **kb-move 回滚按 `isdir(dst)` 反推**：`dst` 可能是前一条已 promotion 成功的目录，失败时会把别的项目搬错位。
  现在只回滚登记过的成功条目。
- **多项目 `--scan` 的引用改写**：`ref_files` 是 plan 期快照，前一次 rename 已把文件挪走就静默跳过，
  结果依赖 `paths.yaml` 顺序。现在先把路径按所有 moves 重映射再读写。`tests/kb-move-rollback.spec.mjs`（16 条）。

### 检索质量与同步开销（P1/P2）

- **kb-search 记忆层用裸子串**：`oa` 命中 `oaid`/`caid`，`ai` 命中 `email`；卡片层有词边界、记忆层没有。
  现在两侧同一判定（含片段打分与兜底扫描）。
- **卡片重建失败假装可用**：吞掉子进程 stderr，继续用旧卡片打分且 exit 0。现在打 stderr 尾部、
  标注「以下结果来自旧卡片（可能过期）」并 exit 1。
- **同步遍历不剪枝**：`listFiles` 会 walk 进 `.kb-index/`（上千张卡）与 `.backup/`（整库快照）再逐个过滤。
  现在目录级跳过；`overview` 数文档改限流并发 6。

### 杂项

- 兼容声明补 `0.2.3-alpha.4`。
- `runKbCheck` 的注释改成与实际一致（以 JSON 的 errors/warns 为准，退出码只表达有无错误）。

### 测试

`npm test` 34 组全绿；新增 6 个 spec：apply-patch（9）、inject-cache（3）、kb-check-root（21）、
archive-encoding（19）、kb-move-rollback（16）、kb-search-guard（18）。
### P0 审计修复（tests/audit-p0.spec.mjs 基线）

把 6 条「会静默给出错误答案」的行为固化成可复现断言（红=有 bug，绿=正确），并逐条修掉：

- **体检退出码语义**：`kb-check.py` 只告警时曾打印「通过」却 `exit 2`，与技能铁律「退出码非 0 = 有错误」冲突。
  现在 0 = 通过（警告见 `warns`），1 = 有错误；host 侧改从 JSON `warns` 判定 warn 状态（保留旧版 2 的兼容）。
- **配置损坏不再静默回落**：`kb_common.resolve_root()` 只吞 `FileNotFoundError`；settings.json 损坏 / 不可读 /
  父目录非绝对路径时向 stderr 报错并 `exit 2`，不再拿默认库跑出「这个主题没入库」的假答案。
- **卡片名冲突**：`slug_of` 会把 `/`、`_`、`-` 折成同一个 slug，`docs/a/b.md` 与 `docs/a-b.md` 互相覆盖。
  新增 `card_slugs()`：撞车的成员统一加内容哈希后缀；`CARD_VERSION` 7 → 8 触发一次整库重建。
- **建档不再覆盖**：`kb-add-project.py` 目标文件已存在时拒绝（`exit 2`），确需重建加 `--force`。
- **注入上限同源**：`references/memory.md` 的 80 行/8KB → 120 行/12KB，与 `inject.js` 的 `DEFAULT_INDEX_MAX_LINES` 一致；
  `kb-check.py` 的预警线定在 110（必须严格小于截断点，见上文 0.6.8 的「预警线 = 截断线」）。
- **门禁判据改路径化**：`touchesKb` 不再用 `includes('.local-kb')` 子串（注释里写一句、`.local-kb-fake` 都能放行），
  改为用 `commandPathTokens` + `classifyPath` 判断真实路径是否落在库内。

测试：`node tests/audit-p0.spec.mjs`（7 条断言，已并入 `npm test`）。

### 搬迁安全（4 条，tests/relocate-safety.spec.mjs）

- **设置写盘失败不再假成功**：`savePluginSettings` 返回 `{ ok, reason }`；写失败时搬迁删掉已复制的副本、内存根不动，
  返回 `SETTINGS_FAILED`。旧代码用 `next.parent === null` 判失败 —— 该分支不可达（实测），写失败仍切内存根，
  重启回落旧位置、两份库并存。
- **搬迁期拒绝写入**：`tools.guard` 在 `relocating.state` 非空时拒绝一切 KB 写入。复制到 rename 之间写进旧库的内容
  新库没有，切过去就丢；状态在 handler 第一个 await 之前置位，guard 是同步的，窗口能挡住。
- **搬迁单飞**：并发第二次返回 `409 BUSY`，不再互相覆盖目标目录。
- **复制校验比内容**：`measureTree({ hash: true })` 逐文件 sha256，同字节数不同内容不再放过。

测试：`node tests/relocate-safety.spec.mjs`（8 条断言，已并入 `npm test`）。

### 搬迁与同步性能（实测）

- **搬迁排除生成物**：`.kb-index/`（1013 张卡 / 4 MB）与 `.backup/`（26 MB 回滚快照）不再复制。
  实测 2567 文件 / 38.6 MB → 1546 文件 / 12.6 MB；预检报的也是实际复制量。
- **同步无删除时跳过远端扫描**：只有「本地删过文件」或「没有基准（首次 / 换远端目录）」才 PROPFIND 全树；
  日常改一篇笔记省掉一次全远端遍历。
- **卡名映射缓存：实测后回滚**。读 166 KB 映射 0.39s vs 现场算 slug 0.34s —— 负优化，已撤回。

### 检索片段定位（tests/snippet.spec.mjs）

- `snippets()` 不再「从头扫、命中任一词就取前 3 行」：frontmatter 的 title/description 命中普通 bigram 后，
  片段全落在 YAML 上（实测 8 条查询 55 个片段里 19 个 L≤8），AI 拿行号去读只能读到元数据。
- 现在按「主词命中数×词长 + 辅助词」给正文每行打分取最高分，frontmatter 区不参与；
  正文一次都不命中时才退回全文扫描（保证仍有片段）。
- 实测：frontmatter 片段 19/55（35%）→ 1/54（1.9%）。


## 0.6.7 — 2026-11-25

### 技能路径按 DSH 标准

症状：同一份 KB 在两处跑出相反结论 —— 插件随包的 `kb-check.py` 报「钩子超长 3 行」，
另一份手工拷贝的旧版技能（没有这项检查）报 0 警告，模型据此以为「修好了」。

- **`kbSearchPath()` 只认包内**：删掉 `$DSH_HOME/skills/local-kb` 回落；包内脚本缺失时返回 null，
  注入回落成纯 grep 提示。
- **技能内一律相对路径**：`SKILL.md` 与 `references/*.md` 的 `tools/kb-*.py` 不再带前缀。
  DSH 加载技能时在 `<skill_resources>` 里给出 `Base directory for this skill`，并说明技能提到的
  相对路径按它解析（`packages/skill/skill/src/index.ts` 的 `renderResourceHint`）。
  删掉自造的 `<技能目录>` / `<SKILL_DIR>` 占位符 —— 标准里没有这种变量。
- **注入里不拼任何路径**：知识地图与体检 / 压缩提醒改成「用技能 local-kb 的 `tools/kb-search.py`」，
  既不写本机绝对路径（换机器即错），也不写需要人工替换的占位符。
- **测试**：`inject.spec` 反断言规则与地图不含 `/Users/`、`/home/`、`python3 /`。

## 0.6.6 — 2026-11-24

### 位置与配置收敛

- **位置只有一个来源**：`$DSH_HOME/local-kb/settings.json` 的 `parent`，库根固定 `<parent>/.local-kb`。
  目录名是工具链契约，不接受自定义库名。
- **删掉 10 项插件配置**：`injectContext` / `injectMaxLines` / `injectMaxBytes` / `injectDescriptions` /
  `injectRules` / `indexCap` / `compactionReminder` / `reminderPressure` / `migrateLegacy` / `kbRoot`
  都是内部固定策略，值写死，不再读 `cordis.patch.yml`。`cordis.patch.yml` 里 `local-kb` 行去掉 `config`。
- **删掉 `KB_ROOT` 环境变量**：插件与脚本读同一份设置，位置参数仍可用，不再需要 shell 配置。
- **脚本同源**：`kb_common.resolve_root()` 读 `settings.json` 的 `parent`，缺省回落 `~/.local-kb`；
  `kb-search` / `kb-check` / `kb-card` 三个脚本改用它。
- **同步状态去哈希**：目录固定 `$DSH_HOME/local-kb/state/`（原按路径 sha256 分桶）。
  `meta.rootPath` 记录基准指纹 —— 库根变了就作废基准、下次全量重传，否则增量会漏传。
- **文档**：README「配置」「知识库位置」重写；技能里 `KB_ROOT` 覆盖说明改为「设置页换位置」。
- **测试**：默认根断言改读 `settings.parent`；`apply` 不再接受 `kbRoot` 参数。

### 设置页改位置

- **位置卡可改位置**：填父目录 → 预检 → 确认 → 迁移，设置页显示当前阶段（复制 / 校验 / 切换 / 改名）。
- **预检拒绝**：父目录不可写、目标已有同名 `.local-kb`、与当前库重叠、库缺 `paths.yaml` —— 拒绝时不做任何改动。
- **迁移四步**：复制到 `<父目录>/.local-kb.incoming-<时间>/` → 比对文件数与字节数 → 写设置并换内存根
  （立即生效，不用重启）→ 旧目录改名 `.local-kb-old-<YYYYMMDDHHmmss>`。
- **失败不留半成品**：复制/校验失败删临时目录；切换成功但改名失败不影响库可用。
- **测试**：新增 `relocate.spec`（预检拒绝矩阵 + 复制校验 + 命名规则）与 `relocate-e2e.spec`
  （经 API 走完整链路，验证库根热生效）。

### 体检告警闭环

- **告警回传**：写入知识库后的 `kb-check` 结果不再只落设置页状态——未处理的警告经 `tools/post-execute`
  附到下一次工具结果里，模型当场就看到「哪条、第几行、怎么修」。同一组告警只提示一次
  （按告警文本签名去重），修好或换新告警才再提示。
- **告警带定位**：时效性警告带 `文件:行` 并给修法（加 `> 截至 YYYY-MM-DD：…` 或改 `status: completed`）；
  索引钩子超长警告列出 `MEMORY.md:行(字数)`，最多 8 处，其余计数。
- **协议补格式**：`references/memory.md` 写明历史化标注格式，以及 `status: active` 与无 `status` 的
  项目笔记都会触发时效检查——此前只有校验器知道，读协议的人无从遵循。
- **测试**：`kb-check.spec` 加行号与修法断言、超长钩子用例；`reminder.spec` 覆盖告警回传的去重与边界。

### 后续计划

- 历史版本备份：服务端 `versions/`，每 5 次写入打包一次，保留 5 份，恢复由人工下载解压；
  镜像删除需排除 `versions/`。

## 0.6.5 — 2026-11-20

### 记忆字段与规则一致性

- **`name` 必须等于文件名**：常驻规则写明——记忆 frontmatter 的 `name` 取文件名（kebab slug），
  中文标题只放正文 H1 与索引钩子。此前规则只说「五字段」，模型易把中文标题写进 `name`，
  校验报错后又容易改成另一个中文名。
- **写记忆前读协议**：常驻规则新增一句——先读 `references/memory.md`（召回 + 字段 + 写入自检），
  模板见 `references/templates.md`。
- **校验报错给修复值**：`kb-check` 报「name 与文件名不一致」时直接输出 `应改成 name: <文件名>`
  与中文标题的落点。
- **维护铁律改准**：常驻块改动 mtime 缓存生效（≤10 秒），0.5.0 起不再写 `~/.dsh/AGENTS.md`、
  不复制技能副本；删掉会诱导重复注入的旧指引。
- **测试**：`kb-check.spec` / `skill-content.spec` / 载荷校验全绿。
## 0.6.4 — 2026-11-19

### 写入前置：未入库先入库

- **规则收成一句**：给项目写知识（项目页、`docs/`、`memory/`）前，看注入地图的「当前项目」行；
  未标注或标「未入库」→ 直接跑 `kb-add-project.py` 建档（空文件夹也建），再写。
- **去掉「先问是否建档」**：上一版把建档交给用户确认，模型实际会自行推断「测试/临时」绕过录入；
  现在默认直接建档；用户明确说别建档时按用户指令，不自行推断。
- **堵住全局 `docs/` 旁路**：项目相关文档不得放进全局 `docs/` 绕过建档。
- **全文保留细节**：半建档补项目页、ops-project 不建目录、建档 exit 1 先修错误。
- **测试**：inject 断言匹配新文案。

## 0.6.3 — 2026-11-19

### 跨平台与位置

- **默认根统一**：`kb-check` / `kb-card` / `kb-search` 的默认知识库根改为读 `KB_ROOT` 环境变量，
  其次 `~/.local-kb`，与插件侧一致；此前只读 `~/.local-kb`，库改到别处后脚本会查错目录。
- **Windows 路径**：项目 id 推导同时接受 `/` 与 `\`（含盘符），不再把整条 `C:\...` 当成一段。
- **文档**：快速开始不再提改位置；配置段新增「知识库位置」（优先级：配置 > 环境变量 > 默认）
  与「命名不可改」（`MEMORY.md`/`paths.yaml`/`archive/` 等契约）；新增「平台支持」矩阵。
- **测试**：新增「默认根读 KB_ROOT」「Windows 路径分段」两条断言。

### 写入前置

- **先入库再写**：常驻规则（`agents-snippet.md`）新增一条——写项目记忆前确认 `projects/<id>/<id>.md`
  存在且 `paths.yaml` 有登记；缺失先跑 `kb-add-project.py`，**禁止只回复「已记住」而不落盘**。
- **注入文案改硬**：地图里「当前目录未入库」原先写「说一句即可建档」（可选语气），改为
  「必须先用 kb-add-project.py 建档，禁止只口头确认」；「未登记」行补上动作后缀。
- **测试**：inject 断言改成匹配新文案。

## 0.6.2 — 2026-11-19

### 检索质量

- **问句骨架剥离**：`STOP_PHRASES` 补「在哪 / 是多少」，并把「怎么实现 / 如何实现 / 在哪实现 /
  在哪里实现」排在疑问副词之前。此前「置信分级在哪实现」整句成一个主词，永远命不中卡片，
  而「实现」反而把 GitHub Actions 文档顶到第一；现在命中 `projects/dsh-local-kb/dsh-local-kb.md`
  且判 strong。
- **置信封顶**：`grade_hits` 新增两条降级——主词一个都没命中、或查询里的 ASCII 实体词
  （k8s、vue…）全落空时，bigram 覆盖率再高也不报 strong。「记忆索引上限是多少」由 strong
  降为 moderate；「怎么部署到k8s」不再对通用部署文档报 strong。
- **注释与实现对齐**：`grade_hits` docstring 的覆盖率公式写成「主词+辅助词」，实际分母只有
  辅助词，已改正；`inject.js` 头部注释硬编码「25 个项目页、408 个文档」已过时，改为不写数字。
- **测试**：hit-rate 新增「疑问短语不残留实体词」「实体词落空不报强置信」两条纯函数断言与
  一条干扰文档端到端问法，并加两份干扰样本。全量 454 条断言通过；hit@1 10/11、hit@5 11/11。

### 建档工具

- **新增 `kb-add-project.py`**：一条命令完成新项目建档 —— 按全库唯一后缀推导 id
  （`/Desktop/test` → `test`；已有 `apps/api` 时 `/work/api` → `work-api`）、
  查重（同路径或同 `git_remote` 直接拒绝）、追加 `paths.yaml`、建目录与记忆索引、
  生成项目页骨架并跑体检；`--dry-run` 只看计划。新增会让已有 id 不再唯一时，显式提示
  跑 `kb-move-project.py --scan`，不偷改别人的 id。
- **命名规则单一源**：`kebab_seg` / `path_segments` / `shortest_unique_suffix` 收进
  `kb_common.py`，`kb-move-project.py` 与 `kb-check.py` 改用它，不再各写一份。
- **测试**：新增 `tests/add-project.spec.mjs`（11 条断言：唯一后缀、同名后缀、重复拒绝、
  dry-run、frontmatter 完整性），并入 `npm test`。

### 注入规范：钩子 ≤24 字

- **索引是目录不是内容仓库**：索引行 = `- [标题](文件) — 一行钩子`。
  钩子（`— ` 之后）**不得超过 24 字**，句子/状态/下一步移回笔记。
- **源头约束，不在注入层裁**：描述照常注入；`references/memory.md` 的逐行预算从「~200B」收紧到
  「24 字」，`kb-check` 汇总报警（当前全库 144 行存量待迁移，本项目/全局/父项目已清零）。
- **注入上限放宽**：`injectMaxLines` 80 → **120**、`injectMaxBytes` 8 KB → **12 KB**（短钩子下单行
  约 55–70 字符，行数是主约束；120 行给当前最大索引 74 行留余量）；索引 >100 行时 kb-check 提示归档。
- **开关**：`injectDescriptions: false` 可退回只注入指针（排错用，默认 true）。
- **测试**：inject 63 条（含 `stripDescriptions` 只削指针行、开关行为）。

### 发布安全

- **发布前隐私闸**：新增 `scripts/check-privacy.mjs`，接入 `prepublishOnly`。扫描 `package.json files`
  覆盖的全部文本文件，命中即阻断发布：本机绝对路径（`/Users/`、`/home/`、`C:\Users\`）、
  本机用户名、私钥块、疑似真实凭据、内网 IP。公开署名（`©`）与常量键名放行。
- **测试**：新增 `tests/privacy.spec.mjs`（6 条：干净通过、四类拦截、署名放行），并入 `npm test`。

### 归档

- **`kb-archive-project.py`**：整目录移入 `archive/projects/<id>/`、删 `paths.yaml` 条目、
  全库改写 `projects/<id>/` → `archive/projects/<id>/`、清卡片、跑体检；默认 dry-run。
  不在项目页或正文留「已归档」标记，不建 `archive/README.md`；恢复靠手工 `mv` + 补登记。
- **`kb-archive-note.py`**：单条记忆移入 `archive/memory/`（项目 → `archive/projects/<id>/memory/`），
  删对应 `MEMORY.md` 指针行；不留归档指针（指针只能指向本目录）。
- **协议同步**：`actions.md` 的 remove 六步改成两条命令，删掉「正文加 `> 已归档`」与
  「项目页加 `status: archived`」。
- **测试**：新增 `tests/archive-project.spec.mjs`（10 条）与 `tests/archive-note.spec.mjs`（8 条）。

## 0.6.1 — 2026-11-19

### 写入可见性

- **写入回报协议**：`SKILL.md` 与 `references/memory.md` 规定，写入知识库后必须单独一行回报
  `已写入知识库：<相对路径>`。插件不注入任何额外消息 —— 反馈来自 AI 回复本身，对话上下文不变。
- **run_code 直写识别**：PTC 模式下 AI 常用 `fs.writeFileSync('…/.local-kb/…')` 绕过写工具，
  此前不触发体检与自动同步。`tools/result` 新增 `codeWritesKb`：先认 fs 写调用，再按
  `classifyPath` 判路径；路径由变量拼接时退回到文本包含。判错方向是「多触发一次体检」，
  不是「漏同步」。
- **测试**：新增 `tests/code-write.spec.mjs`（16 条断言），并入 `npm test`。
- **文档**：README 补充写入回报与 run_code 判定的限制说明。

## 0.6.0 — 2026-11-18

### 卡片与检索

- **卡片行号修正**：`kb-card.py` 的小节行号整体多算 1（实测卡片 L26 / 源文件 L25），
  按行号读原文会偏一行；修正后重建全部卡片，抽查与源文件一致。
- **共享模块**：新增 `skills/local-kb/tools/kb_common.py`（frontmatter / slug / iter_docs /
  卡片版本），`kb-card.py` 与 `kb-search.py` 不再各写一份，避免再次分叉。
- **卡片 v7**：`frontmatter` 支持多行 `tags`，卡片恢复 `## 标签` 段（446 篇有标签的文档）；
  **项目页卡片不再输出固定模板小节**，改用页面里真正的检索线索：
  「中文概念 → 位置」的概念词（`## 收录`）、第三列查询关键词（`## 关键词`）、
  概念表与关键文件里的文件名（`## 路径`）；长文档仍保留 `## 小节`。
  实测「置信分级」「桥接」从 0 命中变为命中项目页，5 个文件名查询（build_privacy_apk /
  fix_patch.py / verify.py / ChatView.vue / PROXY_API_URL）从「只有记忆」或未命中变为命中对应项目页。
  `CARD_VERSION` 升到 7，检索端自动整库重建一次。
- **增量写卡**：`kb-card.py` 只重写「缺卡 / 比源文件旧 / 版本不符」的卡片（二次运行 0 写入）；
  `--check` 同时报告缺卡与过期；`--force` 强制整库重建。
- **检索参数与降级**：`kb-search.py` 修正 `--limit N` 省略 KB_ROOT 时把 N 当库根的问题；
  `--explain` 写进用法；卡片重建失败不再谎报成功；**无卡片索引时明确提示「文档未参与检索」**；
  非 UTF-8 文档不再让检索/建卡崩溃。

### 项目页与文档协议

- **查询命令收敛**：默认源码 grep 命令收进常驻规则 `agents-snippet.md`（每轮注入），项目页不再写
  整段命令；项目例外改用 frontmatter `search_roots / search_exclude / search_projects`，
  由 inject 每轮带出（ad-manager、diplay-work、excel-designer 已配置）。34 个项目页迁移，
  合计 **84,754 → 65,893 字节（−22.2%）**，占位符 `<技能目录>` 一类清零。
- **`_topic.md` 规范**：7 份统一 `topic:` 字段、删除正文对 frontmatter 的复述；`kb-check`
  要求「≥2 篇文档的目录必须有 `_topic.md`」且只认 `topic:`；移除 `docs/根层单篇` 的 projects 分支。
- **回源按时间**：不再用版本号判断。`age = 今天 − (last_checked || date_added)`，≥90 天只提示
  「可能过时，要核对说『刷新这篇』」；查询不联网，只有显式指令才抓取，抓取后先给 diff、
  覆写前把旧版移入 `archive/docs/`；`source` 非 URL 的文档标注「无更新来源」。
- **数据修正**：3 处记忆条数、n1 死链、diplay-work 项目 ID、dsh-plugins 描述、wx 4 条路径；
  oa-ai 桥接说明按实际文件 `bridge-sdk.js`（宿主 `parent` / iframe 两用）合并。

### kb-move 安全化

- 正文里的裸 id 默认**不**替换（短 id 会误伤普通用词与源码路径）：命中时列出行号并拒绝，
  显式 `--allow-body-rewrite` 才改。
- `title` 只在等于旧 id（或为空）时才改，不再覆盖人类可读标题；`path_old` 记录修正；
  备份同名自动加序号；rename 失败回滚；后置 kb-card/kb-check 失败返回非 0；全库 md 只读一遍。

### 体检、同步与设置页

- **kb-check**：修复永远不触发的「记忆引用路径失效」检查（正则漏 `\`、基准目录错），
  只校验 KB 命名空间内的引用并聚合成一条；`--fix` 逐条重算落点，避免重复建 `## type` 小节；
  新增日期格式与 >365 天快照汇总；`--fix` 写回保留 CRLF；清理死变量与行数 off-by-one。
- **同步**：`SYNC_EXCLUDE` 增加 `^\.backup/`（改名快照只用于本地回滚），README 同步范围同步更新。
- **设置页**：`/state` 补 `lastCheckStats` / `lastCheckWarns`（体检统计与警告不再永远空白）；
  client 死代码清理（`APP_NAMES`、未用 i18n 键等，−5.4KB）；toast 定时器移到组件外。

### 打包与清理

- `package.json` 的 `files` 改为细粒度技能条目，npm 包不再带 `__pycache__`（24 文件）；
  发布前校验清单加入 `kb_common.py`；删除指向不存在文件的 `test:agents`。
- 删除一次性脚本 `scripts/kb-migrate.py`（会写回旧样板）；README 移除不存在的「打开 VSCode」
  与 `arch/` 结构；若干文档与实现对齐（`--explain`、低置信文案、`记忆索引` 标题、中文 id 规则）。
- 测试：431 条断言全部通过，新增卡片行号、kb-move 安全开关与移动路径、备份不同步、
  state 体检字段、卡片版本哨兵等覆盖。

### 既有未发布变更


- **中文命名合法化**：规范统一为「中文目录 / 文件名 / 路径合法，存量中文名不改」——
  `SKILL.md` 结构节、`references/code-project.md`（id 规则与检查清单）、`references/doc-import.md`
  （文件名规则与检查清单）、`references/templates.md`（project_id 占位）同步改写；记忆 slug 仍固定英文
  kebab（索引指针与检索标识符），中文含义只进 `description` / `aliases`。校验器行为未变——`kb-check`
  与 `kb-move-project.py` 一直允许中文 id（`kebab_seg` 保留 CJK），这次只是把文字与实现对齐。
- **文档单一入口**：`README.md` 扩为完整手册（功能、同步、API、状态、排障、限制、开发一次讲清，
  含徽章 / 目录 / Mermaid 架构图 / 折叠排障）；删除 `GUIDE.md` 与 `DESIGN-multi-device-sync.md`，
  多设备三方合并方案作为「设计稿（未实现）」收入 README；`package.json` 的 `files` 移除 `GUIDE.md`。
- **换设备不主动克隆**：缺失项目改为**先询问用户**；同意才按 `git_remote` 克隆，拒绝或 `none` 则标记缺失。
  同步更新 `SKILL.md`、`references/code-project.md`、骨架 README 模板与实例。
- **骨架 README 模板同步**：`skills/local-kb/references/templates.md` 的 README 骨架压到 47 行，
  与实例同构（根用 `<KB_ROOT>` 占位）；新装 / 换设备不再生成旧长版。技能协议其余内容不变。
- **清理旧安装器**：`install-skill.js` 从 502 行删到 148 行，只留常量、`resolveDshHome` 与
  `uninstallSkill`；`installSkill` / `appendRulesToAgents` 及其测试（`agents-block.spec.mjs`）删除，
  卸载行为由 `uninstall.spec.mjs` 继续覆盖。
- **去掉技能路径回落**：kb-search 脚本只认包内路径，不再回落到 `$DSH_HOME/skills/local-kb`（旧副本已被迁移清掉）。
- **提醒去冗余**：记忆索引已每步注入时不再发「记忆先行」提醒；每类提醒会话上限 2→3，
  文案改为「项目 / 父项目 / 全局」三段索引的说法。
- **项目命名规则**：`project_id` 取「能保证唯一的最短路径后缀」（各段 kebab 化，多段用 `-` 连接，中文原样）。
  新增 `kb-move-project.py`：`--scan/--from-path` 生成计划、`--apply --plan` 执行，一次性更新
  paths.yaml、`projects/<id>/` 目录、项目页 frontmatter、全库引用与卡片，执行前自动备份。
  `kb-check` 新增三条 error：id 重复、id 与规则推导值不符、同目录名冲突未消解。
  地图在 id 与目录名不一致时补显目录名：`diplay-privacy（DiPlay-work）`。
- **子项目粒度**：项目按 `paths.yaml` 最长前缀匹配，子项目（monorepo 子包）各自登记与建库；
  注入时「本子项目记忆 + 父项目记忆（跨子项目决策）+ 全局记忆」三段，段标题恢复索引路径
  （`### 项目记忆 <id> · projects/<id>/memory/MEMORY.md`）。新增 `parentProjectFor()` 与 6 条断言。
  知识库侧同步拆分：dsh-plugins 下 4 个插件各自建档，通用反馈上提全局。

## 0.5.0 — 2026-11-17

技能改成「随包加载」，顺带修掉卸载残留。行为变更：**默认不再往 `$DSH_HOME` 写任何文件**。

### 变更

- **技能目录重排**：`skill/` → `skills/local-kb/`，与 DSH 技能根布局一致；
  `cordis.patch.yml` 增加一行 `@deepseek-ai/dsh-skill-filesystem`，用 `bundledSkillDir`
  直接加载包内技能（bundled rank 600），不再复制到用户技能根。
- **常驻规则改走 `systemPrompt.context`**：原来写进 `$DSH_HOME/AGENTS.md` 的 KB_LOCAL 块，
  现在由 `local-kb:rules` 上下文条目提供（order 299，mtime 缓存）。插件卸载时 effect
  自动注销，AGENTS.md 不再被改动。
- **删掉全部备用路径**：`installSkill` / `appendRules` / `registerSkill` / `autoRegisterSkill`
  四个配置项移除。技能只有一条来源（bundled provider），不再复制副本、不再运行时注册、
  不再做 catalog 兜底——避免两条真相源导致「加载的到底是哪一份」不可判定。
  包内 `skills/local-kb` 缺失时只发一条 warn 日志，不做任何降级。
- **新增 `migrate.js`**：启动时清理旧产物 —— 带 `.skill-version` 的技能副本（删前备份到
  `$DSH_HOME/.local-kb-legacy-backup/`）、`AGENTS.md` 里的 KB_LOCAL 块；
  没有标记的目录视为用户所有，保留并报告冲突。`migrateLegacy: false` 可关。
- **`kbSearchPath()` 探测顺序**：包内脚本优先，旧副本降为兜底。
- **发布前校验**：新增 `scripts/check-package.mjs`（`prepublishOnly` + `npm test` 双重挂载）。
  检查技能载荷 6 个关键文件、`files` 覆盖、`cordis.patch.yml` 的 provider 行（含
  `bundledSkillDir` 是否指向本包 `skills/`）。缺一项即 `npm publish` 中止——这是
  去掉运行时兜底后的替代保障。
- **体检与上传解耦**：`tools/result` 不再因 `autoSync: false` 提前返回。
  写入 KB 后必定跑 `kb-check` 并记录状态；`autoSync` 只管「体检之后要不要上传」。
  手动上传（设置页）不受该开关影响。新增 `shouldAutoUpload()` 与 4 条回归断言。
- **启动自检**：`apply()` 开头检查包内 `skills/local-kb` 是否存在，缺失只 warn
  （「发布包漏了 skills/」这类问题可见），不改变任何行为。

### 为什么必须迁

技能根按 rank 去重，**数字小的赢**：user-dsh 400 < bundled 600。旧副本不删，
升级后加载的仍是旧技能 —— 所以清理逻辑和挂载必须在同一版里发布。

### 测试

新增 `tests/migrate.spec.mjs`（27 项）：标记识别、备份、软链只解链接、无标记冲突保留、
AGENTS 块摘除、幂等、规则注入去标记。全套 18 个测试文件仍全绿。

## 0.4.0 — 2026-11-16

卡片摘要回退链、孤儿卡片自动清理、三处协议断链修复。摘要空洞从 45% 降到 <1%；
自检从 4 错误 14 警告降到 0 错误 21 警告（剩余警告均需人工补内容）。

### 修复

- **卡片摘要退化（影响 45% 文档）**：`first_paragraph` 跳过 `>` 开头的块，而文档模式产出的
  正文第一块正是 `> **info**` 引用块——AirScript 那类文档的摘要只剩「行记录」。
  改为回退链：frontmatter `summary`/`description` → 引用块正文（剥 `> `、跳过 `**分类**:`
  元数据行）→ 正文段落（不足 40 字继续累加）。实测 460 篇：空摘要 10→0、<60 字节 71→4。
- **YAML 块标量**：`description: >-` 原先被读成字面量 `>-`；`kb-card.py` 与 `kb-search.py`
  的 `frontmatter()` 同步支持折叠块。
- **孤儿卡片**：`kb-search.py` 的自动重建带 `--prune`。源文件删除/改名/归档后不再残留
  （残留卡片会被命中且无原文片段）。
- **置信分级误判**：`grade_hits` 的分母只算辅助词（bigram），主词命中不计入，
  于是「DSH 插件 设置页」命中第 1、证据显示命中 dsh 与插件，却报「低置信 0/2」。
  改为分母不变、增加**主词下限**（命中 ≥2 个主词或命中一个长度 ≥3 的 → 至少 moderate），
  详情改为「主词 2/3 · 辅助词 0/2（dsh、插件）」。
- **技能安装器三处缺陷**（手动刷新副本时暴露）：
  ① payload 里的 `__pycache__/*.pyc` 被当内容同步 → 每次 `installSkill` 都判「有变化」，
  且 python 版本一变内容就不同；② 源码 `skill/.skill-version` 历史残留污染 payload，
  与安装器写的版本互相覆盖，导致永久非幂等；③ 注释承诺「`.skill-version` 存 SKILL.md 哈希」但从未实现。
  修：`listTree` 排除 `__pycache__/*.pyc/.DS_Store/.skill-version`，安装后写真实哈希版本，
  并按 `OBSOLETE_PAYLOAD` 清单清理已改名/删除的协议文件（`references/doc-archive.md`）。
  验证：连续三次安装均 `present / changed 0`。
- **会话提醒文案（global）**：原来只说「换关键词再搜一次」+「仍无结果再全盘搜索」——
  既没给检索命令，又把兜底写成并列选项，等于替 AI 确认全盘扫也行。改为给出 `kb-search` 命令、
  把全盘限定为「确认库里确实没有之后」，并加「搜完把结论补进知识库」的闭环。
- **版本哨兵文案**：`detect_stale` 原来把「格式版本不符」和「源文档过期」混成一个计数，
  版本不符时打印「过期 1 篇」，实际是全库重写。改为三态返回，文案区分
  「格式版本不符，库 X ≠ 代码 Y → 已整库重建」与「卡片已更新：缺卡/过期 N 篇」。

### 新增

- `tests/card-quality.spec.mjs`（7 断言）：摘要非空与长度、元数据剔除、summary 优先、
  块标量、卡片数 == 源文件数、孤儿重建清理；已接入 `npm test`。
- `mirror.spec.mjs` 断言 `.kb-index/` 不进 WebDAV 推送。
- `tests/hit-rate-real.mjs`（`npm run test:hit-real`）：真实知识库命中率基线，31 条自然语言查询
  （文档 11 / 项目 10 / 记忆 10）。首测 hit@1 **29/31 (94%)**、hit@5 **31/31 (100%)**。
  顺带暴露两个问题：①置信分级把"主词命中"排除在覆盖率外，导致正确答案被标低置信；
  ②整句长查询比关键词短查询明显弱（"插件怎么注册设置页" 掉到第 4 位）。
- `kb-check.py` 四项检查：概念表为空（warn）、项目资料死链（error，限 `docs/ memory/ arch/ assets/`
  前缀，避免把源码 README 误判）、卡片数与源文件数不符（warn）、**记忆目录内自建 `archive/`（error）**。
  最后一项以前是漏检：`walk_md(skip=("archive",))` 会把记忆目录下的 `archive/` 整个跳过，
  里面的笔记既不进索引也不报错，等于悄悄消失。第五项：**KB README 骨架漂移**——
  骨架只在首次运行/换设备时创建，之后协议更新不会同步，旧版 README 会残留 `arch/` 槽位与
  第三方工具名，把 AI 引去不存在的目录。检测用的工具名在检查器里拆常量拼接，
  避免与 `skill-content` 的黑名单冲突。
- `SKILL.md` 新增「什么内容不该进知识库」：判据是「能否由代码机械再生」，不点名任何工具。

### 协议（v3）

- **文档协议改名** `doc-archive.md` → `doc-import.md`：`archive` 与归档目录 `archive/` 语义撞车。
- **文档写入补四块**：本地化策略（默认存全文 + `source` 必填 + 时效回访源链接）、
  负向筛查（只拒抓不到正文的，**不因"可在线取"拒收**）、查重（同 source/标题走刷新）、完成报告。
- **文档 frontmatter 移除 `description`**：实测文档卡片 desc 覆盖 0/409，标题本身就是内容词；
  记忆才必须靠 description（文件名是 slug）。
- **文档 frontmatter 加两个时效字段**：`doc_version`（官方版本号）+ `date_updated`（回源核对日期），
  都可选。用途：判断"存的是哪一版、有没有跟上"——光看 `date_added` 只知道什么时候存进来。
  不回填存量（现有 61/409 有），refresh 时顺手补。`group` / `domain` / `status` 是冗余字段，不采纳。
- **项目页内容下限**：「这是什么」3–5 句 + 必须回答"解决什么问题"+ 边界；「目录结构」每目录带职责；
  「关键文件」<3 行删节。建档前加查重（同路径/同 git_remote → 刷新），校验加 `kb-check`。
- **`kb-card.py` 摘要跳过「上一章/下一章」导航段**：书稿章节首段是导航语，20 张卡片摘要零信息，
  修复后为 0。
- **`kb-check.py` 新增 6 项内容检查**（这是什么<60 字 / 目录结构只 1 行 / 关键文件空表 /
  文档无 H2 且 >2000 字 / >40KB / 卡片摘要导航语）。逐条报会命中 58 条存量、淹没真错误，
  改为累计后汇总成 6 条带项目名的警告。

### 变更

- `CARD_VERSION` 2 → 3（摘要格式变了，检索端据此整库重建一次）。
- **删除 arch 槽位**：`templates.md` 项目资料表与结构树、`SKILL.md` 结构树、`actions.md` show
  说明。代码图谱类产物可由源码现查，且卡片设计上不承载符号索引，放进来只会变成空壳卡片。
- 项目页「怎么查这个项目」改为 kb-search 优先的三段式（原为纯 grep，与 `SKILL.md` 的
  「优先 kb-search」冲突）。
- 文档模板补可选 `description` / `aliases`（卡片检索的 desc 加权层原来只服务项目页）。
- 新增 `_topic.md` 模板；`kb-check` 接受 `topic` 或 `title`（存量 7 个全写 `title`）。
- 记忆协议：写入前置改为「项目页存在」（原为目录存在，会漏掉半建档）；注明注入截断点是
  80 行 / 8KB；区分「记忆文件归档」与「active 状态收尾」两种归档。
- `relatedDocTopics` 支持 `docs/` 根层单篇在自己的 frontmatter 里声明 `projects:`。

### 移除

- **项目记忆关联表**：删掉 `memory/_links.yaml` 机制（`inject.js` 的 `parseLinksYaml` /
  `crossProjectMemories` 与注入调用，约 40 行；`inject.spec` 同步删 8 条断言）。
  实测收益过低：31 个项目只有 3 个受益（1 个 key + 2 个被关联），28 个拿不到这行；
  而且协议零定义、kb-check 不校验引用 id、文件注释声称"自动生成"却无生成代码。
  跨项目发现改由 `kb-search` 的记忆层（词面命中）与项目页「项目资料」承担。
  文件归档为 `archive/memory/_links.yaml.deprecated-20261116`。

### 知识库侧（一次性数据整理）

- 18 份 arch 归档到 `archive/projects/<id>/arch/`，18 个项目页表格行清除，`--prune` 清孤儿
  18（卡片 460 → 442）。
- 项目页 `web-excel-designer` 补齐（按 code-project 流程，7 条概念路径逐条验证后写入）。
- 补 `mi6` / `n1` 两条缺失索引；`macpoc-ios-mirror` 全局记忆路径表述修正；
  `ad-manager` 按用户裁决保留 1 条 `active`（3 条降 `completed`）。
- 存量项目页查询段刷新：27 个页面的「怎么查这个项目」第一步还是裸 grep（1-5 只改了模板，页面不会自动跟随），
  已批量改为 `kb-search.py` 优先；`diplay-privacy` 因参数不是通用占位符而手工修。复检：全库裸 grep 提示行 0。
- 源码搜索加排除规则：27 个项目页的第 2 步补 `--exclude-dir`（通用 `.git/node_modules/dist/build/target`，
  `ad-manager` 加 `bak`、`diplay-privacy` 加 `out`）。实测 monorepo 不排除是 27.1 s / 337K 行，
  排除后 4.7 s / 38K 行。`templates.md` 与 `code-project.md`（含建档搜索两处）同步，
  `kb-check` 新增"缺 --exclude-dir"warn。
- 补齐 3 个项目页缺失的「怎么查这个项目」节（`macpoc-ios-mirror` / `oa-ai` / `oa-wh-skill` 原先整节都没有），
  `include` 按各自实际语言分布生成；唯一仍无此节的是 `mi6`（`type: ops-project`，远程设备无本地代码）。
- 项目页「中文概念 → 位置」批量补齐：17 个项目页共写 60 条概念映射（每条路径先验证存在）。
  空表从 17 降到 **0**，`kb-check` 因此首次全绿（退出码 0）。
- 4 条「时效性未标注」记忆加「截至 2026-11-16」状态行。其中 `kb-search-change-pending` 因 0.4.0
  又改了同一批 20 个文件而重写状态节；原回滚命令 `git checkout -- skill/tools/` 现在会连 0.4.0
  一起丢掉，已改为显式警告。
- 重写 `<KB_ROOT>/README.md`：原为早期英文版（含 `arch/` 与第三方查询工具），
  现按当前骨架模板对齐（kb-search 优先、`_topic.md`、归档统一、可再生产物不入库）；
  并补 `.kb-index/` 生成物说明与「工具」节（kb-search / kb-card `--prune` / kb-check 的用途与运行时机）。
- 迁移违规归档：`projects/ad-manager/memory/archive/feedback-api-timing.md.deprecated-20261110`
  → `archive/projects/ad-manager/memory/feedback-api-timing.md`（正文补 `> 已归档`），空目录删除。
  全库复查后这是唯一一处记忆目录内的 `archive/`。

## 0.3.0 — 2026-11-11

检索从「只有词面分」升级为「有名字、有证据、有置信」：卡片开始收录 frontmatter 的
`description` 与 `aliases`，结果带证据类型与置信分级，弱结果会明说别当答案。

### 新增

- **别名层**：`kb-card.py` 把源文件的 `description` 与 `aliases` 收进卡片
  （`card: 2` 格式版本，版本不符时检索自动整库重建一次）。`kb-search.py` 给描述命中
  中间权重 `DESC_WEIGHT=3`——用标题权重 8 实测会把宽泛描述顶成误伤；`aliases` 归一化后
  整串出现在查询里则**置顶且不参与比例截断**（gbrain 的 alias hop 语义：声明过的名字必须能召回）。
  记忆层走独立路径，`memory_hits` 同规则。词面一个词都不落库时仍返回别名命中——
  查询用的俗称可能整库一次都没出现过。
- **置信分级**：每条检索结果按辅助词覆盖率判 `strong / moderate / weak`（别名或标题精确命中
  直接 strong；≥50% strong；≥34% moderate；<34% weak 并打印警告，提示先看「相关记忆」段）。
  **分母必须是查询的全部辅助词，不是「库里有这个词」的数量**——否则「量子纠缠的贝尔不等式」
  整库只剩「不等」能匹配，1/1 会被误判成强命中。
- **未命中分型**：区分「这个词在库里都没出现过」（主题没入库）与「有词但没达阈值」
  （换说法再试），不让空结果冒充结论。
- **`--explain`**：打印每篇的证据类型（`alias_hit` / `exact_title` / `desc_match` /
  `exact_body` / `keyword`）与实际分数。

### 变更

- **kb-check 会补索引了（`--fix`）**：此前「有笔记没索引」只报错不修，AI 常常做完写笔记就停。
  现在 `--fix` 默认只预览要追加什么，`--fix --write` 才落盘；只追加缺失的指针行
  （`- [name](file.md)` 占位，描述留给 AI 补），**已有行一字不动**。落点规则：优先同名 type 小节，
  其次 `type: project` 笔记落到 `## active` / `## completed`，都没有则新建对应 type 小节——
  刻意不退回「追加到文件末尾」，那种情况末尾常正落在 `## completed` 段内，等于自己制造分组不一致。
  顺带把「已索引」判定从裸子串改成指针语法：正文里提一句 `foo.md` 不再算已索引。
- **时效词按状态分级**：`待办 / 进行中 / 下一步` 此前对已完成笔记也报警（实测 2/2 误报，
  如「下一步必须做的验证…已跑通」）。现在只检查 `status: active` 或无 status 的笔记，
  completed / archived 里的「下一步」按历史叙述处理。词表不动——收窄词表会漏掉真实的未完成项。
- **status 分组自洽校验（opt-in）**：索引真的写了 `## active` / `## completed` 小节时，
  段内成员必须与笔记 frontmatter 的 `status` 一致（双向检查，同一文件只报一次）。
  按 type 或日期分组的索引不参与——协议本身是「按类型小节分组」，不能凭空立规矩。
- **检索建议改为「先 kb-search」**：此前 `SKILL.md` 直接给 `grep -rn <KB_ROOT>/projects/*/*.md ...`，
  不带项目边界也不排除归档，AI 实际会整库 grep，把 `archive/` 的旧版本和别的项目的无关记忆
  一起捞上来（真实案例：手机排障召回了车机改包的笔记）。现在优先 `kb-search`；兜底 grep 必须
  `--exclude-dir=archive` 并限定 `projects/<id>/`。
- **kb-check 有测试了**：新增 `tests/kb-check.spec.mjs`（18 项），锁住上面三条外加
  「dry-run 不落盘」「已有行不动」「找不到段时新建而非塞进完成段」。此前这个闸门只有
  一条文案断言罩着。
- **技能剥离第三方工具**：`skill/` 下不再出现 codegraph / graphify——删掉工具指引表、
  探测与缺失流程、建索引步骤、架构页模板、`engines` 字段、项目页命令块。检索统一走
  `grep` / `read` / `git ls-files`；保留一句约束「AI 若有更强检索能力可自行使用，
  但流程必须能在纯文件系统下完成」。`code-project.md` 174→121 行，`templates.md` 243→194 行。
- **能力边界写进技能**：`SKILL.md` 新增「能力边界」——只做文件级定位，不做调用关系与影响面；
  判断改动影响靠同文件 grep + 跑测试。
- **技能内容守卫**：新增 `tests/skill-content.spec.mjs`（13 项）——工具名黑名单、SKILL.md 结构、
  模板字段纯净、常驻块版本、步骤编号连续、不用 wikilink。往技能里塞工具名会直接挂测试。
- **记忆召回顺序调整**：`inject.js` 改为项目段在前、全局段在后，全局段带一行定位说明
  （跨项目默认生效层）；注入头加「两级都扫」。删掉 `memory.md` 里「全局记忆是少数派」
  的降权措辞，召回步骤改为「项目 → 全局」两步。
- **文档检索**：新增 `tools/kb-card.py`（每篇文档一张卡：摘要 + 小节标题 + 行号）与
  `tools/kb-search.py`（卡片定位篇 → 原文 grep 行号 → 输出片段）。
  实测单次检索 300~700 token，整次进程约 240ms。
- **检索从「整串匹配」改成「拆词 + BM25」**：旧实现把整句当 trigram 子串查，
  用户真实问法（「插件怎么发布到 npm」）全废。现在查询先剥多字停用词
  （怎么/如何/是什么/帮我…），中文按 bigram 拆、英文按词边界取 token，
  卡片按 BM25 累加打分（标题/文件名命中权重 8，正文按 tf 饱和 + 长度归一），
  不再除以「理论最大分」——旧写法的分母会被单篇生僻片段撑爆，把其余文档全砍掉。
  `index.db`（FTS5）已删除——卡片目录就是索引；`--rebuild` 改为重建卡片。
- **项目页进卡片索引**：原来项目页被排除（"它本身是索引"），结果问「表单设计器怎么渲染」
  只能撞到 Univer 官方文档。现在 `projects/<id>/<id>.md` 也生成卡片，
  项目级提问直接命中项目页；记忆仍不建卡（走记忆层 grep）。
- **知识网络**：`docs/<主题>/_topic.md` 声明该主题服务哪些项目；`inject.js` 的
  `relatedDocTopics` 读它，在知识地图里给当前项目列出「相关文档」。查项目时能看到
  `docs/DSH` 这类跨库文档，不再只查项目目录。
- **防绕过**：知识地图新增「已收录：<概念关键词>（先看项目页，别重复搜）」，
  从项目页概念表提取短句（≤30 字符，自动生成的英文问句会被过滤）。
- **内容迁移脚本** `scripts/kb-migrate.py`：一次性清理项目页里的 `engines` 字段、
  符号数表、graphify 英文问句、占位符、「怎么查」命令块、`查询指引` 节；
  空表格换成「（待补充）」，空节删除。可重复执行，默认 dry-run。
- **常驻块升到 `KB_LOCAL_VERSION: 6`**：记忆召回加「项目段和全局段都扫」与
  「全局 = 默认生效层」两条；边界段改为「不依赖任何第三方工具」。

### 新增

- **命中率回归测试 `tests/hit-rate.spec.mjs`**：12 条带标注用例（整句 6 / 关键词 3 /
  记忆 1 / 负例 2），断言 hit@1 ≥ 60%、hit@5 ≥ 85%、负例不误报、整句 ≥ 5/6。
  改用例是在锁「问法」，不是在锁实现。
- **真实知识库实测（463 篇文档 + 188 条记忆，18 条正例）**：hit@1 从 11% → 83%，
  hit@5 从 17% → 94%，MRR 0.130 → 0.875，单次 240ms。剩余 miss 是
  「插件生命周期」——Univer 文档里确实有同名章节，纯词面无法区分。

- **检索前自检卡片**：`kb-search` 每次查询先比对卡片与源文档的 mtime，缺卡或过期就提示
  `kb-card.py`（不自动重建，避免每次检索写 432 个文件）。
- **检索记忆层**：`kb-search` 一次返回文档命中 + 相关记忆正文；记忆层直接 grep
  （193 条 / 1.2M，实测 0.01s，不值得建索引）。排序：description 命中优先，正文按出现次数排。
- **项目关联表 `memory/_links.yaml`**：显式声明 A → B 的项目级关联，注入地图在 A 的上下文里
  列出 B 的记忆指针（最多 3 条），双向生效。不依赖项目 id 的短长——
  实测 193 条记忆里结构化引用只有 3 处、纯文本命中 47 条噪声，文本匹配不可用。
- **归档统一到根层**：技能结构图、模板骨架、`remove` 流程都改成 `archive/projects/<id>` 与
  `archive/docs/<文档集>`（原来是 `projects/archive/` + `docs/archive/`，两种规则）。
  放根层的理由：知识地图只扫 `projects/*`，根层归档天然不被当成项目；同步遍历整个 KB_ROOT，照样备份。
- **记忆归档也统一到根层**：`memory/archive/` 与 `projects/<id>/memory/archive/` 全部移到
  `archive/memory/`、`archive/projects/<id>/memory/`。`MEMORY.md` 不再留归档指针
  （指针只能指向本目录，归档在根层，留了就是断指针）。
- **生成物不参与同步**：`SYNC_EXCLUDE` 增加 `^\.kb-index/`（卡片 + FTS，约 2.4M）。
  `kb-search` 发现缺卡或过期时**自动重建**卡片与索引（`--no-auto` 可退回只提示），
  所以换设备后第一次检索就会补齐，不需要手动跑。

### 修复

- **任务内提醒刷屏**：`agent/pre-step` 在每条用户新消息时重置 `reminded`，
  设计上的「每任务 1 次」在长会话里退化成「每句话 1 次」——11-05 13:34 那个
  调研会话实测把同一条「记忆先行：先读 KB memory/MEMORY.md」注入了 4 遍，
  全程 0 次 KB 调用。改成 `reminded`（任务内）＋ `sent`（会话内累计）双状态，
  同一类提醒全会话最多 2 次。`tests/gate.spec.mjs` 新增 2 条断言：
  第 3 次不再提醒、换任务也压不住上限（39 场景）。
- 长对话提示升级为可执行步骤：60% 阈值命中时注入的不再是空泛的「把值得留的写进 KB」，
  而是带条件的三步——任务未完成时写/更新 `status: active` 记忆、索引行加 `⚡`、跑
  `kb-check.py`；任务已完或只是一问一答则明确跳过，避免为满足提示而制造噪音记忆。
  每会话一次，拿不到 `tokenMeter` 或窗口时仍不出声。
- **注入自动标注活跃任务**：`memoryIndexText` 读项目记忆笔记 frontmatter 的
  `status: active`（只读前 512 字节，复用 mtime 缓存），给对应索引行自动加 `⚡`，
  并在索引头单列一行「当前活跃任务」。注入文本同时说明 ⚡ 只是接续锚点，
  其余记忆照常按钩子取舍——不是「只看活跃」。
- **技能协议补齐 active 生命周期**：`references/memory.md` 新增「active 写入时机（硬触发）」
  （跨会话 / 用户说继续 / 改 ≥3 文件或 ≥15 步 / 上下文 ≥60%）、索引 `⚡` 约定、
  「何时才降 completed」（会话结束不算完成）、无 active 时的冷启动兜底；
  `SKILL.md` 新增「上下文将满（≥60%）先落盘」；常驻块升到 `KB_LOCAL_VERSION: 5`。

## 0.2.0 — 2026-11-02

把知识库从「靠 AI 自觉」改成「插件确定性兜底」，并让远端成为本地的镜像。

### 新增

- **每轮注入记忆索引与知识地图**：全局 `memory/MEMORY.md` 与当前项目
  `projects/<id>/memory/MEMORY.md` 直接进 runtime context（`systemPrompt.context`，
  order 300/301，`interpolate:false`），按 80 行 / 8KB 截断并提示压缩；
  知识只注入「地图」——项目清单、当前项目概览、docs 目录名，不注入任何文档正文。
- **记忆索引硬上限**：`ctx.tools.guard` 在写入前同步判定，只拦「超过 200 行 / 25KB
  且比现在变大」，压缩写入放行。只守 `*/memory/MEMORY.md`。
- **禁止 AI 删除知识库内容**：拦截 `rm`/`unlink`/`shred`/`truncate`/`find -delete`
  与移出 KB 的 `mv`；KB 内部移动进 `archive/` 放行。物理删除只能由用户做。
- **WebDAV 镜像同步**：PUT 变化文件后递归 PROPFIND 远端，删除本地没有的文件；
  排除 `.DS_Store`/`._*`/`*.tmp`/`Thumbs.db`/状态文件。
- **同步状态分片**：`$DSH_HOME/local-kb/state/<hash>/` 按目录分片，只写变化的那片；
  旧 `.kb-sync-state.json` 只读迁移、不删除。
- **长对话提醒**：上下文用到 60%（`reminderPressure` 可配）时提醒一次
  「把值得长期留的写进 KB」，每会话一次；拿不到 `tokenMeter` 或窗口时不出声。
- **知识库概览 API 与设置页卡片**：项目数、记忆条数、索引行数、文档数、缺路径标记。
- **体检结构化**：`kb-check.py --json`，设置页显示统计与前 3 条警告。
- **卸载**：`node install-skill.js --uninstall`，移除技能副本与 AGENTS.md 的 KB_LOCAL 块，
  块外内容与别的技能不动；凭据保留。
- **常驻块版本化**：`<!-- KB_LOCAL_VERSION: 2 -->`，低版本才刷新标记之间，手改高版本不覆盖。

### 修复

- **设置页 API 未鉴权**：原 `webServer` exact 路由绕过 dsh 的 `/api` 鉴权围栏，
  未登录请求 `/api/local-kb/state` 返回 200 并回显 WebDAV 地址与用户名。改用
  `connection.fetch.register`，由 dsh 判定主人身份（未登录 401、跨站 403）。
- **路径判定三套并存**：统一为 `classifyPath`，解析符号链接与未创建文件，
  Windows 折叠大小写。
- **bash 写 KB 漏判**：`~/.local-kb`、`$HOME/...`、`cd` 后的相对路径现在都能识别；
  只读命令不再触发同步。
- **门禁提醒文案**：「知识库有索引」是错的——KB 只有记忆索引，项目与文档没有总索引。

### 兼容

- 在 dsh `0.2.2-alpha.2` 上验证；`package.json` 的 `dsh.compatibility.dshReleases` 记录。
- 配置项：`injectContext`（默认 true）、`injectMaxLines`（80）、`injectMaxBytes`（8192）、
  `indexCap`（默认 true）。