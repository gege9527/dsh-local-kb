#!/usr/bin/env python3
"""知识库检索：拆词 → 卡片打分 → 原文行定位。

三段式：
  1. 查询拆词（多字停用词剥离 + 中文 bigram + 英文 token），整句提问也能命中；
  2. 卡片层打分（标题/路径权重 3、摘要与小节权重 1，idf 加权覆盖率），缩到几篇；
  3. 原文 grep 出具体行号，输出 1~2K token 的片段，不返回整章正文。

用法：
    python3 kb-search.py "<关键词>" [KB_ROOT] [--limit N] [--rebuild] [--no-auto] [--explain]
"""

import math
import os
import re
import subprocess
import sys

# 同目录模块：被 importlib 直接加载时 sys.path 里没有脚本目录，显式补上
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from kb_common import CARD_DIR, CARD_VERSION, card_slugs, frontmatter, iter_docs, read_version, resolve_root, version_path
# 默认知识库根：与插件设置同源（<parent>/.local-kb，缺省 ~/.local-kb）
DEFAULT_KB = resolve_root()
MAX_HITS_PER_DOC = 3
SNIPPET_CHARS = 110
TITLE_WEIGHT = 8  # 标题/文件名命中是强信号，实测 3 → 8 把 hit@1 从 13/18 拉到 15/18
DESC_WEIGHT = 3  # description/别名命中给中间权重：实测用 TITLE_WEIGHT 会把宽泛描述顶成误伤
ALIAS_BONUS = 1000.0  # 查询里出现声明过的别名 → 直接置顶，不参与比例截断
EXACT_BONUS_TITLE = 1.0
EXACT_BONUS_BODY = 0.5
MIN_RATIO_OF_TOP = 0.30
MIN_SCORE = 1.0
BM25_K1 = 1.5
BM25_B = 0.75

# 多字停用词：只剥离「问句骨架」，不动实词。单字（的/和/与）不剥，避免切坏词。
STOP_PHRASES = [
    # 「疑问副词 + 实现」是问句骨架，其中的「实现」不该当实体词参与打分；
    # 必须排在「怎么 / 如何 / 在哪」之前，否则先被拆成「 实现」剥不干净。
    "怎么实现", "如何实现", "在哪实现", "在哪里实现",
    "可不可以", "能不能", "有没有", "是不是", "告诉我", "在哪里", "在哪", "是多少",
    "是什么", "怎么样", "怎么办", "怎么用", "怎么查", "为什么",
    "请问", "帮我", "一下", "想要", "知道", "介绍", "说明",
    "用法", "写法", "相关", "关于", "这个", "那个", "以及",
    "还是", "或者", "但是", "因为", "所以", "如果", "需要",
    "应该", "一般", "通常", "具体", "怎么", "如何", "什么",
    "哪里", "哪个", "哪些", "我们", "你们",
]

ASCII_RE = re.compile(r"[a-z0-9][a-z0-9_.#+/-]*")
CJK_RE = re.compile(r"[\u4e00-\u9fff]+")


def detect_stale(kb_root, cards_dir):
    """卡片缺失、比源文档旧、或格式版本不符 → 返回计数。查询前自检，避免拿旧摘要作答。

    第三个返回值单独表达「格式版本不符」：它会触发整库重写，而前两个只是补几篇。
    混在一起会让提示谎称「过期 1 篇」，人以为只补一篇。
    """
    missing = 0
    stale = 0
    if read_version(cards_dir) != CARD_VERSION:
        return 0, 0, True
    docs = list(iter_docs(kb_root))
    # 实测（2026-12-09，1013 篇）：读卡名映射文件 0.39s vs 现场算 slug 0.34s ——
    # 映射反而是负优化，所以不做缓存，直接算。
    names = card_slugs([rel for rel, _ in docs])
    for rel, full in docs:
        card = os.path.join(cards_dir, names[rel] + ".md")
        try:
            if not os.path.exists(card):
                missing += 1
            elif os.path.getmtime(card) < os.path.getmtime(full):
                stale += 1
        except OSError:
            continue
    return missing, stale, False


