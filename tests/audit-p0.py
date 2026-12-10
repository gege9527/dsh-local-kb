#!/usr/bin/env python3
"""audit-p0.py — 把 6 条 P0 断言写成「期望的正确行为」。

现在有 bug 的条目会 FAIL；修好后自动 PASS，可当验收基线。
只读真实库 / 全部用临时目录，不动 ~/.local-kb。

用法：python3 tests/audit-p0.py   （输出 JSON，失败退出 1）
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
TOOLS = os.path.join(os.path.dirname(HERE), 'skills', 'local-kb', 'tools')
sys.path.insert(0, TOOLS)

checks = []


def record(cid, ok, detail):
    checks.append({'id': cid, 'ok': bool(ok), 'detail': detail})


def new_kb(prefix):
    kb = tempfile.mkdtemp(prefix=prefix)
    os.makedirs(os.path.join(kb, 'memory'), exist_ok=True)
    os.makedirs(os.path.join(kb, 'docs'), exist_ok=True)
    os.makedirs(os.path.join(kb, 'projects'), exist_ok=True)
    open(os.path.join(kb, 'paths.yaml'), 'w').write('')
    open(os.path.join(kb, 'memory', 'MEMORY.md'), 'w').write('# Global Memory Index\n')
    return kb


# ---- 1. kb-check：只告警时不得一边说「通过」一边非 0 退出 ----
def check_warn_exit_code():
    kb = new_kb('kb-audit-warn-')
    open(os.path.join(kb, 'docs', 'y.md'), 'w').write(
        '---\ntitle: y\nsource: local\ndate_added: 2024-01-01\n---\n\n正文\n')
    p = subprocess.run([sys.executable, os.path.join(TOOLS, 'kb-check.py'), kb],
                       capture_output=True, text=True)
    said_pass = '通过' in (p.stdout or '')
    ok = not (said_pass and p.returncode != 0)
    record('kb-check-warn-exit', ok,
           'exit=%d, 输出含「通过」=%s, 尾部=%r'
           % (p.returncode, said_pass, (p.stdout or '').strip().splitlines()[-1:]))


# ---- 2. resolve_root：settings.json 坏掉时不得静默回落默认库 ----
def check_resolve_root_quiet_fallback():
    dsh = tempfile.mkdtemp(prefix='dshhome-audit-')
    os.makedirs(os.path.join(dsh, 'local-kb'), exist_ok=True)
    open(os.path.join(dsh, 'local-kb', 'settings.json'), 'w').write('{ not json')
    code = ('import sys; sys.path.insert(0, %r); import kb_common; '
            'print(kb_common.resolve_root())' % TOOLS)
    p = subprocess.run([sys.executable, '-c', code], capture_output=True, text=True,
                       env={**os.environ, 'DSH_HOME': dsh})
    fallback = p.stdout.strip().endswith('.local-kb')
    silent = (p.stderr or '').strip() == ''
    ok = not (fallback and silent and p.returncode == 0)
    record('resolve-root-quiet-fallback', ok,
           'exit=%d, 回落默认库=%s, stderr 为空=%s, 返回=%r'
           % (p.returncode, fallback, silent, p.stdout.strip()))


# ---- 3. slug：两篇不同文档不得映射到同一张卡 ----
def check_slug_collision():
    from kb_common import card_slugs, slug_of
    # slug_of 本身仍会撞（/ _ - 都折成 -），修复点在卡名层：撞车成员统一加哈希。
    rels = [
        'docs/a/b.md', 'docs/a-b.md',
        'docs/架构/检索.md', 'docs/架构-检索.md',
        'docs/x_y.md', 'docs/x-y.md',
    ]
    names = card_slugs(rels)
    base_collisions = len(rels) - len(set(slug_of(r) for r in rels))
    unique_names = len(set(names.values())) == len(rels)
    record('slug-collision', unique_names,
           '基础 slug 冲突 %d 组，卡名唯一=%s: %s'
           % (base_collisions, unique_names, [names[r] for r in rels]))


# ---- 4. add-project：不得覆盖已存在的项目页 ----
def check_add_project_overwrite():
    proj = tempfile.mkdtemp(prefix='audit-proj-')
    open(os.path.join(proj, 'package.json'), 'w').write('{"name":"audit-demo"}')
    kb = new_kb('kb-audit-add-')
    cmd = [sys.executable, os.path.join(TOOLS, 'kb-add-project.py'), kb,
           '--path', proj, '--title', 'Demo', '--description', 'd', '--alias', '演示', '--no-check']
    subprocess.run(cmd, capture_output=True, text=True)
    page = None
    for dp, _dn, fn in os.walk(os.path.join(kb, 'projects')):
        for f in fn:
            if f.endswith('.md') and f != 'MEMORY.md':
                page = os.path.join(dp, f)
    if page is None:
        record('add-project-overwrite', False, '第一次建档没生成项目页，无法判断')
        return
    open(page, 'a').write('\nMANUAL-MARK\n')
    open(os.path.join(kb, 'paths.yaml'), 'w').write('')  # 模拟登记丢失但目录还在
    p2 = subprocess.run(cmd, capture_output=True, text=True)
    kept = 'MANUAL-MARK' in open(page).read()
    record('add-project-overwrite', kept,
           '第二次 exit=%d，手写内容保留=%s，页面=%s'
           % (p2.returncode, kept, os.path.relpath(page, kb)))


# ---- 5. 注入上限三处必须同源 ----
def check_cap_consistency():
    # inject.js 是权威值，其余两处是文档与校验器的镜像
    inject_js = open(os.path.join(os.path.dirname(HERE), 'inject.js'), encoding='utf-8').read()
    import re
    m = re.search(r'DEFAULT_INDEX_MAX_LINES\s*=\s*(\d+)', inject_js)
    inject_lines = int(m.group(1)) if m else None
    mem_md = open(os.path.join(os.path.dirname(HERE), 'skills', 'local-kb', 'references', 'memory.md'),
                  encoding='utf-8').read()
    m2 = re.search(r'注入截断点是\s*(\d+)\s*行\s*/\s*(\d+)\s*KB', mem_md)
    doc_lines = int(m2.group(1)) if m2 else None
    check_py = open(os.path.join(TOOLS, 'kb-check.py'), encoding='utf-8').read()
    m3 = re.search(r'NEAR_INJECT_LINES\s*=\s*(\d+)', check_py)
    check_lines = int(m3.group(1)) if m3 else None
    # 注入上限是权威值；文档镜像它，预警线必须严格低于它 —— 预警晚于截断等于不预警。
    ok = None not in (inject_lines, doc_lines, check_lines) and doc_lines == inject_lines and check_lines < inject_lines
    record('cap-consistency', ok,
           'inject.js=%s 行, memory.md=%s 行, kb-check.py 预警=%s 行（须 < 注入）' % (inject_lines, doc_lines, check_lines))


for fn in (check_warn_exit_code, check_resolve_root_quiet_fallback, check_slug_collision,
           check_add_project_overwrite, check_cap_consistency):
    try:
        fn()
    except Exception as error:  # noqa: BLE001 - 验证脚本要报告而不是中断
        record(fn.__name__, False, '验证脚本异常: %r' % (error,))

print(json.dumps(checks, ensure_ascii=False))
sys.exit(0 if all(c['ok'] for c in checks) else 1)
