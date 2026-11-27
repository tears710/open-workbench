#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Open Workbench · CRD（目标管理）OKR 取数 + 当期财年 S1 述职内容挂载

只读拉取 https://crd.example.com ：
  1. /sso/login/user/info              → 身份（window.USER_INFO）
  2. /api/v3/allPeriods                → 周期表，按 periodType=FY 且 name 含当期 FY 定位年度周期
                                          （阿里财年 4 月起算，OW_OKR_PERIOD 可覆盖，如 FY26）
  3. /api/v3/objective/fullview        → O / KR / 权重 / 对齐 / 审批（唯一可用 OKR 端点）
  4. /api/v3/progress/objective/list   → 各 O 的 CRD 进展记录（timeDim=all）
  5. /api/v3/jobReview/*               → CRD 述职状态

再把本地述职文档（默认 data/review.md）按章节挂载到各 O / KR 上，作为 S1 进展证据。

产物：../data/okr.json（结构化） + ../data/okr.js（window.__OKR__，供 file:// 双击兜底）
安全：不落盘任何 cookie / token 值，只保留业务字段。

用法：python3 tools/fetch/fetch_okr.py [--offline]
      --offline 跳过 CRD 拉取，仅用已有 tools/inbox/okr_raw_cache.json 重建快照（无缓存则报错退出）
"""
import json
import os
import re
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))  # 仓库根（本脚本在 tools/fetch/）
OUT_JSON = os.path.join(ROOT, "data", "okr.json")
OUT_JS = os.path.join(ROOT, "data", "okr.js")
os.makedirs(os.path.dirname(OUT_JSON), exist_ok=True)
RAW_CACHE = os.path.join(ROOT, "tools", "inbox", "okr_raw_cache.json")

CRD = "https://crd.example.com"
MY_OKR_URL = CRD + "/okr/my/owner"
# 述职材料为个人文档：env 可覆盖，默认放 data/（已 gitignore）；缺失时自动降级为纯 CRD OKR 骨架
REVIEW_MD = os.environ.get("OW_REVIEW_MD", os.path.join(ROOT, "data", "review.md"))
REVIEW_HTML = os.environ.get("OW_REVIEW_HTML", os.path.join(ROOT, "data", "review.html"))
REVIEW_SCOPE_MD = os.environ.get("OW_REVIEW_SCOPE_MD", os.path.join(ROOT, "data", "review-scope.md"))

# CRD 前端 bundle 中确认的枚举（app.min.js 6.0.22）
KR_TYPE = {0: "无", 1: "承诺型", 2: "挑战型"}
O_TYPE = {"keynum": "关键结果指标", "business": "业务路径",
          "leadership": "建团队", "culture": "塑文化"}
AUDIT = {"APPROVED": "已通过", "PENDING_ASSESSMENT": "待评估", "NOT_APPROVED": "未通过",
         "NONE": "无审批"}

# 身份字段白名单：CRD 的 window.USER_INFO 是 JS 对象字面量，且内含 tcsAuth 等凭据，
# 因此只按白名单抽取业务字段，并对所有落盘数据再做一次凭据键名剔除。
SAFE_USER_KEYS = ("id", "userId", "_id", "openId", "name", "nickNameCn", "teamId",
                  "language", "env", "empId", "email", "deptName", "deptNo",
                  "jobName", "isManager", "isInWhiteList")
SECRET_KEY_RE = re.compile(
    r"(token|auth|secret|cookie|passwd|password|signature|credential|accesskey|"
    r"access_key|ticket|jwt|session)", re.I)

OFFLINE = "--offline" in sys.argv


def current_fy(now=None):
    """阿里财年 4 月 1 日起算（FY27 = 2026-04 ~ 2027-03）；OW_OKR_PERIOD 可覆盖（如 FY26）。"""
    env = (os.environ.get("OW_OKR_PERIOD") or "").strip().upper()
    if env:
        return env
    t = now or datetime.now()
    return "FY%02d" % ((t.year + 1 if t.month >= 4 else t.year) % 100)


PERIOD = current_fy()


def atomic_write(fp, text):
    tmp = "%s.%d.tmp" % (fp, os.getpid())  # pid 后缀：并发刷新互不覆盖对方半成品
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(text)
    os.replace(tmp, fp)


def stamp():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def js_scalars(blob):
    """从 JS 对象字面量里抽 key: 标量 键值对（不做完整 JS 解析）。"""
    out = {}
    pat = re.compile(r'([A-Za-z_$][\w$]*)\s*:\s*(?:"((?:[^"\\]|\\.)*)"'
                     r"|'((?:[^'\\]|\\.)*)'|(true|false|null)|(-?\d+(?:\.\d+)?))")
    for m in pat.finditer(blob):
        k = m.group(1)
        if k in out:
            continue
        if m.group(2) is not None:
            v = m.group(2)
        elif m.group(3) is not None:
            v = m.group(3)
        elif m.group(4) is not None:
            v = m.group(4) == "true" if m.group(4) != "null" else None
        else:
            v = m.group(5)
            v = float(v) if "." in v else int(v)
        out[k] = v
    return out


def sanitize(obj):
    """递归剔除名字像凭据的键，保证产物可安全落盘 / 上页面。"""
    if isinstance(obj, dict):
        return {k: sanitize(v) for k, v in obj.items() if not SECRET_KEY_RE.search(str(k))}
    if isinstance(obj, list):
        return [sanitize(x) for x in obj]
    return obj


# --------------------------------------------------------------------------
# CRD 只读拉取
# --------------------------------------------------------------------------
def build_session():
    sys.path.insert(0, HERE)
    from sa_cookies import cookie_store  # noqa: E402  按登录用户的 Cookie 来源取（无 profile 时同旧 ChromeCookies）
    ck = cookie_store().cookie_header(CRD)
    return {
        "Cookie": ck,
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
        "Accept": "application/json, text/plain, */*",
        "Referer": MY_OKR_URL,
        "X-Requested-With": "XMLHttpRequest",
    }