# 中文里只连接两个名词的虚字：按它切段，段落才是「主词」
CJK_SPLIT = re.compile(r"[的和与及或、]")


def split_query(query):
    """查询 → (主词, 辅助词)。

    主词 = ASCII token + 按连接虚字切开的中文段。记忆层只认主词命中，
    否则「量子纠缠」会靠 bigram「纠缠」撞上一条讲方案纠缠的记忆。
    辅助词 = 中文 bigram，只给文档打分和记忆加分，不能单独触发记忆命中。
    """
    text = query.lower()
    for phrase in STOP_PHRASES:
        text = text.replace(phrase, " ")
    primary = []
    secondary = []
    for m in ASCII_RE.finditer(text):
        tok = m.group(0).strip("-/")
        if len(tok) >= 2:
            primary.append(tok)
    for seg in CJK_RE.findall(text):
        if len(seg) < 2:
            continue
        for part in CJK_SPLIT.split(seg):
            if len(part) >= 2:
                primary.append(part)
        if len(seg) > 2:
            for i in range(len(seg) - 1):
                secondary.append(seg[i:i + 2])
    seen = set()
    prim = []
    for t in primary:
        if t not in seen:
            seen.add(t)
            prim.append(t)
    sec = []
    for t in secondary:
        if t not in seen:
            seen.add(t)
            sec.append(t)
    return prim, sec


def make_terms(query):
    """文档层用的全部检索词（主词 + 辅助词）。"""
    prim, sec = split_query(query)
    return prim + sec


def load_cards(kb_root):
    cards_dir = os.path.join(kb_root, CARD_DIR)
    cards = []
    try:
        names = sorted(os.listdir(cards_dir))
    except OSError:
        return cards
    for name in names:
        if not name.endswith(".md"):
            continue
        try:
            text = open(os.path.join(cards_dir, name), encoding="utf-8", errors="replace").read()
        except OSError:
            continue
        meta, body = frontmatter(text)
        doc = meta.get("doc") or name[:-3]
        title = meta.get("title") or name[:-3]
        desc = " ".join((meta.get("desc") or "").split()).lower()
        cards.append({
            "doc": doc,
            "title": title,
            "desc": desc,
            "aliases": parse_aliases(meta.get("alias")),
            "head": (title + " " + os.path.basename(doc)[:-3]).lower(),
            "body": body.lower(),
            "raw_body": body,
        })
    return cards


def idf_table(cards, terms):
    n = len(cards) or 1
    table = {}
    for t in terms:
        df = 0
        for c in cards:
            if t in c["head"] or t in c["body"] or (c["desc"] and t in c["desc"]):
                df += 1
        if df:  # df=0 的词谁也命中不了，直接跳过
            table[t] = math.log(1 + (n - df + 0.5) / (df + 0.5))
    return table


def read_aliases(text):
    """别名取多种写法：aliases: a, b / aliases: [a, b] / YAML 多行 - a 换 - b。
    项目页一直用多行列表，只认单行会把已有别名全部读丢。"""
    m = re.search(r"^aliases:[ \t]*(.*)$", text, re.M)
    if not m:
        return []
    rest = m.group(1).strip()
    if rest and rest not in ("|", ">"):
        return [x.strip().strip("'\"") for x in re.split(r"[,、]", rest.strip("[]")) if x.strip()]
    out = []
    for line in text[m.end():].split("\n"):
        if not line.strip():
            continue
        mm = re.match(r"^[ \t]+-[ \t]*(.+)$", line)
        if mm:
            out.append(mm.group(1).strip().strip("'\""))
            continue
        break
    return out


def parse_aliases(raw):
    """把 frontmatter 的 aliases 拆成列表，兼容 [a, b] / a, b / a、b。"""
    if not raw:
        return []
    out = []
    for piece in re.split(r"[,、;；]", str(raw).strip().strip("[]")):
        name = piece.strip().strip("'\"")
        if name:
            out.append(name)
    return out


