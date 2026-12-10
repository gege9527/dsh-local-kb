#!/usr/bin/env python3
"""项目改名 / 移动的同步工具。

id 规则：id = 能保证唯一的最短路径后缀（每段 kebab 化，多段用 - 连接）。
移动项目后必须跑本工具，一次性更新 paths.yaml、projects/ 目录、项目页 frontmatter、
全库引用与卡片索引；不允许只手改 paths.yaml。

三段式用法：
  kb-move-project.py <kb_root> --scan --plan plan.json          只分析，生成计划，不动盘
  kb-move-project.py <kb_root> --from-path A --to-path B --plan plan.json
  kb-move-project.py <kb_root> --apply --plan plan.json         执行（计划须与现状一致）

不带 --plan 时只打印，不写文件。--apply 必须配 --plan。
"""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tarfile
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from kb_common import kebab_seg, path_segments, shortest_unique_suffix

CJK = r"\u4e00-\u9fff"
HEAD_RE = re.compile(r"^([A-Za-z0-9_" + CJK + r"][\w" + CJK + r"-]*):\s*$")


def read_text(path):
    with open(path, "r", encoding="utf-8") as fh:
        return fh.read()


def write_text(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(text)


def parse_paths(text):
    """极简 paths.yaml 解析：只认 id 行与缩进的 path / git_remote。"""
    entries = []
    cur = None
    for line in text.split("\n"):
        m = HEAD_RE.match(line)
        if m:
            cur = {"id": m.group(1), "path": None, "git_remote": None}
            entries.append(cur)
            continue
        m = re.match(r"^\s+path:\s*(.+?)\s*$", line)
        if m and cur is not None:
            cur["path"] = m.group(1).strip("'\"")
            continue
        m = re.match(r"^\s+git_remote:\s*(.+?)\s*$", line)
        if m and cur is not None:
            cur["git_remote"] = m.group(1).strip("'\"")
    return [e for e in entries if e["path"]]


def derive_ids(entries):
    """按「最短唯一路径后缀」给每条算 id。返回 {旧 id: 新 id}。"""
    segs = {e["id"]: path_segments(e["path"]) for e in entries}
    all_parts = list(segs.values())
    out = {}
    for pid, parts in segs.items():
        out[pid] = shortest_unique_suffix(parts, all_parts) or "-".join(parts)
    return out


def md_files(kb_root):
    hits = []
    for base in ("projects", "docs", "memory"):
        root = os.path.join(kb_root, base)
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if d not in ("archive", ".kb-index", "__pycache__")]
            for name in filenames:
                if name.endswith(".md"):
                    hits.append(os.path.relpath(os.path.join(dirpath, name), kb_root))
    return sorted(hits)


def bare_re(old_id):
    """裸 id 边界：只用 ASCII 词字符判断，中文相邻不算粘连。"""
    return re.compile(r"(?<![0-9A-Za-z_-])" + re.escape(old_id) + r"(?![0-9A-Za-z_-])")


def load_md_texts(kb_root):
    """一次读完全库 md：scan 多个项目时旧实现是「项目数 × 全库」，现在只读一遍。"""
    texts = {}
    for rel in md_files(kb_root):
        try:
            texts[rel] = read_text(os.path.join(kb_root, rel))
        except OSError:
            continue
    return texts


def find_refs(kb_root, old_id, texts=None):
    """引用 = projects/<id>/ 路径，或独立的裸 id（_topic.md、子项目表、笔记正文）。"""
    needle = "projects/" + old_id + "/"
    rx = bare_re(old_id)
    if texts is None:
        texts = load_md_texts(kb_root)
    return [rel for rel, text in texts.items() if needle in text or rx.search(text)]


def body_hit_lines(text, old_id):
    """正文里的裸 id 行号：先摘掉 `projects/<id>/` 路径，剩下的命中才算正文引用。"""
    rx = bare_re(old_id)
    out = []
    for no, line in enumerate(text.split("\n"), 1):
        if rx.search(line.replace("projects/" + old_id + "/", "")):
            out.append(no)
    return out


