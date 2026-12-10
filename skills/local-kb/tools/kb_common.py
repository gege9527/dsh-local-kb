#!/usr/bin/env python3
"""kb_common — kb-card / kb-search 共用的卡片层实现。

为什么单拉一个文件：卡片枚举、slug、frontmatter 解析、格式版本原先在两个脚本里
各写一份，改一处漏一处（行号偏移就是那次分叉的产物）。检索端与建卡端必须用同一套
规则，否则卡片和检索对不上。

只依赖标准库；被同目录脚本 import（python3 tools/kb-card.py 时脚本目录在 sys.path[0]）。
"""

import hashlib
import json
import os
import re
import sys

CARD_DIR = ".kb-index/cards"
VERSION_FILE = ".card-version"
# 8 = 卡片名冲突时加内容哈希后缀（slug 撞车的文档不再互相覆盖）；
# 7 = 项目页卡片补「路径/关键词」；6 = 概念关键词替代固定小节；
# 5 = 项目页不再输出固定小节；4 = 多行 tags 进卡片；3 = 摘要回退链。
# 检索端按它判断整库重建。
CARD_VERSION = 8
SKIP_DIRS = {".kb-index", "archive", "node_modules", ".git"}

# 知识库目录名固定：位置可以换，名字不可换。
DEFAULT_KB_DIR = ".local-kb"


def resolve_root():
    """知识库根：父目录来自插件设置，库名固定 <parent>/.local-kb。

    设置文件是 $DSH_HOME/local-kb/settings.json（DSH_HOME 默认 ~/.dsh）。
    没有设置 → ~/.local-kb，与插件侧默认一致。
    设置存在但读不动 / 不是 JSON / 父目录非法 → 报错退出（2），绝不静默回落：
    回落会让检索拿错库，把「配置坏了」谎报成「这个主题没入库」。
    脚本的位置参数仍然优先：第一个位置参数就是库路径。
    """
    dsh_home = os.environ.get("DSH_HOME") or os.path.expanduser("~/.dsh")
    settings = os.path.join(dsh_home, "local-kb", "settings.json")
    try:
        with open(settings, encoding="utf-8") as handle:
            parent = (json.load(handle) or {}).get("parent")
    except FileNotFoundError:
        parent = None
    except (OSError, ValueError) as error:
        sys.stderr.write("kb: 无法读取 %s（%s）；修好设置或显式传 KB_ROOT 再跑\\n" % (settings, error))
        raise SystemExit(2)
    if isinstance(parent, str) and parent.strip():
        resolved = os.path.expanduser(parent.strip())
        if not os.path.isabs(resolved):
            sys.stderr.write("kb: 设置里的父目录不是绝对路径: %r\\n" % parent)
            raise SystemExit(2)
        return os.path.join(resolved, DEFAULT_KB_DIR)
    return os.path.expanduser(os.path.join("~", DEFAULT_KB_DIR))


def version_path(cards_dir):
    """版本文件放 cards/ 的父目录：cards/ 只放卡片，列目录时不会被当成孤儿。"""
    return os.path.join(os.path.dirname(cards_dir), VERSION_FILE)


def read_version(cards_dir):
    """读卡片格式版本；没有文件或读不懂都当 0（触发一次整库重建）。"""
    try:
        with open(version_path(cards_dir), encoding="utf-8") as fh:
            return int(fh.read().strip() or 0)
    except (OSError, ValueError):
        return 0


def frontmatter(text):
    """返回 (meta, body)。支持块标量（>- / |）与多行列表（tags / aliases）。"""
    if not text.startswith("---"):
        return {}, text
    end = text.find("\n---", 3)
    if end == -1:
        return {}, text
    block = text[3:end]
    lines = block.split("\n")
    meta = {}
    i = 0
    while i < len(lines):
        m = re.match(r"^([A-Za-z_]+):\s*(.*)$", lines[i])
        if m is None:
            i += 1
            continue
        key, raw = m.group(1), m.group(2).strip()
        if raw in (">", ">-", ">+", "|", "|-", "|+"):
            folded = []
            i += 1
            while i < len(lines) and (lines[i].strip() == "" or lines[i].startswith((" ", "\t"))):
                if lines[i].strip():
                    folded.append(lines[i].strip())
                i += 1
            meta[key] = " ".join(folded)
            continue
        if raw == "":
            items = []
            j = i + 1
            while j < len(lines) and re.match(r"^\s+-\s+", lines[j]):
                items.append(re.sub(r"^\s+-\s+", "", lines[j]).strip().strip('"').strip("'"))
                j += 1
            if items:
                meta[key] = ", ".join(items)
                i = j
                continue
        meta[key] = raw.strip('"').strip("'")
        i += 1
    return meta, text[end + 4:]


CJK_RANGE = r"\u4e00-\u9fff"


def kebab_seg(seg):
    """路径段归一：小写、空白与符号转 -，中文原样保留（kb-move / kb-check / kb-add 同一规则）。"""
    s = seg.strip().lower()
    s = re.sub(r"[\s_]+", "-", s)
    s = re.sub(r"[^0-9a-z" + CJK_RANGE + r"-]+", "-", s)
    return re.sub(r"-+", "-", s).strip("-") or "project"


def path_segments(path):
    """绝对路径 → kebab 化后的段列表（忽略根与空段；兼容 Windows 反斜杠与盘符）。"""
    return [kebab_seg(x) for x in re.split(r"[\\/]+", str(path)) if x]


def shortest_unique_suffix(parts, siblings):
    """在 siblings（所有项目的段列表，含自身）里取最短的不冲突后缀。

    返回 None 表示从最短段到整条路径都与别人冲突——调用方决定兜底（拼全段或报错）。
    """
    for k in range(1, len(parts) + 1):
        suffix = "-".join(parts[-k:])
        if sum(1 for other in siblings if "-".join(other[-k:]) == suffix) == 1:
            return suffix
    return None


def slug_of(rel):
    stem = rel[:-3] if rel.endswith(".md") else rel
    return re.sub(r"[^A-Za-z0-9\u4e00-\u9fff]+", "-", stem).strip("-")


def card_slugs(rels):
    """rels → {rel: 卡片文件名（不含 .md）}，撞车的成员统一加内容哈希后缀。

    slug_of 把 / 、 _ 、 - 都折成 -：docs/a/b.md 与 docs/a-b.md 同名，
    后写的卡覆盖先写的，那篇文档从此检索不到且没有任何告警。撞车时**所有成员**
    都加哈希（只给后出现的加会随遍历顺序漂移），结果与顺序无关。
    """
    groups = {}
    for rel in rels:
        groups.setdefault(slug_of(rel), []).append(rel)
    out = {}
    for name, members in groups.items():
        if len(members) == 1:
            out[members[0]] = name
            continue
        for rel in members:
            out[rel] = name + "-" + hashlib.sha1(rel.encode("utf-8")).hexdigest()[:6]
    return out


def iter_docs(kb_root):
    """文档 = docs/ 与 projects/<id>/（含项目 docs 与项目页），排除记忆与 _topic。"""
    for base in ("docs", "projects"):
        root = os.path.join(kb_root, base)
        if not os.path.isdir(root):
            continue
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
            for name in filenames:
                if not name.endswith(".md") or name in ("MEMORY.md", "_topic.md"):
                    continue
                full = os.path.join(dirpath, name)
                rel = os.path.relpath(full, kb_root)
                if base == "projects" and "/memory/" in rel.replace(os.sep, "/"):
                    continue
                yield rel, full