def norm_name(text):
    """别名/查询归一化：去空白与常见标点，只保留可比较的字符。"""
    return re.sub(r"[\s，。、；：！？,.;:!?（）()\[\]\"'“”‘’]", "", str(text or "").lower())


def alias_hit(aliases, query):
    """查询里出现了声明过的别名（整串包含即算，别名是精确词表不是同义词）。"""
    nq = norm_name(query)
    if not nq:
        return False
    for name in aliases or []:
        n = norm_name(name)
        if n and (nq == n or n in nq):
            return True
    return False


def term_matcher(term):
    """ASCII 词要词边界（oa 不能命中 clipboard），中文走子串。返回 (count_fn, contains)。"""
    if term.isascii():
        pat = re.compile(r"(?<![a-z0-9])" + re.escape(term) + r"(?![a-z0-9])")
        return (lambda text: len(pat.findall(text)), lambda text: pat.search(text) is not None)
    return (lambda text: text.count(term), lambda text: term in text)


def score_cards(cards, terms, query, table=None):
    """BM25 累加：部分命中也能拿到分，稀有词不会把其它文档压成 0。

    不做「除以理论最大分」的归一化——整句提问里只要有一个只在单篇出现的片段，
    分母就会暴涨，导致其余文档全被阈值砍掉（旧实现的坑）。
    """
    if table is None:
        table = idf_table(cards, terms)
    if not table:
        # 一个词都没落库时仍要认别名：查询用的俗称可能整库一次都没出现过
        return [(ALIAS_BONUS, c, []) for c in cards if alias_hit(c["aliases"], query)]
    avgdl = max(1, sum(len(c["body"]) for c in cards) // max(1, len(cards)))
    q = " ".join(query.lower().split())
    matchers = {t: term_matcher(t) for t in table}
    scored = []
    for c in cards:
        dl = len(c["body"]) or 1
        s = 0.0
        hit_terms = []
        for t, w in table.items():
            count, contains = matchers[t]
            tf = count(c["body"]) if t in c["body"] else 0
            if tf:
                s += w * (tf * (BM25_K1 + 1)) / (tf + BM25_K1 * (1 - BM25_B + BM25_B * dl / avgdl))
                hit_terms.append(t)
            if contains(c["head"]):
                s += w * TITLE_WEIGHT
                hit_terms.append(t)
            elif c["desc"] and contains(c["desc"]):
                s += w * DESC_WEIGHT
                hit_terms.append(t)
        if s <= 0 and not alias_hit(c["aliases"], query):
            continue
        if q and q in c["head"]:
            s += EXACT_BONUS_TITLE * 10
        elif q and q in c["body"]:
            s += EXACT_BONUS_BODY * 10
        scored.append((s, c, hit_terms))
    # 别名命中的卡片置顶，且不受比例截断（gbrain 的 alias hop 语义：声明过的名字必须能召回到）
    scored.sort(key=lambda row: (0 if alias_hit(row[1]["aliases"], query) else 1, -row[0]))
    if not scored:
        return []
    floor = max(scored[0][0] * MIN_RATIO_OF_TOP, MIN_SCORE)
    return [row for row in scored if row[0] >= floor or alias_hit(row[1]["aliases"], query)]


def evidence_of(card, query):
    """这条结果凭什么被召回，供 --explain 和置信判断使用。"""
    if alias_hit(card["aliases"], query):
        return "alias_hit"
    q = " ".join(query.lower().split())
    if q and q in card["head"]:
        return "exact_title"
    if card["desc"] and q and q in card["desc"]:
        return "desc_match"
    if q and q in card["body"]:
        return "exact_body"
    return "keyword"


def grade_hits(rows, prim, sec, query):
    """给本次检索定置信：strong / moderate / weak / none。

    借 gbrain 的 CRAG 分级思路，纯计算、零模型调用：
    覆盖率 = 命中辅助词 / 辅助词总数。分母用查询的全部辅助词，不是能匹配的词，
    否则「量子纠缠的贝尔不等式」这种整句里只剩一个「不等」，1/1 会被误判成高置信。
    主词不进分母（通常只有 1~3 个），另设命中下限：命中 ≥2 个、或有一个长度 ≥3，
    就足以排除字面巧合。

    另外给主词命中一个下限：主词是语义单位（ASCII token / 按虚字切开的段），
    命中两个、或命中一个够长的，就不该判成「字面巧合」。
    旧实现只数辅助词（bigram），导致「DSH 插件 设置页」命中第 1 位、
    证据显示命中 dsh 与插件，却报「低置信 0/2」。
    """
    if not rows:
        return "none", ""
    top = rows[0]
    if alias_hit(top[1]["aliases"], query) or evidence_of(top[1], query) == "exact_title":
        return "strong", "别名或标题精确命中"
    if not sec:
        # 没有辅助词（单字/纯 ASCII 短查询）：词面直接命中就算可信。
        # 注意这里不能要求 prim 也为空——「F2 是什么框架」剥掉停用词后可能没有 bigram，
        # 走覆盖率逻辑会因分母为 0 被误判成 weak。
        return ("strong", "短查询词面命中") if top[2] else ("weak", "无词面命中")
    hit_prim = sorted(set(top[2]) & set(prim))
    hit_sec = sorted(set(top[2]) & set(sec))
    # 分母仍只用辅助词：prim 通常只有 1~3 个，混进分母会让原本可信的查询集体降级
    denom = len(sec)
    cov = len(hit_sec) / denom if denom else 0.0
    # 主词下限：主词是语义单位，命中 ≥2 个、或命中一个长度 ≥3 的，就不是字面巧合
    prim_floor = len(hit_prim) >= 2 or any(len(x) >= 3 for x in hit_prim)
    # 封顶规则：主词一个都没命中，或查询里的 ASCII 实体词全落空时，纯 bigram 覆盖率
    # 再高也不能报 strong——「怎么部署到k8s」只有「部署」字面撞上通用文档，
    # 「记忆索引上限是多少」整段不成词但 5/8 个 bigram 命中，都属于同话题邻近而非答案。
    prim_miss = bool(prim) and not hit_prim
    anchor_miss = any(p.isascii() for p in prim) and not any(p.isascii() for p in hit_prim)
    capped = prim_miss or anchor_miss
    shown = "、".join(hit_prim + hit_sec)
    detail = "主词 %d/%d · 辅助词 %d/%d%s" % (
        len(hit_prim), len(prim), len(hit_sec), len(sec),
        ("（%s）" % shown) if shown else "")
    if cov >= 0.5 and not capped:
        return "strong", detail
    if cov >= 0.34 or prim_floor:
        return "moderate", detail
    return "weak", detail


def snippets(path, prim, sec):
    """返回 [(行号, 片段)]：正文主词命中优先，frontmatter 只作兜底。

    旧实现从头扫、命中任一词就收前 3 行：frontmatter 的 title/description 一旦命中
    普通 bigram，片段就全落在元数据上（实测 8 条查询 55 个片段里 19 个 L≤8），
    AI 拿着行号去读原文只能读到 YAML。现在按「主词命中数×词长 + 辅助词」给正文每行
    打分取最高分，frontmatter 区不参与；正文一次都不命中时才退回全文扫描。
    """
    terms = prim + sec
    if not terms:
        return []
    best = sorted(terms, key=len, reverse=True)
    try:
        lines = open(path, encoding="utf-8", errors="replace").read().split("\n")
    except OSError:
        return []

    # frontmatter 边界：首个 --- 到下一个 ---（最多找 400 行，防止坏文件卡住）
    body_start = 0
    if lines and lines[0].strip() == "---":
        for i in range(1, min(len(lines), 400)):
            if lines[i].strip() == "---":
                body_start = i + 1
                break

    # 与卡片层/记忆层同一套边界：ASCII 短词不能在片段里靠子串蒙中（oa ≠ oaid）
    contains = {t: term_matcher(t)[1] for t in terms}

    def score(line):
        low = line.lower()
        total = 0.0
        for t in prim:
            if contains[t](low):
                total += 3.0 * len(t)
        for t in sec:
            if contains[t](low):
                total += 1.0 * len(t)
        return total

    scored = []
    for i, line in enumerate(lines[body_start:], body_start + 1):
        if not line.strip():
            continue
        s = score(line)
        if s > 0:
            scored.append((s, i, line.strip()[:SNIPPET_CHARS]))
    if not scored:
        # 正文没有命中：退回全文扫描，保证仍有片段可指（总比没有强）
        for i, line in enumerate(lines, 1):
            low = line.lower()
            if any(contains[t](low) for t in best):
                scored.append((1.0, i, line.strip()[:SNIPPET_CHARS]))
                if len(scored) >= MAX_HITS_PER_DOC:
                    break
        return [(i, text) for _, i, text in scored]
    scored.sort(key=lambda item: (-item[0], item[1]))
    picked = sorted(scored[:MAX_HITS_PER_DOC], key=lambda item: item[1])
    return [(i, text) for _, i, text in picked]


MEMORY_SKIP = {"MEMORY.md", "_topic.md"}


def memory_roots(kb_root):
    roots = [os.path.join(kb_root, "memory")]
    projects = os.path.join(kb_root, "projects")
    if os.path.isdir(projects):
        for name in sorted(os.listdir(projects)):
            mem = os.path.join(projects, name, "memory")
            if os.path.isdir(mem):
                roots.append(mem)
    return roots


def load_memories(kb_root):
    """记忆层：直接读正文，不建索引——188 条 / 1.2M，实测几十毫秒。"""
    items = []
    for root in memory_roots(kb_root):
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if d != "archive"]
            for name in filenames:
                if not name.endswith(".md") or name in MEMORY_SKIP:
                    continue
                full = os.path.join(dirpath, name)
                try:
                    text = open(full, encoding="utf-8", errors="replace").read()
                except OSError:
                    continue
                m = re.search(r"^description:\s*(.+)$", text[:1024], re.M)
                desc = m.group(1).strip() if m else ""
                items.append({
                    "rel": os.path.relpath(full, kb_root),
                    "desc": desc,
                    "aliases": read_aliases(text[:2048]),
                    "body": text.lower(),
                    "raw": text,
                })
    return items