def build_plan(kb_root, moves, kind):
    plan = {
        "version": 1,
        "kind": kind,
        "kb_root": os.path.abspath(kb_root),
        "created": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "moves": [],
    }
    texts = load_md_texts(kb_root)
    for m in moves:
        ref_files = find_refs(kb_root, m["id_old"], texts)
        body_hits = {}
        for rel in ref_files:
            text = texts.get(rel, "")
            lines = body_hit_lines(text, m["id_old"])
            if lines:
                body_hits[rel] = lines
        plan["moves"].append({
            "id_old": m["id_old"],
            "id_new": m["id_new"],
            "path_old": m["path_old"],
            "path_new": m["path_new"],
            "dir_old": "projects/" + m["id_old"],
            "dir_new": "projects/" + m["id_new"],
            "page_old": "projects/%s/%s.md" % (m["id_old"], m["id_old"]),
            "page_new": "projects/%s/%s.md" % (m["id_new"], m["id_new"]),
            "ref_files": ref_files,
            "body_hits": body_hits,
        })
    blob = json.dumps(plan["moves"], ensure_ascii=False, sort_keys=True)
    plan["fingerprint"] = hashlib.sha256(blob.encode("utf-8")).hexdigest()
    return plan


def apply_plan(kb_root, plan_path, allow_body=False):
    plan = json.loads(read_text(plan_path))
    moves = plan.get("moves") or []
    if not moves:
        print("计划里没有改动")
        return 0
    blob = json.dumps(moves, ensure_ascii=False, sort_keys=True)
    if hashlib.sha256(blob.encode("utf-8")).hexdigest() != plan.get("fingerprint"):
        print("✖ 计划指纹不匹配（文件被改过），拒绝执行")
        return 2

    # 正文里的裸 id 不做无差别替换：短 id（web / ai / scripts）会命中普通用词与源码路径。
    # 默认拒绝并列出命中行，确认后用 --allow-body-rewrite 重跑。
    blocked = []
    for m in moves:
        for rel, lines in (m.get("body_hits") or {}).items():
            blocked.append((m["id_old"], rel, lines))
    if blocked and not allow_body:
        print("✖ 检测到 %d 个文件含正文裸 id 引用，默认不改写（避免误伤源码路径与普通用词）" % len(blocked))
        for old_id, rel, lines in blocked[:20]:
            print("  %s → %s 行 %s" % (old_id, rel, ",".join(str(x) for x in lines[:12])))
        print("确认要改：加 --allow-body-rewrite；或先手工处理这些行。")
        return 3

    for m in moves:
        src = os.path.join(kb_root, m["dir_old"])
        dst = os.path.join(kb_root, m["dir_new"])
        if not os.path.isdir(src):
            print("✖ 源目录不存在，计划已过期: " + m["dir_old"])
            return 2
        if os.path.exists(dst):
            print("✖ 目标目录已存在，拒绝覆盖: " + m["dir_new"])
            return 2

    backup_dir = os.path.join(kb_root, ".backup")
    os.makedirs(backup_dir, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    backup = os.path.join(backup_dir, stamp + ".tar.gz")
    n = 1
    while os.path.exists(backup):  # 同一秒内多次执行不能互相覆盖
        n += 1
        backup = os.path.join(backup_dir, "%s-%d.tar.gz" % (stamp, n))
    with tarfile.open(backup, "w:gz") as tar:
        for name in ("paths.yaml", "projects", "memory", "docs"):
            p = os.path.join(kb_root, name)
            if os.path.exists(p):
                tar.add(p, arcname=name)
    print("备份: " + backup)

    staged = []
    promoted = []  # 已成功的 tmp→dst；回滚只认这张登记表
    try:
        for m in moves:
            src = os.path.join(kb_root, m["dir_old"])
            tmp = src + ".__mv__"
            os.rename(src, tmp)
            staged.append((m, tmp))
        for m, tmp in staged:
            dst = os.path.join(kb_root, m["dir_new"])
            os.rename(tmp, dst)
            promoted.append((m, tmp, dst))
    except OSError as error:
        # 回滚分两类，都按登记表走，不拿 isdir(dst) 反推归属：
        # dst 可能正是前一条 promotion 刚搬成功的目录，反推会把它挪进失败条目的 src，
        # 结果是两个项目内容串位、原目录消失、还留下 .__mv__。
        # 先撤 promotion 成功的（dst→src），再撤还停在 tmp 的（tmp→src）：
        # 反过来的话，swap 场景里 src 会被别人的 dst 占着，挪不回去。
        promoted_tmp = {tmp for _m, tmp, _dst in promoted}
        for m, _tmp, dst in reversed(promoted):
            try:
                os.rename(dst, os.path.join(kb_root, m["dir_old"]))
            except OSError:
                pass
        for m, tmp in reversed(staged):
            if tmp in promoted_tmp:
                continue
            try:
                os.rename(tmp, os.path.join(kb_root, m["dir_old"]))
            except OSError:
                pass
        print("✖ 移动失败：%s（已尝试回滚，备份在 %s）" % (error, backup))
        return 1

    for m in moves:
        new_page = os.path.join(kb_root, m["page_new"])
        old_page = os.path.join(kb_root, m["dir_new"], m["id_old"] + ".md")
        if os.path.exists(old_page):
            text = read_text(old_page)
            # title 是给人看的名字，只有它还是旧 id（或为空）时才改，不覆盖手写标题。
            tm = re.search(r"(?m)^title:[ \t]*(.*)$", text)
            if tm is not None:
                old_title = tm.group(1).strip().strip('"').strip("'")
                if old_title in ("", m["id_old"]):
                    text = text[: tm.start()] + "title: " + m["id_new"] + text[tm.end():]
            text = re.sub(r"(?m)^project_id:.*$", "project_id: " + m["id_new"], text, count=1)
            write_text(new_page, text)
            if os.path.abspath(old_page) != os.path.abspath(new_page):
                os.remove(old_page)

    # 目录已改名，而 ref_files 记的是 plan 期的旧路径；其中可能包含别的被移动项目的文件。
    # 按全部 moves 的 dir_old→dir_new 前缀重映射后再打开，否则「B 目录里的文档引用 A」
    # 在 A 先搬走时 isfile 落空、改写被静默丢掉，结果取决于 paths.yaml 顺序。
    dir_map = [(m["dir_old"] + "/", m["dir_new"] + "/") for m in moves]

    def remap_ref(rel):
        for old, new in dir_map:
            if rel.startswith(old):
                return new + rel[len(old):]
        return rel

    replaced = 0
    for m in moves:
        old_path = "projects/" + m["id_old"] + "/"
        new_path = "projects/" + m["id_new"] + "/"
        rx = bare_re(m["id_old"])
        for rel in m["ref_files"]:
            p = os.path.join(kb_root, remap_ref(rel))
            if not os.path.isfile(p):
                continue
            text = read_text(p)
            updated = text.replace(old_path, new_path)
            updated = rx.sub(m["id_new"], updated)
            if updated != text:
                write_text(p, updated)
                replaced += 1

    paths_file = os.path.join(kb_root, "paths.yaml")
    lines = read_text(paths_file).split("\n")
    bmap = {m["id_old"]: m for m in moves}
    out = []
    cur = None
    for line in lines:
        m = HEAD_RE.match(line)
        if m and m.group(1) in bmap:
            cur = bmap[m.group(1)]
            out.append(cur["id_new"] + ":")
            continue
        if m:
            cur = None
        if cur is not None:
            pm = re.match(r"^(\s+path:\s*)(.+?)\s*$", line)
            if pm:
                out.append(pm.group(1) + cur["path_new"])
                continue
        out.append(line)
    write_text(paths_file, "\n".join(out))

    print("完成 %d 个项目，替换引用 %d 处" % (len(moves), replaced))

    here = os.path.dirname(os.path.abspath(__file__))
    failed = []
    card_tool = os.path.join(here, "kb-card.py")
    if os.path.exists(card_tool):
        code = subprocess.run([sys.executable, card_tool, kb_root, "--prune"], check=False).returncode
        if code != 0:
            failed.append("卡片重建（退出码 %d）" % code)
    check_tool = os.path.join(here, "kb-check.py")
    if os.path.exists(check_tool):
        code = subprocess.run([sys.executable, check_tool, kb_root], check=False).returncode
        if code == 1:  # 1 = 有错误；2 = 只有警告，不算失败
            failed.append("kb-check 报错（退出码 1）")
    if failed:
        print("✖ 迁移已完成，但后置步骤失败：%s" % "；".join(failed))
        return 1
    return 0


def main(argv):
    ap = argparse.ArgumentParser(description="项目改名/移动同步工具（默认只分析）")
    ap.add_argument("kb_root")
    ap.add_argument("--scan", action="store_true", help="按当前 paths.yaml 算目标 id")
    ap.add_argument("--from-path")
    ap.add_argument("--to-path")
    ap.add_argument("--plan", help="计划文件路径；--apply 时必需")
    ap.add_argument("--apply", action="store_true", help="执行计划（必须配 --plan）")
    ap.add_argument("--allow-body-rewrite", action="store_true",
                    help="允许一并改写正文里的裸 id（默认拒绝，只改路径引用与结构字段）")
    args = ap.parse_args(argv)

    kb_root = os.path.abspath(os.path.expanduser(args.kb_root))
    if not os.path.isdir(kb_root):
        print("✖ 知识库不存在: " + kb_root)
        return 2

    if args.apply:
        if not args.plan:
            print("✖ --apply 必须配 --plan")
            return 2
        return apply_plan(kb_root, args.plan, allow_body=args.allow_body_rewrite)

    paths_file = os.path.join(kb_root, "paths.yaml")
    if not os.path.isfile(paths_file):
        print("✖ 缺 paths.yaml")
        return 2
    entries = parse_paths(read_text(paths_file))

    if bool(args.from_path) != bool(args.to_path):
        print("✖ --from-path 与 --to-path 必须同时提供；只分析用 --scan")
        return 2
    if args.scan and args.from_path:
        print("✖ --scan 与 --from-path/--to-path 不能同时用")
        return 2

    if args.from_path and args.to_path:
        target_old = os.path.abspath(os.path.expanduser(args.from_path))
        target_new = os.path.abspath(os.path.expanduser(args.to_path))
        hit = next((e for e in entries if os.path.abspath(os.path.expanduser(e["path"])) == target_old), None)
        if hit is None:
            print("✖ paths.yaml 里没有这个路径: " + target_old)
            return 2
        path_old = hit["path"]  # 先存旧值：下一步会把 entries 里的 path 覆盖成新路径
        for e in entries:
            if e["id"] == hit["id"]:
                e["path"] = target_new
        ids = derive_ids(entries)
        moves = [{
            "id_old": hit["id"],
            "id_new": ids[hit["id"]],
            "path_old": path_old,
            "path_new": target_new,
        }]
        plan = build_plan(kb_root, moves, "move")
    else:
        ids = derive_ids(entries)
        moves = [{
            "id_old": e["id"],
            "id_new": ids[e["id"]],
            "path_old": e["path"],
            "path_new": e["path"],
        } for e in entries if ids[e["id"]] != e["id"]]
        plan = build_plan(kb_root, moves, "scan")

    print("计划 %d 项（%s）" % (len(plan["moves"]), plan["kind"]))
    for m in plan["moves"]:
        flag = "移动" if m["path_old"] != m["path_new"] else "改名"
        hits = sum(len(v) for v in (m.get("body_hits") or {}).values())
        extra = "，正文裸 id %d 行（apply 默认拒绝）" % hits if hits else ""
        print("  %-4s %-28s → %-28s  引用 %d 处%s" % (flag, m["id_old"], m["id_new"], len(m["ref_files"]), extra))
    if args.plan:
        target = os.path.abspath(os.path.expanduser(args.plan))
        write_text(target, json.dumps(plan, ensure_ascii=False, indent=2) + "\n")
        print("计划已写入: " + target)
    else:
        print("（未写文件；加 --plan 保存后，用 --apply --plan 执行）")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
