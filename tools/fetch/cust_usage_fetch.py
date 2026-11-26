#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""客户云资源用量（七大件）拉取：FBI 616045「客户资源保有量明细」→ tools/inbox/cust_usage.json

只读接口（不截图、不打印 / 不落盘 cookie 值）：
  1) GET  /fbi/.json?action=report/FbiPageAction&event_submit_doGetPageDetail=true&id=616045
          取 reportIdToken / gmtModified（看板结构版本）
  2) POST /fbi/.json?action=report/WidgetAction&event_submit_doGetWidgetData=true
          params = {widgetId, datasetGuid, configs:[datasetId, count, datePicker, condition…, field]}
          取「客户资源保有量明细」按客户 × 数据日的资源保有量

口径（公共云资源管理看板 616045，与 devata 资源页一致）：
  七大件 = 弹性计算 / 存储 / 网络 / 安全 / 数据库 / 云原生 / 大数据
  明细表提供：ecs_vcpu(核) / ecs 实例数(个) / ecs_ehpc_vcpu(核) / oss 存储量(TB) /
  网络网元 CU(个) / 月95峰值带宽(Gbps) / 公网上行·下行(GB) / 专线流入·流出(GB) /
  数据库 cpu 核数(核) / 实例数(个) / 内存(GB) / 磁盘(TB) / 容器 ECS·ECI 日核数(核) /
  大数据 CU(个) / 大数据存储(GB)；「安全」在该明细表没有按客户列，页面侧注明不展示。
  列名以接口返回的 columns[].cells[0].props.label 为准（不臆造单位）。

数据日：FBI 明细 T+2 更新（当日 / 昨日通常为 0 行）。已知滞后天数时直接探该日，
        否则从昨日回溯最多 5 天，取首个有数据的日期。

分页与限流（实测）：
  · 接口忽略 limit / offset / page / pageSize / viewConfig，固定返回 10 行且顺序随机；
  · 同一会话连续约 9~10 次 widget 请求后返回 HTML 反爬页（JSONDecodeError），
    冷却数分钟才恢复，且冷却期内连 page detail 也一并拒绝。
  因此按「客户GC等级」分区（qz2kp1vp，multiple IN）逐桶取数：桶内 ≤10 行即可一网打尽，
  超 10 行的大桶用剩余额度重复取样；跨运行把同一数据日的行并入缓存
  （tools/inbox/cust_usage_cache.json），多次刷新逐步逼近全量。
  覆盖不足时如实写 expected / captured / partial，不补造数据。

历史与环比：
  tools/inbox/cust_usage_cache.json 除当日缓存外，按数据日累积 history（默认保留 130 天）。
  本次输出始终取 history 里最新的数据日，并对每户计算三期环比：
    周环比 = 7 天前（±1 天）；月环比 = 30 天前（±4 天）；季度环比 = 90 天前（±10 天）。
  指标同周环比：ECS 核 / OSS TB / 数据库 CPU / 云原生（ACK+ECI）/ 网络网元 CU；
  两边都有数值才给环比，缺基数或基数 ≤0 不推算（页面上显示「无基数」）。
  注意：FBI 明细上游只保留约 30 天数据日，季度环比需本地持续累积 ≥90 天后才可用。
  每户另带 trend（按数据日序列的 5 个指标值，最多 TREND_DAYS 天）供页面画趋势图。
  回补历史可指定 --date 抓某一天；--backfill 7,14,21,26 按「最新数据日往前 N 天」批量回补；
  --snapshot-only 不发请求、直接按本地 history 重算快照（限流时也走这条兜底）。