def memory_hits(kb_root, query, limit=5):
    prim, sec = split_query(query)
    items = load_memories(kb_root)
    if not items or (not prim and not sec):
        return []
    n = len(items)
    # 记忆层与卡片层必须同一套词边界：oa 不能靠 oaid/caid 命中，ai 不能靠 email 命中。
    # df 与下面的 primary_hit 同源，否则「打分按子串、入选按边界」会自相矛盾。
    contains = {t: term_matcher(t)[1] for t in prim + sec}
    table = {}
    for t in prim + sec:
        df = sum(1 for it in items if contains[t](it["body"]))
        if df:
            table[t] = math.log((n + 1) / (df + 0.5))
    if not table:
        hit = [it for it in items if alias_hit(it.get("aliases"), query)]
        return [it for _, it in sorted(((ALIAS_BONUS, it) for it in hit), key=lambda p: -p[0])][:limit]
    total = sum(table.get(t, 0) for t in prim + sec)
    scored = []
    for it in items:
        s = 0.0
        primary_hit = False
        sec_hits = 0
        for t, w in table.items():
            if contains[t](it["body"]):
                s += w * (3 if contains[t](it["desc"].lower()) else 1)
                if t in prim:
                    primary_hit = True
                else:
                    sec_hits += 1
        hit_alias = alias_hit(it.get("aliases"), query)
        if s <= 0 and not hit_alias:
            continue
        # 只命中 bigram 的记忆要有足够覆盖才算相关，挡住「纠缠」这种单词巧合
        if hit_alias or primary_hit or (len(sec) >= 2 and sec_hits >= 2):
            scored.append((s + (ALIAS_BONUS if hit_alias else 0), it))
    if not scored:
        return []
    scored.sort(key=lambda pair: -pair[0])
    floor = max(scored[0][0] * 0.35, total * 0.15)
    return [it for s, it in scored if s >= floor or alias_hit(it.get("aliases"), query)][:limit]