CTX = ssl._create_unverified_context()


class _SafeRedirect(urllib.request.HTTPRedirectHandler):
    """跟随站内跳转（/sso/login/user/info → /aps-o → /okr/my/owner 三跳后才有 USER_INFO），
    但拦下 login.example.com：那是会话失效信号，跟随后只会拿到 SSO 登录壳页。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D102
        if "login.example.com" in (newurl or ""):
            return None
        return super().redirect_request(req, fp, code, msg, headers, newurl)


OPENER = urllib.request.build_opener(
    _SafeRedirect, urllib.request.HTTPSHandler(context=CTX))
SESSION_EXPIRED = "CRD 会话失效（302 → login.example.com）：用浏览器访问一次 CRD 即续期后重跑"


def http(hdrs, path, params=None, method="GET", tries=3, timeout=25):
    """返回 (ok, payload_or_note)。NOT_LOGIN / 网络抖动自动重试。"""
    if not path.startswith("/"):
        path = "/api/v3/" + path
    url = CRD + path
    if params:
        url += ("&" if "?" in path else "?") + urllib.parse.urlencode(params)
    last = ""
    for i in range(tries):
        req = urllib.request.Request(url, headers=hdrs, method=method)
        try:
            with OPENER.open(req, timeout=timeout) as r:
                raw = r.read()
                ct = r.headers.get("Content-Type", "")
                if "json" not in ct:
                    body = raw.decode("utf-8", "ignore")
                    if "ssoConfig" in body or "sso-civil" in body:
                        last = SESSION_EXPIRED
                        time.sleep(1.0)
                        continue
                    return True, {"__html__": body}
                obj = json.loads(raw)
                if isinstance(obj, dict) and obj.get("errorCode") == "NOT_LOGIN":
                    last = SESSION_EXPIRED
                    time.sleep(1.2)
                    continue
                return True, obj
        except urllib.error.HTTPError as e:
            loc = e.headers.get("Location", "") if e.headers else ""
            if e.code in (301, 302, 303, 307, 308) and "login.example.com" in loc:
                last = SESSION_EXPIRED
                time.sleep(1.0)
                continue
            body = e.read()[:200].decode("utf-8", "ignore")
            last = f"HTTP {e.code} {body[:120]}"
            if e.code >= 500:
                time.sleep(1.2)
                continue
            return False, last
        except Exception as e:  # noqa: BLE001
            last = f"{type(e).__name__}: {str(e)[:120]}"
            time.sleep(1.2)
    return False, last


def unwrap(obj):
    """CRD 返回体：{success, result|content|data}"""
    if not isinstance(obj, dict):
        return obj
    for k in ("result", "content", "data"):
        if k in obj and obj[k] is not None:
            return obj[k]
    return obj


def fetch_crd():
    hdrs = build_session()
    raw = {"fetchedAt": stamp(), "errors": {}}

    # 1) 身份
    ok, r = http(hdrs, "/sso/login/user/info")
    uid = None
    if ok and isinstance(r, dict) and "__html__" in r:
        m = re.search(r"window\.USER_INFO\s*=\s*(\{.*?\});", r["__html__"], re.S)
        if m:
            scalars = js_scalars(m.group(1))
            ui = {k: v for k, v in scalars.items() if k in SAFE_USER_KEYS}
            raw["userInfo"] = ui
            uid = ui.get("id") or ui.get("userId") or ui.get("_id")
            if not uid:
                raw["errors"]["userInfo"] = "USER_INFO 白名单字段中无 id"
        else:
            raw["errors"]["userInfo"] = "页面内未找到 window.USER_INFO"
    elif not ok:
        raw["errors"]["userInfo"] = r
    if not uid:
        raise SystemExit("[x] 无法取得 CRD userId：" + str(raw["errors"].get("userInfo")))

    # 2) 周期：allPeriods 把周期分散在 currentPeriods / historyPeriods /
    #    historyGroupedPeriods[].periodList 三处，递归收全并按 _id 去重
    ok, r = http(hdrs, "allPeriods")
    periods, seen = [], set()
    pcount = {}
    if ok:
        pr = unwrap(r)
        if isinstance(pr, dict):
            pcount = pr.get("periodsObjectiveCount") or {}
            raw["preferPeriodIds"] = pr.get("preferPeriodIds") or []

        def walk(o):
            if isinstance(o, dict):
                if o.get("_id") and o.get("periodType"):
                    if o["_id"] not in seen:
                        seen.add(o["_id"])
                        periods.append(o)
                else:
                    for v in o.values():
                        walk(v)
            elif isinstance(o, list):
                for v in o:
                    walk(v)

        walk(pr if isinstance(pr, (dict, list)) else [])
    else:
        raw["errors"]["allPeriods"] = r
    raw["periods"] = periods
    raw["periodsObjectiveCount"] = pcount

    fy = None
    for p in periods:
        nm = str(p.get("name") or p.get("bizName") or "")
        if p.get("periodType") == "FY" and nm.strip().upper() == PERIOD:
            fy = p
            break
    if not fy:  # 兜底：periodType=FY 且名称含当期 FY
        for p in periods:
            nm = str(p.get("name") or p.get("bizName") or "")
            if p.get("periodType") == "FY" and PERIOD in nm:
                fy = p
                break
    if not fy:
        raise SystemExit("[x] 未在 allPeriods 中定位到 %s 年度周期（共 %d 个周期）；"
                         "可用 OW_OKR_PERIOD 指定，如 OW_OKR_PERIOD=FY26" % (PERIOD, len(periods)))
    pid = fy.get("_id") or fy.get("id")
    raw["periodFY"] = fy
    raw["periodFYS1"] = next(
        (p for p in periods
         if p.get("periodType") == "FY_S1" and PERIOD in str(p.get("name") or "")), None)

    # 3) fullview（唯一可用 OKR 端点）
    ok, r = http(hdrs, "objective/fullview", {"userId": uid, "periodId": pid})
    if not ok:
        raise SystemExit("[x] objective/fullview 失败：" + str(r))
    raw["fullview"] = unwrap(r)

    # 4) 各 O 的 CRD 进展
    prog = {}
    for o in (raw["fullview"].get("objectives") or []):
        oid = o.get("_id") or o.get("objectiveId")
        ok2, r2 = http(hdrs, "progress/objective/list",
                       {"objectiveId": oid, "timeDim": "all"}, tries=2)
        if ok2:
            v = unwrap(r2)
            prog[oid] = v if isinstance(v, list) else (v.get("list") or [])
        else:
            prog[oid] = []
            raw["errors"]["progress:" + str(oid)] = r2
    raw["progress"] = prog

    # 5) CRD 述职状态
    review = {}
    for ep, params in (("jobReview/currentPeriodReview", {}),
                       ("jobReview/queryReviewPeriodList", {}),
                       ("jobReview/queryReviewList", {})):
        ok3, r3 = http(hdrs, ep, params or None, tries=2)
        review[ep.split("/")[-1]] = unwrap(r3) if ok3 else {"__error__": r3}
    raw["review"] = review
    return sanitize(raw)


# --------------------------------------------------------------------------
# 述职文档解析 → 章节树（含正文，供页面内抽屉直接渲染）
# --------------------------------------------------------------------------
HEAD_RE = re.compile(r"^(#{1,6})\s+(.*?)\s*$")
# 述职正文里大量子标题不是 markdown heading，而是独占一行的加粗伪标题，
# 形如 **（3）重大客户突破破局、进展**。挂载映射按这类标题定位，必须一并索引。
SUB_RE = re.compile(r"^\*\*（[0-9０-９一二三四五六七八九十]+）[^*]*\*\*[：:]?$")


def parse_review(path):
    with open(path, encoding="utf-8") as f:
        lines = f.read().split("\n")
    heads = []
    for i, ln in enumerate(lines, 1):
        m = HEAD_RE.match(ln)
        if m:
            heads.append({"line": i, "level": len(m.group(1)), "title": m.group(2).strip()})
    for n, h in enumerate(heads):
        start = h["line"]
        end = heads[n + 1]["line"] - 1 if n + 1 < len(heads) else len(lines)
        h["end"] = end
        h["text"] = "\n".join(lines[start:end]).strip()
        # 祖先路径
        chain, lv = [], h["level"]
        for p in reversed(heads[:n]):
            if p["level"] < lv:
                chain.append(p["title"])
                lv = p["level"]
            if lv <= 1:
                break
        h["path"] = " / ".join(reversed(chain)) if chain else ""
        h["sub"] = False
        h["parent"] = None
    # 加粗伪标题：挂在最近的真实 heading 下，区间到同级下一个伪标题或父章节末尾为止。
    # 父章节自身的 text 仍覆盖全部子块，两者是包含关系，不互相截断。
    subs = []
    for h in heads:
        kids = [{"line": i, "title": lines[i - 1].strip().strip("*").strip()}
                for i in range(h["line"] + 1, h["end"] + 1) if SUB_RE.match(lines[i - 1])]
        for j, k in enumerate(kids):
            kend = (kids[j + 1]["line"] - 1) if j + 1 < len(kids) else h["end"]
            subs.append({
                "line": k["line"], "end": kend, "level": h["level"] + 1,
                "title": k["title"], "sub": True, "parent": h["title"],
                "path": (h["path"] + " / " if h["path"] else "") + h["title"],
                "text": "\n".join(lines[k["line"] - 1:kend]).strip(),
            })
    sections = sorted(heads + subs, key=lambda x: x["line"])
    st = os.stat(path)
    return {
        "title": (heads[0]["title"] if heads else os.path.basename(path)),
        "path": path,
        "lines": len(lines),
        "chars": sum(len(x) + 1 for x in lines),
        "mtime": datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d %H:%M"),
        "headCount": len(heads),
        "subCount": len(subs),
        "sections": sections,
    }


def find_sec(doc, key):
    """按标题定位章节：先精确同名，再子串唯一命中；多命中/零命中返回 None（不猜）。"""
    secs = doc["sections"]
    exact = [s for s in secs if s["title"] == key]
    if len(exact) == 1:
        return exact[0]
    hit = [s for s in secs if key in s["title"]]
    return hit[0] if len(hit) == 1 else None


# --------------------------------------------------------------------------
# 挂载映射：述职章节 → O / KR（个人述职内容，外置 tools/okr_mount.json）
# --------------------------------------------------------------------------
MOUNT_FILE = os.environ.get("OW_OKR_MOUNT", os.path.join(os.path.dirname(HERE), "okr_mount.json"))


def load_mount_map():
    """读个人挂载映射 {"mount": {"1": [条目]}, "secOwner": {章节: [O]}}；
    缺失/损坏时返回空映射——OKR 骨架照常生成，仅无述职挂载。
    个人内容放 tools/okr_mount.json（不入仓库），模板见 okr_mount.json.example。"""
    try:
        with open(MOUNT_FILE, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return {}, {}
    mount = {}
    for k, v in (data.get("mount") or {}).items():
        try:
            mount[int(k)] = v
        except (TypeError, ValueError):
            continue
    return mount, data.get("secOwner") or {}


MOUNT, SEC_OWNER = load_mount_map()


def build_mount(doc):
    """把 MOUNT 的 sec 关键字解析成真实章节（含行号与正文），并生成反向索引。"""
    out, sec_index = [], {}
    if not doc:  # 未配置述职文档：无大纲可建，仅保留 CRD 骨架
        return out, list(sec_index.values())
    for s in doc["sections"]:
        sec_index[s["title"]] = {
            "id": "sec-%d" % s["line"], "title": s["title"], "level": s["level"],
            "path": s["path"], "line": s["line"], "end": s["end"],
            "sub": bool(s.get("sub")), "parent": s.get("parent"),
            "chars": len(s["text"]), "text": s["text"],
            "okr": SEC_OWNER.get(s["title"], []),
        }
    for oi, items in MOUNT.items():
        for it in items:
            key = it.get("sec") or ""
            s = find_sec(doc, key) if key else None
            rec = {
                "o": "O%d" % oi,
                "kr": ("KR%d" % it["kr"]) if it.get("kr") else None,
                "verdict": it["verdict"],
                "claim": it["claim"],
                "nums": it["nums"],
                "gap": it["gap"],
                "sec": None,
            }
            if s:
                sid = "sec-%d" % s["line"]
                rec["sec"] = {"id": sid, "title": s["title"], "path": s["path"],
                              "line": s["line"], "end": s["end"],
                              "sub": bool(s.get("sub")), "parent": s.get("parent")}
                own = sec_index[s["title"]]["okr"]
                sec_index[s["title"]]["okr"] = sorted(set(own) | {"O%d" % oi})
                # 伪标题的归属同时上浮到父章节，保证大纲上父级也标得出 O
                par = s.get("parent")
                if s.get("sub") and par in sec_index:
                    sec_index[par]["okr"] = sorted(
                        set(sec_index[par]["okr"]) | {"O%d" % oi})
            elif key:
                rec["secMissing"] = key
            out.append(rec)
    return out, list(sec_index.values())


# --------------------------------------------------------------------------
# 组装
# --------------------------------------------------------------------------
def build(raw, doc):
    fv = raw["fullview"]
    ex = (fv.get("auditInfo") or {}).get("okrExecutor") or fv.get("executor") or raw.get("userInfo") or {}
    per = (fv.get("auditInfo") or {}).get("period") or {}
    audit = fv.get("auditInfo") or {}

    objs = []
    for i, o in enumerate(fv.get("objectives") or [], 1):
        tname = o.get("objectiveTypeName") or ""
        # CRD 自己给的 label 优先（business 在接口里是"做业务"，bundle 里的"业务路径"是筛选器文案）
        tlabel = ((o.get("objectiveType") or {}).get("label")
                  or O_TYPE.get(tname) or tname or "未分类")
        krs = []
        for j, k in enumerate(o.get("keyResults") or [], 1):
            ind = k.get("krNumIndex") or {}
            has_ind = bool(ind.get("krId") or ind.get("targetValue"))
            # KR 自带 target/unit 恒为"完成度 100%"；真正的数值目标在 krNumIndex（如 7.4 亿 / 23 %）
            if has_ind and ind.get("targetValue") is not None:
                tgt = "%s %s" % (ind.get("targetValue"), ind.get("unit") or "")
            else:
                tgt = "完成度 %s%s" % (k.get("target"), k.get("unit") or "%")
            krs.append({
                "idx": "KR%d" % j,
                "id": k.get("_id"),
                "title": (k.get("title") or "").strip(),
                "weight": k.get("weight"),
                "type": k.get("type"),
                "typeLabel": KR_TYPE.get(k.get("type"), "未知"),
                "target": k.get("target"),
                "unit": k.get("unit"),
                "targetLabel": tgt.strip(),
                "start": k.get("start"),
                "progress": k.get("progress"),
                "status": k.get("status"),
                "hasIndices": bool(k.get("hasIndices")),
                "indicator": ({"targetValue": ind.get("targetValue"), "unit": ind.get("unit"),
                               "type": ind.get("type"), "currentValue": ind.get("currentValue"),
                               "krId": ind.get("krId")} if has_ind else None),
            })
        oid = o.get("_id") or o.get("objectiveId")
        prog = raw.get("progress", {}).get(oid) or []
        otitle = (o.get("title") or "").strip()
        objs.append({
            "idx": "O%d" % i,
            "id": oid,
            "type": o.get("type"),
            "typeName": tname,
            "typeLabel": tlabel,
            "weight": o.get("weight"),
            "status": o.get("status"),
            "title": otitle,
            "displayTitle": otitle or tlabel,
            "titleMissing": not otitle,
            "desc": (o.get("oDescription") or "").strip(),
            "progress": o.get("progress"),
            "hasValidOkr": fv.get("hasValidOkr"),
            "teams": [t.get("name") for t in (o.get("teams") or []) if t.get("name")],
            "teamOpenIds": [t.get("openId") for t in (o.get("teams") or []) if t.get("openId")],
            "upAlign": [{"name": u.get("name"), "openId": u.get("openId"),
                         "dept": u.get("deptShortName")} for u in (o.get("upAlignUsers") or [])],
            "downAlignCount": o.get("downAlignCount") or 0,
            "desensitized": bool((o.get("desensitizes") or {}).get("title")),
            "krCount": len(krs),
            "keyResults": krs,
            "progressRecords": prog if isinstance(prog, list) else [],
            "period": {"name": (o.get("period") or {}).get("name"),
                       "start": (o.get("period") or {}).get("startDate"),
                       "end": (o.get("period") or {}).get("endDate")},
        })

    mount, sections = build_mount(doc)

    # 各周期 OKR 覆盖情况（解释为何骨架用当期财年年度周期）
    per_summary = []
    for p in raw.get("periods") or []:
        if not isinstance(p, dict):
            continue
        nm = str(p.get("name") or "")
        if not nm.startswith(PERIOD) and PERIOD not in str(p.get("bizName") or ""):
            continue
        per_summary.append({"id": p.get("_id") or p.get("id"), "name": nm,
                            "periodType": p.get("periodType"),
                            "duration": p.get("duration")})
    per_summary.sort(key=lambda x: (x["periodType"] or "", x["name"]))

    review = raw.get("review") or {}
    cur = review.get("currentPeriodReview") or {}
    crd_review_status = (cur.get("status") if isinstance(cur, dict) else None) or "NONE"

    return {
        "generatedAt": stamp(),
        "mode": "offline-cache" if OFFLINE else "live",
        "source": {"system": "CRD · 目标管理", "base": CRD, "myOkrUrl": MY_OKR_URL,
                   "api": ["GET /api/v3/objective/fullview", "GET /api/v3/allPeriods",
                           "GET /api/v3/progress/objective/list", "GET /api/v3/jobReview/*"],
                   "note": "浏览器受 CORS 与登录态限制无法直调内网，live 数据由本地后台代理执行本脚本取得"},
        "errors": raw.get("errors") or {},
        "user": {"userId": ex.get("_id") or ex.get("id"), "openId": ex.get("openId"),
                 "name": ex.get("name"), "nick": ex.get("nickname"),
                 "username": ex.get("username"), "email": ex.get("email"),
                 "dept": ex.get("deptName"), "deptNo": ex.get("deptNo"),
                 "deptShort": ex.get("deptShortName"), "bu": ex.get("buName"),
                 "job": ex.get("jobName"), "isManager": ex.get("isManager"),
                 "avatarUrl": ex.get("avatarUrl"), "photoUrl": ex.get("personalPhotoUrl")},
        "period": {"id": per.get("_id"), "name": per.get("name") or per.get("bizName"),
                   "periodType": per.get("periodType"), "duration": per.get("duration"),
                   "start": per.get("startDate"), "end": per.get("endDate")},
        "periodsFY": per_summary,
        "audit": {"status": audit.get("auditStatus"),
                  "statusLabel": AUDIT.get(audit.get("auditStatus"), audit.get("auditStatus")),
                  "gmtCreate": audit.get("gmtCreate"), "gmtAudit": audit.get("gmtAudit"),
                  "deadline": audit.get("deadline"), "isAutoPass": audit.get("isAutoPass"),
                  "auditFree": audit.get("auditFree"), "auditId": audit.get("auditId")},
        "hasValidOkr": fv.get("hasValidOkr"),
        "hiddenObjectiveCount": fv.get("hiddenObjectiveCount") or 0,
        "totals": {
            "oCount": len(objs),
            "krCount": sum(o["krCount"] for o in objs),
            "weightByO": {o["idx"]: o["weight"] for o in objs},
            "oWithoutKr": [o["idx"] for o in objs if o["krCount"] == 0],
            "crdProgressCount": sum(len(o["progressRecords"]) for o in objs),
            "crdReviewStatus": crd_review_status,
            "mountCount": len(mount),
            "verdicts": {},
        },
        "objectives": objs,
        "review": {
            "crdStatus": crd_review_status,
            "crdStatusLabel": {"NONE": "CRD 内未发起述职", "DRAFT": "草稿",
                               "SUBMITTED": "已提交"}.get(crd_review_status, crd_review_status),
            "note": ("CRD 的 jobReview 与 progress 均为空，S1 进展证据由本地述职材料挂载" if doc
                     else "未配置本地述职文档（默认 data/review.md，可用 OW_REVIEW_MD 指定），仅输出 CRD OKR 骨架"),
        },
        "mount": {
            "doc": ({"title": doc["title"], "path": doc["path"], "lines": doc["lines"],
                     "chars": doc["chars"], "mtime": doc["mtime"],
                     "headCount": doc["headCount"], "subCount": doc["subCount"]} if doc else None),
            "assets": [
                {"label": "述职正文（Markdown）", "kind": "md",
                 "path": (doc["path"] if doc else REVIEW_MD),
                 "exists": bool(doc)},
                {"label": "述职交付物（HTML）", "kind": "html", "path": REVIEW_HTML,
                 "exists": os.path.exists(REVIEW_HTML)},
                {"label": "客户范围与 GAAP 对照", "kind": "md", "path": REVIEW_SCOPE_MD,
                 "exists": os.path.exists(REVIEW_SCOPE_MD)},
            ],
            "evidence": mount,
            "sections": sections,
        },
    }


def main():
    if os.path.exists(REVIEW_MD):
        print("[1/4] 解析述职文档 ...")
        doc = parse_review(REVIEW_MD)
        print("      %s · %d 行 · %d 章节 + %d 个加粗子标题"
              % (doc["title"], doc["lines"], doc["headCount"], doc["subCount"]))
    else:
        print("[1/4] 未找到述职文档（%s），降级为纯 CRD OKR 骨架；可用 OW_REVIEW_MD 指定" % REVIEW_MD)
        doc = None

    if OFFLINE:
        if not os.path.exists(RAW_CACHE):
            raise SystemExit("[x] --offline 需要已有 %s" % RAW_CACHE)
        raw = sanitize(json.load(open(RAW_CACHE, encoding="utf-8")))
        print("[2/4] 使用 CRD 缓存 %s（%s）" % (RAW_CACHE, raw.get("fetchedAt")))
    else:
        print("[2/4] 拉取 CRD（只读，不落任何凭据）...")
        raw = fetch_crd()
        atomic_write(RAW_CACHE, json.dumps(raw, ensure_ascii=False))
        ai = raw["fullview"].get("auditInfo") or {}
        ex = ai.get("okrExecutor") or {}
        pd = ai.get("period") or {}
        cr = raw["review"].get("currentPeriodReview")
        print("      身份=%s(%s) 周期=%s O=%d 进展=%d 条 述职=%s" % (
            ex.get("name"), ex.get("openId"), pd.get("name"),
            len(raw["fullview"].get("objectives") or []),
            sum(len(v) for v in raw["progress"].values() if isinstance(v, list)),
            cr.get("status") if isinstance(cr, dict) else "?"))

    print("[3/4] 组装 + 挂载 ...")
    data = build(raw, doc)
    t = data["totals"]
    for e in data["mount"]["evidence"]:
        t["verdicts"][e["verdict"]] = t["verdicts"].get(e["verdict"], 0) + 1
    print("      %d O / %d KR / 权重 %s；挂载证据 %d 条；CRD 进展 %d 条；CRD 述职 %s"
          % (t["oCount"], t["krCount"],
             " ".join("%s=%s" % (k, v) for k, v in t["weightByO"].items()),
             t["mountCount"], t["crdProgressCount"], t["crdReviewStatus"]))
    if data["errors"]:
        for k, v in data["errors"].items():
            print("      ! %s → %s" % (k, str(v)[:100]))
    miss = [e["secMissing"] for e in data["mount"]["evidence"] if e.get("secMissing")]
    if miss:
        print("      ! 章节未唯一命中（%d 条）：%s" % (len(miss), "；".join(miss)))
    gaps = [e for e in data["mount"]["evidence"] if e.get("gap")]
    secs = data["mount"]["sections"]
    tops = [s for s in secs if not s.get("sub")]
    print("      口径缺口 %d 条；章节内嵌 %d 个（%d 章节 + %d 子标题，%.1f KB 正文）"
          % (len(gaps), len(secs), len(tops), len(secs) - len(tops),
             sum(len(s.get("text") or "") for s in tops) / 1024))

    print("[4/4] 写快照 ...")
    atomic_write(OUT_JSON, json.dumps(data, ensure_ascii=False, indent=1))
    js = ("// Open Workbench · OKR 快照（由 tools/fetch/fetch_okr.py 生成；数据源 CRD 目标管理 + 本地述职材料，无凭据）\n"
          "window.__OKR__ = " + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + ";")
    atomic_write(OUT_JS, js + "\n")
    print("      %s (%.1f KB)" % (OUT_JSON, os.path.getsize(OUT_JSON) / 1024))
    print("      %s (%.1f KB)" % (OUT_JS, os.path.getsize(OUT_JS) / 1024))


if __name__ == "__main__":
    main()