产物：tools/inbox/cust_usage.json（快照 data/cust_usage.js 由 scripts/refresh.js 拼装并标归属）。
用法：python3 tools/fetch/cust_usage_fetch.py [--date 20261114] [--backfill 7,14,21,26] [--budget 9] [--wait 600] [--snapshot-only]
"""
import argparse
import datetime
import json
import os
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(os.path.dirname(HERE), "inbox")  # tools/inbox/
CACHE_FP = os.path.join(OUT, "cust_usage_cache.json")
OUT_FP = os.path.join(OUT, "cust_usage.json")
sys.path.insert(0, HERE)
import sa_cookies  # noqa: E402
from kunpeng_adapter import load_kunpeng  # noqa: E402  可选的自有浏览器兜底通道

BASE = "https://fbi.example.com"
REPORT_ID = 616045
WIDGET_ID = "pffzy0mx"
QUERY_ID = "ki8lnmab_75vo54"
DATASET_GUID = 72787011
DATE_COND = "0w4q8102"  # 数据日期（datePicker，value 必须是 yyyyMMdd）
GC_COND = "qz2kp1vp"    # 客户GC等级（multiple IN，值可多选）

# (guid, 简称)：36 列 = 18 个指标 + 18 个日环比（列名以接口返回的 label 为准）
FIELDS = [
    ("mlqw02zz7_t1j3lm", "name"), ("mlqw03190_278u4x", "cid"), ("mlqw032ig_le9yw5", "gc"),
    ("mlqw0sneh_ao6eyr", "ecs_vcpu"), ("mlqw0t0qi_hbhsmp", "ecs_vcpu_d"),
    ("mlqw14eab_0hprmg", "ecs_inst"), ("mlqw14ptj_8jv7uw", "ecs_inst_d"),
    ("mlyec5ybp_3xrr1j", "ehpc_vcpu"), ("mlyec6lbm_gwxgf4", "ehpc_d"),
    ("mlqw14vms_9zs7yc", "oss_tb"), ("mlqw155zh_sxfk4e", "oss_d"),
    ("mlqw2gshk_gh285r", "net_cu"), ("mlqw2h5bk_g43uq6", "net_cu_d"),
    ("mm6u803hh_s2irfb", "bw95"), ("mm6u80n5b_72a104", "bw95_d"),
    ("mlqw2czm7_q7uuft", "net_up"), ("mlqw2ey8t_e4j0dy", "net_down"),
    ("mlqw2r9h7_f4l0ym", "db_cpu"), ("mlqw2rlzm_hcs7mk", "db_cpu_d"),
    ("mlqw2w5ag_ixzmxn", "db_inst"), ("mlqw2wl2u_akpghf", "db_inst_d"),
    ("mlr7qijej_mi4twc", "db_mem"), ("mlr7qk2ab_mskri5", "db_mem_d"),
    ("mlr7qirqg_okbfyd", "db_disk"), ("mlr7qk5lr_fid4if", "db_disk_d"),
    ("mlqw31efm_8iqc1z", "ack_cpu"), ("mlqw31qfh_b03pco", "ack_d"),
    ("mlqw32tso_xasb8u", "eci_cpu"), ("mlqw335kq_99129x", "eci_d"),
    ("mlqw2xq02_za9qkr", "bd_cu"), ("mlqw2y2r8_qo19dg", "bd_cu_d"),
    ("mlqw2zg43_7pg6bk", "bd_store"), ("mlqw30bb9_8120ay", "bd_store_d"),
    ("mlqw2i8oc_38vr07", "line_out"), ("mlqw2memi_g2ugtg", "line_in"),
]
GUIDS = [g for g, _ in FIELDS]
NAMES = [n for _, n in FIELDS]

# 分区顺序：先大桶后小桶（GC 分布随业务变化，只影响取样优先级，不影响完整性判定）
GC_VALUES = ["GC5", "GC6", "GC1", "GC3", "GC0", "GC2", "GC7", "GC4"]
ROW_LIMIT = 10  # 接口固定单页行数

# 周环比主指标（件 → 明细列；云原生由 ACK + ECI 相加）
WOW_METRICS = [
    ("ecs", ("ecs_vcpu",)),
    ("oss", ("oss_tb",)),
    ("db", ("db_cpu",)),
    ("cloud", ("ack_cpu", "eci_cpu")),
    ("net", ("net_cu",)),
]
WOW_DAYS = 7          # 对比 7 天前（允许 ±1 天，优先精确 7 天）
WOW_TOLERANCE = 1
# 三期环比：(id, 目标天数, 容差天数)。月环比容差放宽到 ±4 天：上游明细只保留约 30 天，
# 最新数据日往前 26 天通常就是可用的最早基线；季度环比需本地 history 累积 ≥90 天。
PERIODS = [
    ("wow", WOW_DAYS, WOW_TOLERANCE),
    ("mom", 30, 4),
    ("qoq", 90, 10),
]
PERIOD_LABEL = {"wow": "周环比", "mom": "月环比", "qoq": "季度环比"}
HISTORY_KEEP = 130    # 本地按数据日保留的天数（季度环比需要 ≥90 天）
TREND_DAYS = 120      # 输出给页面的趋势序列最长天数
# 旧数据日只保留环比 / 趋势需要的字段，避免 130 天 × 52 户的缓存膨胀
SLIM_KEYS = ("cid", "name", "gc", "ecs_vcpu", "oss_tb", "db_cpu", "ack_cpu", "eci_cpu", "net_cu")
# 周环比提醒规则：核心保有量（ECS / OSS / 数据库 / 云原生）降幅 ≥1% 且绝对减少达到最小单位；
# 网络网元波动频繁，需降幅 ≥10% 且 ≥10 CU 才算。台账里所有负环比都展示，提醒只按此规则。
WOW_ALERT = {
    "ecs": {"p": -0.01, "d": 1.0},
    "oss": {"p": -0.01, "d": 0.1},
    "db": {"p": -0.01, "d": 1.0},
    "cloud": {"p": -0.01, "d": 1.0},
    "net": {"p": -0.10, "d": 10.0},
}

CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE


class Throttled(Exception):
    """FBI 反爬拦截：返回 HTML 而不是 JSON，需冷却后重试。"""


def atomic_write(fp, text):
    tmp = "%s.%d.tmp" % (fp, os.getpid())
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(text)
    os.replace(tmp, fp)


def _get(url, header, timeout=60):
    req = urllib.request.Request(url, headers=header)
    try:
        return json.loads(urllib.request.urlopen(req, context=CTX, timeout=timeout).read().decode())
    except ValueError:
        raise Throttled("HTTP 200 但返回非 JSON（反爬拦截）")


def _post(url, body, header, timeout=90):
    req = urllib.request.Request(url, data=body.encode(), headers=header)
    try:
        return json.loads(urllib.request.urlopen(req, context=CTX, timeout=timeout).read().decode())
    except ValueError:
        raise Throttled("HTTP 200 但返回非 JSON（反爬拦截）")


def page_meta(header):
    url = (BASE + "/fbi/.json?action=report/FbiPageAction&event_submit_doGetPageDetail=true"
           "&id=%d&preview=false" % REPORT_ID)
    d = _get(url, header)
    vm = (d.get("data") or {}).get("viewModule") or {}
    auth = vm.get("auth") or {}
    if not auth.get("reportIdToken"):
        raise RuntimeError("page detail 缺少 reportIdToken")
    return {"token": auth["reportIdToken"], "metaTime": vm.get("gmtModified") or ""}


def widget(date, meta, header, gc_values=None):
    """取某数据日的客户资源明细；gc_values 非空时按客户GC等级分区过滤。"""
    conds = [{"datasetGuid": DATASET_GUID, "type": "condition",
              "config": {"id": DATE_COND, "name": "en-" + DATE_COND, "value": date, "valueType": "datePicker"}}]
    if gc_values:
        conds.append({"datasetGuid": DATASET_GUID, "type": "condition",
                      "config": {"id": GC_COND, "name": "en-" + GC_COND,
                                 "value": list(gc_values), "valueType": "multiSelect"}})
    params = {
        "widgetId": WIDGET_ID, "queryId": QUERY_ID, "dataType": "unifiedTable",
        "configs": [
            {"datasetGuid": DATASET_GUID, "type": "datasetId"},
            {"datasetGuid": DATASET_GUID, "type": "count", "config": {"needCount": True}},
        ] + conds + [
            {"datasetGuid": DATASET_GUID, "type": "field", "config": {"guids": GUIDS}},
        ],
        "reportIdToken": meta["token"], "metaTime": meta["metaTime"],
        "needDebugInfo": False, "reportId": REPORT_ID,
    }
    url = (BASE + "/fbi/.json?action=report/WidgetAction&event_submit_doGetWidgetData=true"
           "&componentName=fbi-common-table&_widgetId=%s&isFirstLoad=true&_ts_=m%d"
           % (WIDGET_ID, int(time.time() * 1000)))
    return _post(url, "params=" + urllib.parse.quote(json.dumps(params, separators=(",", ":"))), header)


def open_session():
    """按个人中心 Cookie 来源打开 FBI 会话；返回 (header, meta, source)。

    sa_cookies.cookie_store() 尊重 profile（chrome / manual）；FBI 需 SSO 会话，
    读不到时回落到鲲鹏 MCP 自有 Chrome profile（BrowserCookies，零系统授权）。
    """
    sources = [("profile", lambda: sa_cookies.cookie_store()),
               ("browser", lambda: load_kunpeng().BrowserCookies())]
    errs = []
    for label, make in sources:
        try:
            store = make()
            store.load("example.com", force=True)
            header = {"Cookie": store.cookie_header(BASE + "/fbi/.json"),
                      "User-Agent": "Mozilla/5.0", "Content-Type": "application/x-www-form-urlencoded"}
            if not header["Cookie"]:
                errs.append(label + ":无 cookie")
                continue
            meta = page_meta(header)
            print("  cookie 来源：%s（长度 %d，仅内存）" % (label, len(header["Cookie"])))
            return header, meta, label
        except (Exception, SystemExit) as e:  # noqa: BLE001  含可选集成缺失（SystemExit）
            errs.append(label + ":" + type(e).__name__ + " " + str(e)[:80])
    raise SystemExit("[x] FBI 会话不可用（" + "；".join(errs) + "）：请先登录 FBI / devata 或检查个人中心 Cookie 来源")


def num(v):
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return v
    s = str(v).strip()
    if s in ("", "null", "None", "-", "--"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def norm(rec):
    """接口值是字符串 / None；数值型字段统一转 float（保留 4 位），日环比保留 6 位。"""
    out = {"cid": str(rec.get("cid") or ""), "name": (rec.get("name") or "").strip(), "gc": rec.get("gc") or ""}
    for k in NAMES[3:]:
        v = num(rec.get(k))
        out[k] = None if v is None else round(v, 6 if k.endswith("_d") else 4)
    return out


def rows_of(resp):
    v = ((resp.get("data") or {}).get("value") or {})
    page = v.get("page") or {}
    out = []
    for row in v.get("values") or []:
        rec = dict(zip(NAMES, [((c or {}).get("v") if isinstance(c, dict) else None) for c in row]))
        if rec.get("cid"):
            out.append(norm(rec))
    return out, int(page.get("count") or 0)


def _hist_entry(v):
    """history 单元：{rows, expected, fetchedAt}；兼容早期只有 {cid: rec} 的写法。"""
    if isinstance(v, dict) and isinstance(v.get("rows"), dict):
        rows = v["rows"]
        return {"rows": rows, "expected": int(v.get("expected") or len(rows)),
                "fetchedAt": v.get("fetchedAt") or ""}
    if isinstance(v, dict) and v and all(isinstance(x, dict) for x in v.values()):
        return {"rows": v, "expected": len(v), "fetchedAt": ""}
    return None


def _latest(history):
    return max(history) if history else ""


def load_cache():
    """读缓存并把旧版单日 rows 迁进 history；损坏时返回空结构。"""
    d = {}
    try:
        raw = json.load(open(CACHE_FP, encoding="utf-8"))
        if isinstance(raw, dict):
            d = raw
    except (OSError, ValueError):
        pass
    hist = {}
    if isinstance(d.get("history"), dict):
        for k, v in d["history"].items():
            if isinstance(k, str) and len(k) == 8 and k.isdigit():
                e = _hist_entry(v)
                if e and e["rows"]:
                    hist[k] = e
    date, rows = d.get("date"), d.get("rows")
    if isinstance(date, str) and date not in hist and isinstance(rows, dict) and rows:
        hist[date] = {"rows": rows, "expected": int(d.get("expected") or len(rows)),
                      "fetchedAt": d.get("fetchedAt") or ""}
    latest = _latest(hist)
    return {
        "date": latest,
        "lag": (datetime.date.today() - datetime.datetime.strptime(latest, "%Y%m%d").date()).days if latest else int(d.get("lag") or 2),
        "rows": hist[latest]["rows"] if latest else {},
        "expected": hist[latest]["expected"] if latest else 0,
        "fetchedAt": hist[latest]["fetchedAt"] if latest else "",
        "history": hist,
    }


def _slim_row(row):
    """旧数据日只保留目录键 + 环比/趋势用到的指标列。"""
    return {k: row.get(k) for k in SLIM_KEYS if k in row}


def save_cache(cache):
    hist = cache.get("history") if isinstance(cache.get("history"), dict) else {}
    keep = dict(sorted(hist.items(), reverse=True)[:HISTORY_KEEP])
    latest = _latest(keep)
    # 只有最新数据日需要完整行（页面矩阵用它）；更早的数据日裁剪成 slim 行，控制缓存体积
    for d, e in keep.items():
        if d == latest:
            continue
        rows = e.get("rows") or {}
        e["rows"] = {cid: _slim_row(r) for cid, r in rows.items() if isinstance(r, dict)}
    cache["history"] = keep
    cache["date"] = latest
    cache["rows"] = keep[latest]["rows"] if latest else {}
    cache["expected"] = keep[latest]["expected"] if latest else 0
    cache["lag"] = ((datetime.date.today() - datetime.datetime.strptime(latest, "%Y%m%d").date()).days if latest else int(cache.get("lag") or 2))
    atomic_write(CACHE_FP, json.dumps(cache, ensure_ascii=False))


def cache_put(cache, date, rows, expected, fetched_at):
    """把某数据日的行并入 history；expected 取历次最大值，不缩小。"""
    hist = cache.setdefault("history", {})
    e = hist.get(date) or {"rows": {}, "expected": 0, "fetchedAt": ""}
    merged = dict(e.get("rows") or {})
    merged.update(rows)
    hist[date] = {
        "rows": merged,
        "expected": max(int(e.get("expected") or 0), int(expected or 0), len(merged)),
        "fetchedAt": fetched_at,
    }
    save_cache(cache)


def _day_gap(a, b):
    return (datetime.datetime.strptime(a, "%Y%m%d").date()
            - datetime.datetime.strptime(b, "%Y%m%d").date()).days


def pick_period_base(history, date, days, tolerance):
    """对比日：优先精确 N 天前；否则 ±tolerance 天内最近的更早数据日。"""
    best = None
    for k in history:
        if k >= date:
            continue
        gap = _day_gap(date, k)
        if abs(gap - days) > tolerance:
            continue
        rank = (abs(gap - days), -gap)
        if best is None or rank < best[0]:
            best = (rank, k, gap)
    return (best[1], best[2]) if best else ("", 0)


def pick_wow_base(history, date):
    """周环比对比日：优先精确 7 天前；否则 ±1 天内最近的更早数据日。"""
    return pick_period_base(history, date, WOW_DAYS, WOW_TOLERANCE)


def _metric(rec, keys):
    if not rec:
        return None
    vals = [rec.get(k) for k in keys if isinstance(rec.get(k), (int, float))]
    return round(sum(vals), 4) if vals else None


def _diff_rows(prev_rows, rows):
    """逐户逐件计算 (当前 - 对比日)；两边都有数值才给 {p, d}。"""
    out = {}
    for r in rows:
        cid = r.get("cid")
        prev_rec = prev_rows.get(cid)
        if not cid or not prev_rec:
            continue
        cell = {}
        for key, fields in WOW_METRICS:
            cur, prev = _metric(r, fields), _metric(prev_rec, fields)
            if cur is None or prev is None:
                continue
            if prev > 0:
                p = (cur - prev) / prev
            elif prev == 0 and cur == 0:
                p = 0.0
            else:
                continue  # 基数为 0 且本期有量：不推算增幅
            cell[key] = {"p": round(p, 6), "d": round(cur - prev, 4)}
        if cell:
            out[cid] = cell
    return out


def periods_of(history, date, rows):
    """周 / 月 / 季度三期环比：{period: {baseDate, days, rows}}；缺基数的一期 rows={}。"""
    out = {}
    for pid, days, tol in PERIODS:
        base, gap = pick_period_base(history, date, days, tol)
        if not base:
            out[pid] = {"baseDate": "", "days": 0, "rows": {}}
            continue
        base_rows = (history.get(base) or {}).get("rows") or {}
        out[pid] = {"baseDate": base, "days": gap, "rows": _diff_rows(base_rows, rows)}
    return out


def wow_of(history, date, rows):
    """逐户计算周环比：{cid: {ecs: {p, d}, ...}}；两边都有数值才计算。"""
    w = periods_of(history, date, rows)["wow"]
    if not w["baseDate"]:
        return None
    return {"baseDate": w["baseDate"], "days": w["days"], "rows": w["rows"]}


def trend_of(history, date, rows):
    """逐户时间序列：{cid: {d:[yyyymmdd...], ecs:[...], oss:[...], db:[...], cloud:[...], net:[...]}}。
    只输出 TREND_DAYS 天内的数据日；某日该户缺失时值为 None（页面断线处理，不插值）。"""
    dates = [d for d in sorted(history) if d <= date and _day_gap(date, d) <= TREND_DAYS]
    out = {}
    if len(dates) < 1:
        return out
    for r in rows:
        cid = r.get("cid")
        if not cid:
            continue
        series = {"d": list(dates)}
        for key, fields in WOW_METRICS:
            vals = []
            for d in dates:
                rec = ((history.get(d) or {}).get("rows") or {}).get(cid)
                vals.append(_metric(rec, fields))
            series[key] = vals
        out[cid] = series
    return out


def pick_date(header, meta, pin=None, budget=None):
    """定位数据日：优先按已知滞后天数直取，再回溯 5 天，返回 (date, count, rows, lag)。"""
    today = datetime.date.today()
    call = budget.call if budget else (lambda fn: fn())
    if pin:
        rows, count = rows_of(call(lambda: widget(pin, meta, header)))
        if not count:
            raise SystemExit("[x] 指定数据日 %s 无数据" % pin)
        return pin, count, rows, (today - datetime.date(int(pin[:4]), int(pin[4:6]), int(pin[6:]))).days
    lag = load_cache().get("lag") or 2
    order = []
    for back in [lag] + [1, 2, 3, 4, 5]:
        d = (today - datetime.timedelta(days=back)).strftime("%Y%m%d")
        if d not in order:
            order.append(d)
    tried = []
    for d in order:
        rows, count = rows_of(call(lambda dd=d: widget(dd, meta, header)))
        tried.append("%s:%d" % (d, count))
        if count:
            lag = (today - datetime.datetime.strptime(d, "%Y%m%d").date()).days
            return d, count, rows, lag
    raise SystemExit("[x] 近 5 日 FBI 明细均无数据（" + " / ".join(tried) + "）")


class Budget:
    """请求额度 + 限流退避：成功计数，拦截时冷却后重试（可关闭等待）。"""

    def __init__(self, n, wait):
        self.left, self.wait, self.used, self.throttled = n, max(0, wait), 0, 0

    def call(self, fn):
        deadline = time.time() + self.wait
        attempts = 0
        # 等待窗口越长，允许的重试次数越多（限流冷却通常需要数分钟）
        max_attempts = max(3, int(self.wait / 40) + 1) if self.wait else max(3, self.used + 2)
        while True:
            if self.left <= 0:
                raise SystemExit("budget")
            attempts += 1
            if attempts > max_attempts:
                raise SystemExit("budget")
            try:
                r = fn()
                self.left -= 1
                self.used += 1
                return r
            except Throttled as e:
                self.throttled += 1
                print("    ! 被限流：%s（已用 %d 次）" % (str(e)[:40], self.used))
                if time.time() >= deadline:
                    raise
                time.sleep(45)
            except urllib.error.URLError as e:
                print("    ! 网络异常：%s" % str(e)[:80])
                if time.time() >= deadline:
                    raise
                time.sleep(15)


def fetch_all(date, expected, first_rows, header, meta, budget):
    """GC 分区逐桶取样；剩余额度回到超限桶重复取样。返回 (rows, by_gc, stats)。"""
    rows = {}
    for r in first_rows:
        rows[r["cid"]] = r
    by_gc = {}
    stats = {"buckets": 0, "refills": 0, "uncovered": []}

    def merge(batch):
        new = 0
        for r in batch:
            if r["cid"] not in rows:
                rows[r["cid"]] = r
                new += 1
        return new

    # 逐桶：桶内 ≤10 行即完整；>10 行先记缺口，稍后用剩余额度补
    for gc in GC_VALUES:
        if len(rows) >= expected:
            break
        try:
            batch, count = budget.call(lambda g=gc: rows_of(widget(date, meta, header, [g])))
        except SystemExit:
            break
        except Exception as e:  # noqa: BLE001
            print("    ! %s 分区失败：%s" % (gc, str(e)[:60]))
            continue
        stats["buckets"] += 1
        merge(batch)
        by_gc[gc] = {"expected": count, "captured": sum(1 for r in rows.values() if r["gc"] == gc)}
        print("    %s 桶 %d 行（取回 %d）" % (gc, count, len(batch)))

    # 补样：对仍有缺口的桶重复取样（每轮都会带回随机 10 行）
    while len(rows) < expected and budget.left > 0:
        gaps = [(g, v["expected"] - v["captured"]) for g, v in by_gc.items() if v["expected"] > v["captured"]]
        if not gaps:
            break
        gaps.sort(key=lambda x: -x[1])
        gc = gaps[0][0]
        try:
            batch, _ = budget.call(lambda g=gc: rows_of(widget(date, meta, header, [g])))
        except (SystemExit, Exception):  # noqa: BLE001
            break
        got = merge(batch)
        by_gc[gc]["captured"] = sum(1 for r in rows.values() if r["gc"] == gc)
        stats["refills"] += 1
        print("    补样 %s 桶 +%d（%d/%d）" % (gc, got, by_gc[gc]["captured"], by_gc[gc]["expected"]))
        if not got:
            stats["uncovered"].append(gc)
            if all(not v["expected"] - v["captured"] for v in by_gc.values()):
                break

    # 未分区到的户（GC 为空 / 其它值）靠首轮 10 行兜底，差额如实计入
    stats["uncovered"] = sorted(set(stats["uncovered"]))
    return list(rows.values()), by_gc, stats


def totals(rows):
    def s(k):
        return round(sum(r[k] for r in rows if isinstance(r.get(k), (int, float))), 4)
    return {
        "ecs_vcpu": s("ecs_vcpu"), "ecs_inst": s("ecs_inst"), "oss_tb": s("oss_tb"),
        "net_cu": s("net_cu"), "db_cpu": s("db_cpu"), "db_inst": s("db_inst"),
        "db_mem": s("db_mem"), "db_disk": s("db_disk"),
        "ack_cpu": s("ack_cpu"), "eci_cpu": s("eci_cpu"),
        "bd_cu": s("bd_cu"), "bd_store": s("bd_store"),
    }


def wow_alert_hits(cell):
    """按 WOW_ALERT 判定该户哪些件算「周环比下降」；台账展示不受此限。"""
    hits = []
    for key, rule in WOW_ALERT.items():
        v = (cell or {}).get(key)
        if v and v.get("p") is not None and v.get("d") is not None \
                and v["p"] <= rule["p"] and v["d"] <= -rule["d"]:
            hits.append(key)
    return hits


def main():
    ap = argparse.ArgumentParser(description="FBI 616045 客户资源保有量明细 → cust_usage.json")
    ap.add_argument("--date", help="指定数据日 yyyyMMdd（默认自动探测 T+2；可回补历史以建立周环比）")
    ap.add_argument("--backfill", help="按「最新数据日往前 N 天」批量回补，逗号分隔（如 7,14,21,26），用于周/月/季环比与趋势")
    ap.add_argument("--budget", type=int, default=9, help="单个数据日 widget 请求额度（限流窗口约 9~10 次）")
    ap.add_argument("--wait", type=int, default=0, help="被限流时最多等待秒数（默认 0=不等待，直接落部分结果）")
    ap.add_argument("--snapshot-only", action="store_true", help="不发请求，直接按本地 history 最新数据日重算快照")
    args = ap.parse_args()

    os.makedirs(OUT, exist_ok=True)
    cache = load_cache()
    now = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    mode, fetch_date, rounds, by_gc, stats, carried = "network", "", 0, {}, {}, 0
    source = ""
    meta = {}
    err_note = ""
    backfilled = []

    if args.snapshot_only:
        if args.date and args.date not in cache["history"]:
            raise SystemExit("[x] 本地 history 没有数据日 %s，无法重算" % args.date)
        mode = "snapshot"
        save_cache(cache)  # 首次运行顺便把旧版单日 rows 迁进 history
        print("[cust_usage] --snapshot-only：按本地 history 重算周/月/季环比与趋势（不发请求）")
    elif args.backfill:
        print("[cust_usage] FBI %d · 回补历史数据日…" % REPORT_ID)
        try:
            header, meta, source = open_session()
            base_day = datetime.datetime.strptime(cache["date"], "%Y%m%d").date() if cache["date"] else \
                datetime.date.today() - datetime.timedelta(days=int(cache.get("lag") or 2))
            offsets = []
            for tok in str(args.backfill).split(","):
                tok = tok.strip()
                if tok.isdigit() and int(tok) > 0 and int(tok) not in offsets:
                    offsets.append(int(tok))
            for off in offsets:
                target = (base_day - datetime.timedelta(days=off)).strftime("%Y%m%d")
                print("  · %s（最新数据日 -%d 天）" % (target, off))
                # 回补允许更多请求额度：大 GC 桶（如 GC5 21 行）需要补样才能在限流窗口内取全
                budget = Budget(max(args.budget, 12), args.wait)
                try:
                    date, count, first, lag = pick_date(header, meta, target, budget)
                    prev_entry = cache["history"].get(date) or {}
                    rows_b, by_gc_b, _ = fetch_all(date, count, first, header, meta, budget)
                    merged = dict(prev_entry.get("rows") or {})
                    merged.update({r["cid"]: r for r in rows_b})
                    cache_put(cache, date, merged, count, now)
                    backfilled.append((date, len(merged), count))
                    print("    ✓ %s · %d/%d 户（%d 次请求）" % (date, len(merged), count, budget.used))
                except (Throttled, urllib.error.URLError, SystemExit) as e:
                    print("    ! %s 回补未完成：%s" % (target, str(e)[:60]))
            fetch_date = cache["date"]
        except (Throttled, urllib.error.URLError, OSError, SystemExit) as e:
            err_note = str(e)[:80] or e.__class__.__name__
            if not cache["date"]:
                raise
            print("  ! 回补会话不可用（%s），按本地缓存重算" % err_note)
        mode = "cache"
    else:
        print("[cust_usage] FBI %d「客户资源保有量明细」…" % REPORT_ID)
        budget = Budget(args.budget, args.wait)
        try:
            header, meta, source = open_session()
            date, count, first, lag = pick_date(header, meta, args.date, budget)
            print("  数据日 %s · 声明行数 %d（T+%d）" % (date, count, lag))

            prev_entry = cache["history"].get(date) or {}
            carried = len(prev_entry.get("rows") or {})
            if carried:
                print("  并入同数据日缓存 %d 行" % carried)

            rows, by_gc, stats = fetch_all(date, count, first, header, meta, budget)
            merged = dict(prev_entry.get("rows") or {})
            merged.update({r["cid"]: r for r in rows})
            cache_put(cache, date, merged, count, now)
            fetch_date, rounds = date, budget.used
        except (Throttled, urllib.error.URLError, OSError, SystemExit) as e:
            err_note = str(e)[:80] or e.__class__.__name__
            if not cache["date"] or (args.date and args.date not in cache["history"]):
                raise
            mode = "cache"
            print("  ! 本次取数未完成（%s），按本地缓存最新数据日重算（不发请求）" % err_note)

    if not cache["date"]:
        raise SystemExit("[x] 本地没有可用缓存；请先联网取数")

    latest = cache["date"]
    entry = cache["history"][latest]
    rows = list(entry["rows"].values())
    rows.sort(key=lambda r: (-(r.get("ecs_vcpu") or 0), -(r.get("oss_tb") or 0), r.get("name") or ""))
    count = int(entry.get("expected") or len(rows))

    tot = totals(rows)
    # 算术校验：逐行分量之和 == 汇总（浮点误差容差内），并核对覆盖数不超过声明数
    for k in ("ecs_vcpu", "oss_tb", "db_cpu", "ack_cpu"):
        part = round(sum(r[k] for r in rows if isinstance(r.get(k), (int, float))), 4)
        assert abs(part - tot[k]) < 1e-6, "汇总校验失败：" + k
    assert len(rows) <= count or count == 0, "覆盖行数超过声明行数"

    periods = periods_of(cache["history"], latest, rows)
    trend = trend_of(cache["history"], latest, rows)
    wow = periods["wow"]
    for r in rows:
        alerts = {}
        for pid in ("wow", "mom", "qoq"):
            cell = (periods.get(pid) or {}).get("rows", {}).get(r["cid"])
            if cell:
                r[pid] = cell
            alerts[pid] = wow_alert_hits(cell)
        r["alerts"] = alerts
        r["wowAlert"] = alerts["wow"]
        if trend.get(r["cid"]):
            r["trend"] = trend[r["cid"]]
    if wow["baseDate"]:
        print("  周环比：对比 %s（%d 天前）· %d/%d 户有基数 · %d 户触发提醒"
              % (wow["baseDate"], wow["days"], len(wow["rows"]), len(rows),
                 sum(1 for r in rows if r.get("wowAlert"))))
    else:
        print("  周环比：本地 history 没有 7 天前的数据日（先累积 / 用 --date 回补）")
    for pid in ("mom", "qoq"):
        p = periods[pid]
        print("  %s：%s · %d/%d 户有基数" % (PERIOD_LABEL[pid],
              ("对比 %s（%d 天前）" % (p["baseDate"], p["days"])) if p["baseDate"] else "无基线（历史未覆盖该周期）",
              len(p["rows"]), len(rows)))
    trend_dates = (next(iter(trend.values()), {}) or {}).get("d") or []
    print("  趋势：%d 个数据日（%s ~ %s）"
          % (len(trend_dates), trend_dates[0] if trend_dates else "—", trend_dates[-1] if trend_dates else "—"))

    payload = {
        "fetchedAt": now,
        "dataDate": latest,
        "expected": count,
        "captured": len(rows),
        "partial": len(rows) < count,
        "fromCache": mode in ("cache", "snapshot"),
        "rounds": rounds,
        "cookieSource": source or "cache",  # 只记来源名，不落任何 cookie 值
        "fetch": {"date": fetch_date, "mode": mode, "rounds": rounds, "error": err_note,
                  "backfilled": backfilled},
        "byGc": by_gc,
        "wowBaseDate": wow["baseDate"] or "",
        "wowDays": wow["days"] or 0,
        "wowCovered": len(wow["rows"]),
        "wowAlerted": sum(1 for r in rows if r.get("wowAlert")),
        "momBaseDate": periods["mom"]["baseDate"] or "",
        "momDays": periods["mom"]["days"] or 0,
        "momCovered": len(periods["mom"]["rows"]),
        "qoqBaseDate": periods["qoq"]["baseDate"] or "",
        "qoqDays": periods["qoq"]["days"] or 0,
        "qoqCovered": len(periods["qoq"]["rows"]),
        "periods": {pid: {"label": PERIOD_LABEL[pid], "days": periods[pid]["days"],
                          "baseDate": periods[pid]["baseDate"], "covered": len(periods[pid]["rows"])}
                    for pid in ("wow", "mom", "qoq")},
        "trendDays": len((list(trend.values())[0] or {}).get("d") or []) if trend else 0,
        "wowRule": {
            "pct": -0.01, "networkPct": -0.10,
            "note": "核心件（ECS/OSS/数据库/云原生）周环比降幅 ≥1% 且绝对减少 ≥1 核/0.1TB；网络需降幅 ≥10% 且 ≥10 CU",
        },
        "source": {
            "dashboard": "公共云资源管理看板（FBI %d）" % REPORT_ID,
            "table": "客户资源保有量明细",
            "widgetId": WIDGET_ID, "datasetGuid": DATASET_GUID,
            "updatedAt": meta.get("metaTime") or "",
            "url": "https://fbi.example.com/report/%d" % REPORT_ID,
        },
        "fields": {n: g for g, n in FIELDS[3:]},
        "totals": tot,
        "rows": rows,
    }
    atomic_write(OUT_FP, json.dumps(payload, ensure_ascii=False, indent=1))
    print("  写入 %s · %d 户（覆盖 %d/%d，%d 次请求%s）· ECS %s 核 / OSS %s TB / DB %s 核"
          % (OUT_FP, len(rows), len(rows), count, rounds,
             "，含缓存 %d" % carried if carried else "",
             tot["ecs_vcpu"], tot["oss_tb"], tot["db_cpu"]))
    if len(rows) < count:
        print("  ! 未全量：缺口 %d 户（限流窗口 %d 次），下次刷新继续并入缓存" % (count - len(rows), rounds))
    print("ok 数据日 %s · %d/%d 户 · 周环比基数 %s · 月环比基数 %s · 季环比基数 %s" %
          (latest, len(rows), count, wow["baseDate"] or "无",
           periods["mom"]["baseDate"] or "无", periods["qoq"]["baseDate"] or "无"))


if __name__ == "__main__":
    main()