def rebuild_cards(kb_root):
    """重建卡片。带 --prune：源文件被删除/改名/归档后，孤儿卡片一并清掉。

    不带 prune 时 kb-card.py 只写不删，而 load_cards 不校验卡片 doc: 指向的源文件
    是否还在，孤儿会继续参与打分、命中后 snippets() 又读不到文件 —— 结果是只有标题、
    没有片段和行号的假命中。
    """
    card_py = os.path.join(os.path.dirname(__file__), "kb-card.py")
    proc = subprocess.run([sys.executable, card_py, kb_root, "--prune"], capture_output=True, check=False)
    # 失败时把子进程 stderr 尾部交给调用方：只留 returncode 的话，卡片目录不可写这类
    # 真原因会被吞掉，用户只看到「重建失败」，却仍拿着旧卡片的结果当答案。
    tail = "\n".join(proc.stderr.decode("utf-8", "replace").strip().splitlines()[-3:])
    return proc.returncode, tail


def missing_root_parts(kb_root):
    """显式传入的库根必须带 paths.yaml 与 memory/：缺任何一个都不是库根。

    只校验显式位置参数：默认根由设置决定，缺库是「还没建库」，仍按未命中提示。
    显式路径传错（临时目录、项目目录）时绝不能走「未命中：这个主题多半没入库」，
    那是把路径错误伪装成知识库结论，和 resolve_root 的 fail-fast 初衷相反。
    """
    missing = []
    if not os.path.isfile(os.path.join(kb_root, "paths.yaml")):
        missing.append("paths.yaml")
    if not os.path.isdir(os.path.join(kb_root, "memory")):
        missing.append("memory/")
    return missing


