#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Open Workbench · 从本机浏览器识别候选 OA 系统链接（由 bridge /auth/detect 调用）。

思路：企业 OA 往往已经在本机浏览器留下痕迹，按证据强弱排序即可免去用户手填：
  1) Cookies 库里出现过的域名（只读 host_key / name，绝不读值）；
  2) 浏览历史（URL / 访问次数 / 最近访问时间）；
  3) 域名形态（login./sso./auth./passport. 等 SSO 特征加权）。
支持 Chrome / Chromium / Edge / Brave / Vivaldi，多 profile 合并去重。

输出一行 JSON：{"ok":true,"candidates":[{url,host,score,browser,profile,...}],"scanned":[...]}
只读副本库、用完即删；cookie 值不读、不打印、不落盘。
--browser 指定浏览器；--limit 候选个数；--json 兼容参数（始终输出 JSON）。
--profile-dir 直接扫指定 profile 目录（工作台专用浏览器的 <user-data-dir>/Default，免 TCC）。
"""
import json
import os
import re
import shutil
import sqlite3
import sys
import tempfile
import time
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

# 公共核心不含浏览器 Cookie 库读取层：discover() 直接返回「请手动填写」的说明。
cc = None

CHROME_EPOCH_OFFSET = 11644473600  # 1601-01-01 → 1970-01-01（秒）
SSO_RE = re.compile(r"^(login|sso|signin|sign-in|auth|passport|oauth|iam|cas|id)([.-]|$)", re.I)
NOISE_SUFFIX = (
    "google.com", "gstatic.com", "googleapis.com", "googleusercontent.com",
    "github.com", "githubusercontent.com", "npmjs.com", "npmjs.org",
    "apple.com", "icloud.com", "microsoft.com", "live.com", "office.com", "bing.com",
    "baidu.com", "qq.com", "tencent.com", "weixin.qq.com", "weibo.com", "zhihu.com",
    "taobao.com", "tmall.com", "alipay.com", "alibaba.com", "aliyun.com",
    "dingtalk.com", "yuque.com", "juejin.cn", "csdn.net", "bilibili.com",
    "youtube.com", "twitter.com", "x.com", "facebook.com", "linkedin.com", "amazon.com",
)
HOST_RE = re.compile(r"^[a-z0-9.-]{1,253}$", re.I)
WORK_DIR_PREFIX = "ow_oa_"


def _connect_copy(path):
    """复制 SQLite（含 -wal/-shm）后只读查询，避免锁住浏览器正在用的库。"""
    tmp = tempfile.mkdtemp(prefix=WORK_DIR_PREFIX)
    dst = os.path.join(tmp, os.path.basename(path))
    try:
        shutil.copy2(path, dst)
        for suffix in ("-wal", "-shm"):
            if os.path.exists(path + suffix):
                shutil.copy2(path + suffix, dst + suffix)
        return tmp, sqlite3.connect(dst)
    except Exception:
        shutil.rmtree(tmp, ignore_errors=True)
        raise


def _query(path, sql, args=(), errors=None):
    try:
        tmp, con = _connect_copy(path)
    except Exception as e:  # noqa: BLE001 单库失败不影响其余 profile
        if errors is not None:
            errors.append(os.path.basename(path) + ": " + str(e)[:120])
        return []
    try:
        return con.execute(sql, args).fetchall()
    except sqlite3.Error as e:
        if errors is not None:
            errors.append(os.path.basename(path) + ": " + str(e)[:120])
        return []
    finally:
        con.close()
        shutil.rmtree(tmp, ignore_errors=True)


def _chrome_epoch_to_sec(us):
    try:
        return int((int(us) / 1_000_000) - CHROME_EPOCH_OFFSET)
    except (TypeError, ValueError):
        return 0


def _noise(host):
    h = host.lstrip(".").lower()
    if not h or h in ("localhost", "127.0.0.1", "0.0.0.0") or h.startswith("127."):
        return True
    return any(h == n or h.endswith("." + n) for n in NOISE_SUFFIX)


def _profile_dirs(browser):
    root = cc.browser_root(browser)
    if not root:
        return []
    root = os.path.expanduser(root)
    try:
        names = sorted(os.listdir(root))
    except OSError:
        return []
    out = []
    for name in names:
        pdir = os.path.join(root, name)
        if not os.path.isdir(pdir):
            continue
        if any(os.path.exists(os.path.join(pdir, rel)) for rel in
               ("Cookies", os.path.join("Network", "Cookies"), "History")):
            out.append(pdir)
    return out


def _cookie_db(profile_dir):
    for rel in ("Cookies", os.path.join("Network", "Cookies")):
        p = os.path.join(profile_dir, rel)
        if os.path.exists(p):
            return p
    return None


def _evidence():
    return {"cookies": 0, "visits": 0, "last": 0, "sso_cookie": False,
            "sources": {}, "scheme": ""}


def collect_profile(profile_dir, browser, profile_name, errors=None, cookie_db=None):
    """单 profile 的 host 证据：cookie 域名计数 + 历史访问次数/最近时间。"""
    ev = {}
    db = cookie_db or _cookie_db(profile_dir)
    if db:
        rows = _query(db, "SELECT host_key, name, COUNT(*) FROM cookies GROUP BY host_key, name", (), errors)
        for host, name, n in rows:
            host = str(host or "").strip().lower()
            if not host:
                continue
            e = ev.setdefault(host, _evidence())
            e["cookies"] += int(n or 1)
            nm = str(name or "").lower()
            if "sso" in nm or "login" in nm:
                e["sso_cookie"] = True
            src = e["sources"].setdefault((browser, profile_name), [0, 0])
            src[0] += int(n or 1)
    history = os.path.join(profile_dir, "History")
    if os.path.exists(history):
        rows = _query(history, "SELECT url, visit_count, last_visit_time FROM urls "
                                "WHERE url LIKE 'http%' ORDER BY last_visit_time DESC LIMIT 5000", (), errors)
        for url, visits, last in rows:
            try:
                u = urllib.parse.urlparse(str(url or ""))
            except ValueError:
                continue
            host = (u.hostname or "").lower()
            if not host:
                continue
            e = ev.setdefault(host, _evidence())
            e["visits"] += int(visits or 1)
            e["last"] = max(e["last"], int(last or 0))
            if u.scheme in ("http", "https"):
                e["scheme"] = u.scheme
            src = e["sources"].setdefault((browser, profile_name), [0, 0])
            src[1] += int(visits or 1)
    return ev


def score_host(host, ev, now=None):
    """证据 → 分数；None 表示不当作 OA 候选（噪声或太弱）。"""
    if not HOST_RE.match(host) or _noise(host):
        return None
    h = host.lstrip(".")
    score = 0
    if host.startswith("."):
        score -= 12  # 父域 scope 条目（.example.com）通常不是 OA 入口
    if SSO_RE.match(h):
        score += 34
    elif any(k in h for k in ("sso", "login", "auth", "passport", "oauth", "iam", "cas")):
        score += 14
    if len(h.split(".")) >= 3:
        score += 8
    score += min(int(ev.get("cookies") or 0), 20) * 2
    score += min(int(ev.get("visits") or 0), 10) * 2
    if ev.get("sso_cookie"):
        score += 12
    last = int(ev.get("last") or 0)
    if last:
        days = max(0, (int(now or time.time()) - _chrome_epoch_to_sec(last)) // 86400)
        if days <= 7:
            score += 14
        elif days <= 30:
            score += 8
        elif days <= 90:
            score += 3
    return score if score >= 20 else None


def candidates(evidence, limit=8, now=None):
    """host → 证据表 → 排序候选（score 降序）。"""
    out = []
    for host, ev in evidence.items():
        score = score_host(host, ev, now)
        if score is None:
            continue
        h = host.lstrip(".")
        sources = sorted(
            ({"browser": b, "profile": p, "cookies": v[0], "visits": v[1]}
             for (b, p), v in ev.get("sources", {}).items()),
            key=lambda s: (-(s["cookies"] + s["visits"]), s["browser"], s["profile"]))
        last = int(ev.get("last") or 0)
        days = max(0, (int(now or time.time()) - _chrome_epoch_to_sec(last)) // 86400) if last else None
        out.append({
            "url": (ev.get("scheme") or "https") + "://" + h,
            "host": h,
            "score": score,
            "cookies": int(ev.get("cookies") or 0),
            "visits": int(ev.get("visits") or 0),
            "lastDays": days,
            "browser": sources[0]["browser"] if sources else "",
            "profile": sources[0]["profile"] if sources else "",
            "sources": sources[:3],
        })
    out.sort(key=lambda c: (-c["score"], -c["cookies"], -c["visits"], c["host"]))
    return out[:max(1, int(limit or 8))]


def perms_error(errors):
    """错误里出现系统权限拒绝（macOS TCC）→ 前端给出「完全磁盘访问权限」入口。"""
    return any(("Operation not permitted" in e) or ("authorization denied" in e) for e in errors)


def discover(browser=None, limit=8, profile_dir=None):
    """profile_dir：直接扫指定 profile 目录（工作台专用浏览器），不走浏览器安装位置解析。"""
    env_db = os.environ.get("OW_CHROME_COOKIE_DB")
    pdir_only = os.path.expanduser(profile_dir) if profile_dir else ""
    if pdir_only and not os.path.isdir(pdir_only):
        return {"ok": False, "candidates": [], "scanned": [], "errors": [], "perms": False,
                "note": "工作台浏览器数据目录不存在（尚未打开过）：先点「打开工作台浏览器」并登录 OA"}
    if cc is None:
        return {"ok": False, "candidates": [], "scanned": [], "errors": [], "perms": False,
                "note": "当前构建不含浏览器 Cookie 读取层：无法从本机浏览器识别 OA 入口，请手动填写 OA 链接（或使用带本机工具的构建）"}
    browsers = []
    if pdir_only:
        browsers = ["workbench"]
    elif env_db:
        browsers = [cc.browser_name(browser) or "chrome"]
    elif browser:
        browsers = [cc.browser_name(browser) or browser]
    else:
        browsers = [b["id"] for b in cc.available_browsers()]
    evidence = {}
    scanned = []
    errors = []
    for bid in browsers:
        pdirs = []
        if pdir_only:
            pdirs = [pdir_only]
        else:
            if not cc.browser_name(bid) and not env_db:
                errors.append("未知浏览器：" + str(bid))
                continue
            pdirs = [os.path.dirname(os.path.expanduser(env_db))] if env_db else _profile_dirs(bid)
        if not pdirs:
            continue
        total_c = total_v = 0
        for pdir in pdirs:
            ev = collect_profile(pdir, bid, os.path.basename(pdir), errors,
                                 os.path.expanduser(env_db) if env_db else None)
            total_c += sum(e["cookies"] for e in ev.values())
            total_v += sum(e["visits"] for e in ev.values())
            for host, e in ev.items():
                cur = evidence.setdefault(host, _evidence())
                cur["cookies"] += e["cookies"]
                cur["visits"] += e["visits"]
                cur["last"] = max(cur["last"], e["last"])
                cur["sso_cookie"] = cur["sso_cookie"] or e["sso_cookie"]
                if not cur["scheme"]:
                    cur["scheme"] = e["scheme"]
                for key, val in e["sources"].items():
                    tgt = cur["sources"].setdefault(key, [0, 0])
                    tgt[0] += val[0]
                    tgt[1] += val[1]
        scanned.append({"browser": bid, "profiles": len(pdirs), "cookies": total_c, "urls": total_v})
    cands = candidates(evidence, limit)
    note = "" if cands else "未从浏览器历史 / Cookies 找到候选，请手动填写 OA 链接或粘贴 Cookie"
    perms = perms_error(errors)
    if not cands and errors:
        note = ("macOS 拒绝了桥读取浏览器数据：确认「完全磁盘访问权限」已开给 python3.12；"
                "新版 Chrome 还会用系统保护（com.apple.macl）锁住自身数据目录，这种情况请手动粘贴 Cookie。"
                if perms else "读取浏览器数据失败：可手动填写 OA 链接或粘贴 Cookie。")
        note += " 明细：" + "；".join(errors[:2])
    return {"ok": True, "candidates": cands, "scanned": scanned, "errors": errors,
            "perms": perms, "note": note}


def main(argv):
    browser = None
    limit = 8
    profile_dir = None
    i = 1
    while i < len(argv):
        a = argv[i]
        if a == "--browser" and i + 1 < len(argv):
            browser = argv[i + 1]
            i += 2
        elif a == "--limit" and i + 1 < len(argv):
            try:
                limit = max(1, min(20, int(argv[i + 1])))
            except ValueError:
                pass
            i += 2
        elif a == "--profile-dir" and i + 1 < len(argv):
            profile_dir = argv[i + 1]
            i += 2
        else:
            i += 1
    try:
        out = discover(browser, limit, profile_dir)
    except Exception as e:  # noqa: BLE001 单点失败不让桥 500
        out = {"ok": False, "candidates": [], "scanned": [], "errors": [str(e)[:200]],
               "note": "浏览器识别失败：" + str(e)[:200]}
    print(json.dumps(out, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