def main(argv):
    if len(argv) < 2 or argv[1] in ("-h", "--help"):
        print('用法: kb-search.py "<关键词>" [KB_ROOT] [--limit N] [--rebuild] [--no-auto] [--explain]', file=sys.stderr)
        return 2
    query = argv[1]
    # 先摘掉带值的选项再取位置参数：否则 `--limit 5` 会把 "5" 当成 KB_ROOT 去查空库。
    limit = 5
    rest = []
    i = 2
    while i < len(argv):
        a = argv[i]
        if a == "--limit" and i + 1 < len(argv):
            try:
                limit = max(1, int(argv[i + 1]))
            except ValueError:
                limit = 5
            i += 2
            continue
        if a.startswith("--"):
            i += 1
            continue
        rest.append(a)
        i += 1
    explicit_root = bool(rest)
    kb_root = os.path.expanduser(rest[0] if rest else DEFAULT_KB)
    if explicit_root:
        missing = missing_root_parts(kb_root)
        if missing:
            print("kb-search: %s 不是知识库根（缺 %s）——位置参数只接受库根，别传项目目录或临时路径"
                  % (kb_root, "、".join(missing)), file=sys.stderr)
            return 2
    cards_dir = os.path.join(kb_root, CARD_DIR)

    rebuild_failed = False
    if "--rebuild" in argv:
        code, tail = rebuild_cards(kb_root)
        if code == 0:
            print("# 卡片已重建", file=sys.stderr)
        else:
            rebuild_failed = True
            print("# 卡片重建失败（退出码 %d）：python3 %s %s%s"
                  % (code, os.path.join(os.path.dirname(__file__), "kb-card.py"), kb_root,
                     ("\n" + tail) if tail else ""), file=sys.stderr)

    missing, stale, version_bad = detect_stale(kb_root, cards_dir)
    if missing or stale or version_bad:
        parts = []
        if version_bad:
            parts.append("格式版本不符，库 %s ≠ 代码 %d" % (read_version(cards_dir), CARD_VERSION))
        if missing:
            parts.append("缺卡 %d 篇" % missing)
        if stale:
            parts.append("过期 %d 篇（源文档更新）" % stale)
        if "--no-auto" in argv:
            print(
                "# 卡片索引需更新（%s）：python3 %s <KB_ROOT>"
                % ("，".join(parts), os.path.join(os.path.dirname(__file__), "kb-card.py")),
                file=sys.stderr,
            )
        else:
            # 自动补齐：卡片是纯生成物（排除同步），换设备后第一次检索就会建好
            code, tail = rebuild_cards(kb_root)
            if code != 0:
                rebuild_failed = True
                print("# 卡片重建失败（退出码 %d），继续用现有卡片（可能过期）%s"
                      % (code, ("\n" + tail) if tail else ""), file=sys.stderr)
            elif version_bad:
                print("# %s → 已整库重建" % "，".join(parts), file=sys.stderr)
            else:
                print("# 卡片已更新：%s" % "，".join(parts), file=sys.stderr)

    # 卡片是文档检索的唯一数据源：为空时必须明说，否则「没有文档结果」会被当成「库里没有」。
    try:
        has_cards = any(n.endswith(".md") for n in os.listdir(cards_dir))
    except OSError:
        has_cards = False
    if not has_cards:
        print("# 无卡片索引：文档未参与检索（先跑 kb-card.py %s）" % kb_root, file=sys.stderr)
    if rebuild_failed:
        # 重建失败仍要出结果，但绝不装作可用：标明旧卡片 + 非 0 退出，让调用方去修
        print("⚠ 卡片重建失败，%s" % ("以下结果来自旧卡片（可能过期）"
                                      if has_cards else "以下结果只含记忆，文档未参与检索"))

    prim, sec = split_query(query)
    terms = prim + sec
    cards = load_cards(kb_root)
    table = idf_table(cards, terms)
    rows = score_cards(cards, terms, query, table)[:limit]
    memories = memory_hits(kb_root, query)
    explain = "--explain" in argv

    if not rows and not memories:
        # 未命中分型：分清「库里没有」和「有词但没达阈值」，别让空结果冒充结论
        if not table:
            print("未命中：查询里的词在知识库里都没出现过——这个主题多半没入库")
        else:
            seen = "、".join(list(table)[:6])
            print("未命中：%d 个词在库中出现过（%s），但没有一篇达到相关阈值" % (len(table), seen))
        return 1 if rebuild_failed else 0
    if rows:
        level, detail = grade_hits(rows, prim, sec, query)
        print("命中 %d 篇（关键词：%s）" % (len(rows), query))
        if level == "weak":
            print("⚠ 低置信：%s——可能只是字面巧合，别直接当答案" % detail)
            if memories:
                print("   下面「相关记忆」里的条目可能更贴近，优先看那里。")
        elif explain:
            print("置信：%s（%s）" % (level, detail))
    for idx, (score, card, hit_terms) in enumerate(rows, 1):
        print("")
        print("%d. %s" % (idx, card["doc"]))
        if explain:
            print("   证据：%s  分数：%.1f  命中词：%s"
                  % (evidence_of(card, query), score, "、".join(sorted(set(hit_terms))) or "无"))
        if card["title"] and card["title"] not in card["doc"]:
            print("   标题：%s" % card["title"])
        summary = ""
        for block in card["raw_body"].split("\n"):
            block = block.strip()
            if block and not block.startswith("#") and not block.startswith("-"):
                summary = block[:SNIPPET_CHARS]
                break
        if summary:
            print("   摘要：%s" % summary.replace("\n", " "))
        for line, text in snippets(os.path.join(kb_root, card["doc"]), prim, sec):
            print("   L%d: %s" % (line, text))
    if memories:
        print("")
        print("相关记忆 %d 条" % len(memories))
        for it in memories:
            print("- %s%s" % (it["rel"], (" — " + it["desc"]) if it["desc"] else ""))
    return 1 if rebuild_failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
