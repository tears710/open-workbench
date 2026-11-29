#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Open Workbench · 系统健康快照生成器 → ../data/sysstatus.js ＋ ../data/sysstatus.json

检测项（均只读，不落盘任何凭据值，只记状态/计数/时间戳）：
  - kunpeng : 本机 cookie 库中会话域 cookie 可用性（条数/域名数；域来自个人中心
              profile.login.domains，未配置则跳过统计标 unconfigured）。公共核心快照不含浏览器
              Cookie 提取层，此项按不可用降级；不依赖 kunpeng_ecid 工具包。
  - devata  : 我的客户 records API 带 cookie 探活（JSON=有效，登录挑战页=会话失效；
              groupId/poolId/viewId 未配置时标 unconfigured，跳过探活）
  - probes  : config.json 的探针数组（OW_CONFIG_FILE 可覆盖路径），k/name/fix 随快照携带
  - crd     : 仅当 platforms 登记了 crd 平台且当前 OA 域与之匹配时探活（目标管理 / OKR）；
              否则 crd 键标 unconfigured，避免对未登记平台误报
  - cookie  : health.html 四类健康（CLI / MCP / Cookie / Agent）的 Cookie 类输入 ——
              source（cookie 库来源与整体计数）＋ platforms（config/platforms.json 登记的
              可选平台清单逐平台判活，缺省为空不探测；非内部 OA 只保留落在当前 OA 域内的平台）：
              kind=api 按 body 判 NOT_LOGIN / JSON，kind=redirect 带 cookie jar 跟随同域跳转（≤4 跳）后看是否跳 SSO，
              kind=devata-records 复用上面的 devata 结果；crd 亦复用上面的 crd 结果，
              同一平台不打两次请求）。没有 check 的平台只报该域 cookie 条数，status 恒 unknown。
              platforms 受 config.json integrations.cookie 开关过滤（按域名，默认全开），
              开启的未登记域会补一行伪平台（redirect / 判活）。
              scan 段：scope 表里按父域枚举本机实际有 cookie 的 host（只记 host 与条数，
              上限 50，登录/鉴权类子域视为噪音），供 health 页「本机扫描」接入管理渲染。

用法：python3 tools/fetch/gen_sysstatus.py
输出：data/sysstatus.js（window.__SYS_STATUS__，页面直接 <script src> 消费，扁平键保持不变）
      data/sysstatus.json（同一份 doc 的纯 JSON，Node 侧 scripts/lib/health.js 汇总用）
说明：会话失效时用 user-browser-use 访问一次对应平台页面即续期，再重跑本脚本；
      crd 续期页面取 platforms.json 登记项的 renew。
      本脚本只依赖标准库；浏览器 Cookie 提取层缺失时 Cookie 类检测按不可用降级；kunpeng_ecid 工具包缺失时
      客户经营类取数（画像 / PPL）不可用，但本快照的 Cookie / 登录态检测照常产出。
      红线：Cookie 值只在内存里拼请求头，任何 cookie / token / 密码都不打印、不落盘。
"""
import json, os, re, ssl, sys, time, urllib.error, urllib.parse, urllib.request
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))  # 仓库根（本脚本在 tools/fetch/）
OUT = os.path.join(ROOT, "data", "sysstatus.js")
OUT_JSON = os.path.join(ROOT, "data", "sysstatus.json")
PLATFORMS_FILE = os.path.join(ROOT, "config", "platforms.json")
os.makedirs(os.path.dirname(OUT), exist_ok=True)
CRD_BASE = "https://crd.example.com"
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
# 公共核心不含浏览器 Cookie 提取层：Cookie 类检测统一降级为 unconfigured，不影响其余健康项。
COOKIE_LAYER = False


class CookieError(Exception):
    pass


def cookie_store(*args, **kwargs):
    raise CookieError("当前构建不含浏览器 Cookie 提取层")


def scan_cookie_sources(*args, **kwargs):
    return []


def stamp():
    d = datetime.now()
    return d.strftime("%Y-%m-%d %H:%M:%S")


def atomic_write(fp, text):
    tmp = "%s.%d.tmp" % (fp, os.getpid())  # pid 后缀：并发刷新互不覆盖对方半成品
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(text)
    os.replace(tmp, fp)


def _active_login():
    """当前用户 profile 的 login 段（OW_PROFILE_FILE 优先，回退 active.json 指向的用户）。
    OA 链接 / 生效域名由个人中心维护，本脚本只读，不写。"""
    fp = os.environ.get("OW_PROFILE_FILE")
    home = os.path.expanduser("~")
    if not fp:
        try:
            with open(os.path.join(home, ".open-workbench", "active.json"), encoding="utf-8") as f:
                emp = str((json.load(f) or {}).get("empId") or "").strip()
            if emp and re.match(r"^[A-Za-z0-9_-]{1,32}$", emp):
                fp = os.path.join(home, ".open-workbench", "users", emp, "profile.json")
        except Exception:  # noqa: BLE001
            return {}
    try:
        with open(fp, encoding="utf-8") as f:
            prof = json.load(f)
    except Exception:  # noqa: BLE001
        return {}
    login = prof.get("login") if isinstance(prof, dict) else None
    return login if isinstance(login, dict) else {}


def _oa_domains():
    """profile.login.domains（个人中心按 OA 链接推导或手工填写），非法项丢弃。"""
    login = _active_login()
    doms = login.get("domains") or []
    if isinstance(doms, str):
        doms = re.split(r"[\s,]+", doms)
    out = []
    for d in doms if isinstance(doms, list) else []:
        d = str(d or "").strip().lower().lstrip(".")
        if "." in d and _PLAT_DOMAIN_RE.match(d) and d not in out:
            out.append(d)
    return out


def _is_aliyun_oa():
    """当前 OA 是否落在已登记平台的父域内（无 OA 配置或未登记平台时恒 False）。
    不再内置任何组织域：是否探测内部平台完全由个人中心域 + platforms.json 登记决定。"""
    hosts = set(_oa_domains())
    url = str(_active_login().get("oaUrl") or os.environ.get("OW_OA_URL") or "").strip()
    host = urllib.parse.urlparse(url).hostname
    if host:
        hosts.add(host.lower())
    if not hosts:
        return False
    reg = {_parent_domain(p["domain"]) for p in load_platforms()}
    return any(h == d or h.endswith("." + d) for h in hosts for d in reg)


def devata_params():
    """groupId/poolId/viewId：OW_DEVATA_* env 优先（refresh/bridge childEnv 注入），
    回退 config.json devata（OW_CONFIG_FILE 可覆盖路径）。都没有返回 None → devata 项标 unconfigured。"""
    g = os.environ.get("OW_DEVATA_GROUP")
    p = os.environ.get("OW_DEVATA_POOL")
    v = os.environ.get("OW_DEVATA_VIEW")
    if not (g and p and v):
        try:
            cfg = json.load(open(os.environ.get("OW_CONFIG_FILE")
                                 or os.path.expanduser("~/.open-workbench/config.json")))
            d = cfg.get("devata") or {}
            g = g or d.get("groupId")
            p = p or d.get("poolId")
            v = v or d.get("viewId")
        except Exception:  # noqa: BLE001
            pass
    return {"groupId": str(g), "poolId": str(p), "viewId": str(v)} if (g and p and v) else None


def http_probe(url, timeout):
    """任何 HTTP 响应（含 401/30x）= 可达；网络层失败 = down。返回 (status, note)。

    本机 Python 证书链对部分自签/网关证书报 CERTIFICATE_VERIFY_FAILED，
    探活只判可达性，故 SSL 失败时用不校验证书的 context 重试一次。
    """
    import ssl as _ssl
    try:
        req = urllib.request.Request(url, method="GET",
                                     headers={"User-Agent": "open-workbench-snapshot/1.0"})
        urllib.request.urlopen(req, timeout=timeout)
        return "ok", "HTTP 可达"
    except urllib.error.HTTPError as e:
        return "ok", f"HTTP {e.code}"
    except urllib.error.URLError as e:
        reason = getattr(e, "reason", e)
        if "CERTIFICATE" in str(reason).upper():
            try:
                ctx = _ssl._create_unverified_context()
                req = urllib.request.Request(url, method="GET",
                                             headers={"User-Agent": "open-workbench-snapshot/1.0"})
                urllib.request.urlopen(req, timeout=timeout, context=ctx)
                return "ok", "HTTP 可达（证书校验跳过）"
            except urllib.error.HTTPError as e2:
                return "ok", f"HTTP {e2.code}（证书校验跳过）"
            except Exception as e2:  # noqa: BLE001
                return "down", str(e2).split("\n")[0][:120]
        return "down", str(reason).split("\n")[0][:120]
    except Exception as e:  # noqa: BLE001
        return "down", str(e).split("\n")[0][:120]


_PROBE_K_RE = re.compile(r"^[\w-]{1,40}$")
_PROBE_BUILTIN = {"kunpeng", "devata", "crd"}


def load_probes():
    """config.json 的 probes 数组（env OW_CONFIG_FILE 优先，回退 ~/.open-workbench/config.json）。

    只取白名单字段并做与 scripts/lib/config.js cleanProbe 同口径的校验；
    k 与内置健康键同名的项跳过。未配置 / 文件缺失返回 []（不写死任何个人探针）。
    """
    fp = os.environ.get("OW_CONFIG_FILE") or os.path.join(
        os.path.expanduser("~"), ".open-workbench", "config.json")
    try:
        with open(fp, encoding="utf-8") as f:
            cfg = json.load(f)
    except Exception:  # noqa: BLE001
        return []
    out = []
    for p in (cfg.get("probes") or [])[:20]:
        if not isinstance(p, dict):
            continue
        k = p.get("k")
        url = p.get("url")
        if not isinstance(k, str) or not _PROBE_K_RE.match(k) or k in _PROBE_BUILTIN:
            continue
        if not isinstance(url, str) or not url.startswith(("http://", "https://")) or len(url) > 512:
            continue
        try:
            ms = min(max(int(p.get("ms")), 100), 30000)
        except (TypeError, ValueError):
            ms = 2000
        name = p.get("name") if isinstance(p.get("name"), str) else ""
        fix = p.get("fix") if isinstance(p.get("fix"), str) else ""
        out.append({"k": k, "name": (name.strip() or k)[:40], "url": url,
                    "ms": ms, "fix": fix.strip()[:200]})
    return out


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """CRD 的 / 与未登录 API 恒 302 到 SSO；跟随重定向会把「会话失效」伪装成 200 壳页。
    同域规范化跳转由 _follow_same_host 手动跟随（只跟同主机），不经由本 handler。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_REDIRECTS = (301, 302, 303, 307, 308)


def _loc_host(loc):
    """重定向目标只记主机名：完整 Location 常带 BACK_URL 等回跳参数，一律不入快照。"""
    if not loc:
        return None
    try:
        return urllib.parse.urlparse(str(loc)).hostname or None
    except Exception:  # noqa: BLE001
        return None


def _http_get(url, timeout=9, cookie=None, jar=None, headers=None):
    """通用只读 GET（不跟随重定向）→ {"code","body","err","location","location_url"}；code=None 表示网络层失败。

    _crd_req 的通用版：URL 由调用方给（不再写死 CRD_BASE），供 config/platforms.json 里
    任意平台复用。回传只有状态码 / body 片段 / Location 主机名——cookie 值只进请求头，
    绝不回传、打印或落盘。超时统一 8–10s 档（默认 9s）。
    location_url 是补全后的完整跳转地址，仅供 _follow_same_host 内部续请求，绝不进快照。
    jar：跳转链内存 cookie jar（_follow_same_host 专用）——响应的 Set-Cookie 只进这个 dict、
    只用于链内后续请求，绝不并入快照或日志。
    """
    hdrs = {"User-Agent": "open-workbench-snapshot/1.0",
            "Accept": "application/json, text/plain, */*"}
    if headers:
        hdrs.update(headers)
    merged = cookie or ""
    if jar:
        """响应新写回的 Set-Cookie 覆盖基础 header 里的同名项（fbi 一类链上 302 靠它推进）。"""
        names = set(jar)
        parts = [p.strip() for p in merged.split(";") if p.strip() and p.strip().split("=")[0].strip() not in names]
        parts += ["%s=%s" % kv for kv in jar.items()]
        merged = "; ".join(parts)
    if merged:
        hdrs["Cookie"] = merged
    opener = urllib.request.build_opener(
        _NoRedirect, urllib.request.HTTPSHandler(context=ssl._create_unverified_context()))

    def done(code, body, hd):
        if jar is not None and hd:
            for c in (hd.get_all("Set-Cookie") or []):
                kv = str(c).split(";", 1)[0].strip()
                if "=" in kv:
                    k, v = kv.split("=", 1)
                    if k.strip():
                        jar[k.strip()] = v.strip()
        loc = hd.get("Location") if hd else None
        loc_url = urllib.parse.urljoin(url, loc) if loc else None
        return {"code": code, "body": body, "err": None,
                "location": _loc_host(loc_url), "location_url": loc_url}

    req = urllib.request.Request(url, method="GET", headers=hdrs)
    try:
        with opener.open(req, timeout=timeout) as resp:
            return done(resp.getcode(), resp.read(4096), getattr(resp, "headers", None))
    except urllib.error.HTTPError as e:
        try:
            body = e.read(4096)
        except Exception:  # noqa: BLE001
            body = b""
        return done(e.code, body, getattr(e, "headers", None))
    except Exception as e:  # noqa: BLE001
        return {"code": None, "body": b"", "location": None, "location_url": None,
                "err": (str(e).split("\n")[0] or type(e).__name__)[:120]}


def _crd_req(path, timeout=8, cookie=None):
    """返回 (code, body, err)。code 含 302；网络/证书层失败时 code=None。不跟随重定向。"""
    r = _http_get(CRD_BASE + path, timeout=timeout, cookie=cookie)
    return r["code"], r["body"], r["err"]


def _crd_not_login(body):
    """CRD 未登录时 API 也返回 HTTP 200，body 形如
    {"content":{"ssoURL":...},"hasError":true,"relogin":true,"success":false,
     "errorCode":"NOT_LOGIN",...}。据此判定会话失效。
    """
    head = (body or b"").lstrip()[:512]
    return b"NOT_LOGIN" in head or b'"relogin":true' in head or b'"relogin": true' in head


def check_crd(cc_ok):
    """CRD（目标管理 / OKR）：网关可达性 ＋ 登录态。只记状态码，不落盘任何 cookie/token 值。

    CRD 的 API 未登录时也返回 HTTP 200，靠 body 里的 errorCode=NOT_LOGIN / relogin 区分，
    所以不能只看状态码。会话失效写 degraded 而非 expired：index.html 的健康映射无 expired
    分支，会被渲染成红点「不可达」，而实际网关是好的、只是需要浏览器续期。

    返回 (flat, sem)：flat 即上面这套历史口径的扁平 crd 键（前端有依赖，不要改）；
    sem 是同一次检测的语义口径（会话失效写 expired），供 cookie.platforms 里的 crd 项复用，
    避免对同一平台打两次请求。
    """
    out = {"status": "unknown", "note": "", "checkedAt": stamp()}
    gw, gbody, err = _crd_req("/api/v3/allPeriods", timeout=8)
    if gw is None:
        out.update(status="down", note=f"网关不可达：{err}")
        return out, "down"
    out["gatewayHttp"] = gw
    out["gatewaySsoGate"] = bool(_crd_not_login(gbody))  # 无凭据必为 True：SSO 门在

    if not cc_ok:
        out.update(status="degraded",
                   note=f"网关 HTTP {gw}；cookie 库不可用，登录态未验证")
        return out, "degraded"
    try:
        ck = cookie_store().cookie_header(CRD_BASE)
    except Exception as e:  # noqa: BLE001
        out.update(status="degraded",
                   note=f"网关 HTTP {gw}；cookie 读取失败：{type(e).__name__}")
        return out, "degraded"

    code, body, err = _crd_req("/api/v3/allPeriods", timeout=10, cookie=ck)
    if code is None:
        out.update(status="down", note=f"带 cookie 请求失败：{err}")
        return out, "down"
    if _crd_not_login(body):
        out.update(status="degraded",
                   note=f"会话失效（NOT_LOGIN）：user-browser-use 访问 "
                        "crd.example.com/okr/my/owner 一次即续期")
        sem = "expired"
    elif code == 200 and (body or b"").lstrip()[:1] in (b"{", b"["):
        out.update(status="ok", note="登录态有效（allPeriods 返回 JSON）")
        sem = "ok"
    elif code in _REDIRECTS:
        out.update(status="degraded",
                   note=f"会话失效（HTTP {code} → SSO）：user-browser-use 访问 "
                        "crd.example.com/okr/my/owner 一次即续期")
        sem = "expired"
    else:
        out.update(status="degraded",
                   note=f"网关 HTTP {gw}；带 cookie HTTP {code}，人工核对")
        sem = "degraded"
    return out, sem


def _src_note(cc):
    src = getattr(cc, "source", None)
    return {"manual": "手工", "auto": "自动（手工优先）"}.get(src, "Chrome")


def _devata_probe(cc, dev):
    """devata 客户池 records 带 cookie 探活（核心实现，不依赖 kunpeng_ecid：GitHub 版客户端仅作取数增强）。"""
    url = "https://olap.devata.example.com/poolGroup/records"
    params = {"isTree": "0", "pageSize": "1", "groupId": dev["groupId"], "poolId": dev["poolId"],
              "viewId": dev["viewId"], "pageNo": "1", "orderBy": "", "_maxTotalNum": "",
              "customFields": "", "_t": str(int(time.time() * 1000))}
    try:
        ck = cc.cookie_header(url)
    except Exception as e:  # noqa: BLE001
        return "down", "cookie 读取失败：%s" % (type(e).__name__)
    if not ck:
        return "expired", "Cookie 为空：浏览器登录 devata.example.com 一次即续期"
    hdrs = {"Accept": "application/json"}
    tok = cc.xsrf_token(url)
    if tok:
        hdrs["x-xsrf-token"] = tok
    r = _http_get(url + "?" + urllib.parse.urlencode(params), timeout=15, cookie=ck, headers=hdrs)
    if r["code"] is None:
        return "down", "请求失败：%s" % (r["err"] or "网络层错误")
    body = r["body"] or b""
    head = body[:2048]
    if b"sso-civil" in head or head.lstrip()[:1] == b"<":
        return "expired", "会话失效（登录挑战页）：user-browser-use 访问一次 devata 即续期"
    if r["code"] in _REDIRECTS or r["code"] in (401, 403):
        return "expired", "会话失效（HTTP %s）：user-browser-use 访问一次 devata 即续期" % r["code"]
    if r["code"] != 200:
        return "degraded", "records API HTTP %s，人工核对" % r["code"]
    ok = body.lstrip()[:1] == b"{" and any(k in body for k in (b'"records"', b'"total"', b'"data"'))
    return ("ok", "records API 返回 JSON") if ok else ("degraded", "返回结构异常，人工核对")


def check_kunpeng_devata():
    now = stamp()
    out = {"kunpeng": {"status": "unknown", "note": "", "checkedAt": now},
           "devata": {"status": "unknown", "note": "", "checkedAt": now}}
    try:
        cc = cookie_store()
        # 会话域来自个人中心的 OA 域（profile.login.domains → store host_filters）；
        # 未配置时跳过统计（不内置任何组织域，也不去扫整库）
        oa = _oa_domains()
        if not (getattr(cc, "host_filters", None) or oa):
            out["kunpeng"].update(status="unconfigured",
                                  note="未配置 OA 域：Cookie 统计跳过（个人中心填写 OA 链接或会话域名后启用）")
            cookies = []
        else:
            cookies = cc.load()
        hosts = {h for h, _, _ in cookies}
        if cookies:
            out["kunpeng"].update(status="ok", cookieCount=len(cookies),
                                  domainCount=len(hosts), note=_src_note(cc) + " cookie 读取正常")
        elif not out["kunpeng"]["note"]:
            out["kunpeng"].update(status="degraded", cookieCount=0, domainCount=0,
                                  note="cookie 库中无 %s 域 cookie，先登录 OA / 目标平台"
                                       % (" / ".join(oa) if oa else "目标平台"))
    except PermissionError:
        out["kunpeng"].update(status="down", note="需授予终端「完全磁盘访问权限」后重跑，或改用手工会话")
    except CookieError as e:
        msg = str(e).split("\n")[0][:120]
        # 没有 Chrome 库 ≠ 故障：标未配置；Keychain / 加密格式问题才算不可用
        st = "unconfigured" if "未找到 Chrome Cookies" in msg else "down"
        out["kunpeng"].update(status=st, note=msg)
    except Exception as e:  # noqa: BLE001
        out["kunpeng"].update(status="down", note=f"{type(e).__name__}: {str(e)[:100]}")

    # devata 客户池参数未配置 → 不探活，标 unconfigured（其余检测项不受影响）
    dev = devata_params()
    if not dev:
        out["devata"].update(status="unconfigured",
                             note="未配置 devata 客户池参数（config.json devata 或 OW_DEVATA_* env）")
        return out

    # devata 仅在 cookie 可用时探活；cookie 来源缺失标未配置，cookie 在但会话不可用标失效
    if out["kunpeng"]["status"] != "ok":
        if out["kunpeng"]["status"] == "unconfigured":
            out["devata"].update(status="unconfigured",
                                 note="未取到 Cookie 来源：Chrome 登录 devata 一次，或个人中心粘贴会话")
        else:
            out["devata"].update(status="expired",
                                 note="会话失效：user-browser-use 访问一次 devata 即续期")
        return out
    st, note = _devata_probe(cc, dev)
    out["devata"].update(status=st, note=note)
    return out


# ---------------------------------------------------------------------------
# Cookie 类健康（health.html 三类重构：CLI / MCP / 本地 Cookie）
# 登记表 config/platforms.json（无凭据，可入仓库）→ 快照 cookie 键。
# 口径：ok=登录态有效 / expired=会话失效需浏览器续期 / degraded=域名可达但登录态未能验证
#       / down=网络层不可达 / unconfigured=缺参数或缺工具链 / unknown=未判活。
# 会话失效一律 expired 而不是 down——网关是好的，写 down 会在页面渲染成红点「不可达」。
# ---------------------------------------------------------------------------
_PLAT_KEY_RE = re.compile(r"^[\w-]{1,40}$")
_PLAT_DOMAIN_RE = re.compile(r"^[a-z0-9]([a-z0-9._-]{0,118}[a-z0-9])?$")
_CHECK_KINDS = ("api", "redirect", "devata-records")


def _clean_check(c):
    """check 判活规格白名单化：只留 kind/path/notLogin/json，其余字段丢弃（清单可入仓库，
    但不能让任意字段流进请求或快照）。缺失/非法返回 None → 该平台只报 Cookie 条数。"""
    if not isinstance(c, dict):
        return None
    kind = c.get("kind")
    if not isinstance(kind, str) or kind not in _CHECK_KINDS:
        return {"kind": str(kind or "")[:20], "path": "/", "notLogin": [], "json": False}
    path = c.get("path")
    path = path if (isinstance(path, str) and path.startswith("/") and len(path) <= 200) else "/"
    nl = [s.strip()[:64] for s in (c.get("notLogin") or [])[:8] if isinstance(s, str) and s.strip()]
    return {"kind": kind, "path": path, "notLogin": nl, "json": bool(c.get("json"))}


def load_platforms(fp=None):
    """config/platforms.json 的 platforms 数组（Cookie 类判活登记表）。

    路径 = 脚本上一级 + config/platforms.json；文件缺失 / JSON 非法 / 结构不符 → 返回 []，
    只让 cookie.platforms 为空，绝不让整份快照失败。字段全部白名单化并截断。
    """
    try:
        with open(fp or PLATFORMS_FILE, encoding="utf-8") as f:
            cfg = json.load(f)
    except Exception:  # noqa: BLE001
        return []
    items = cfg.get("platforms") if isinstance(cfg, dict) else None
    if not isinstance(items, list):
        return []
    out = []
    for p in items[:30]:
        if not isinstance(p, dict):
            continue
        key = p.get("key")
        dom = str(p.get("domain") or "").strip().lower()
        if not isinstance(key, str) or not _PLAT_KEY_RE.match(key):
            continue
        if "." not in dom or not _PLAT_DOMAIN_RE.match(dom):
            continue
        name = p.get("name") if isinstance(p.get("name"), str) else ""
        renew = p.get("renew") if isinstance(p.get("renew"), str) else ""
        renew = renew.strip() if renew.strip().startswith(("http://", "https://")) else ""
        used = [u.strip()[:20] for u in (p.get("usedBy") or [])[:10] if isinstance(u, str) and u.strip()]
        out.append({"key": key, "name": (name.strip() or key)[:40], "domain": dom,
                    "renew": renew[:512], "usedBy": used, "identity": bool(p.get("identity")),
                    "check": _clean_check(p.get("check"))})
    return out


def _parent_domain(domain):
    """crd.example.com → example.com：cookie 作用域按可注册父域归纳。"""
    parts = domain.split(".")
    return ".".join(parts[-2:]) if len(parts) > 2 else domain


def _mode_of(cc):
    """cookie 来源模式（快照写原始枚举值，不用 _src_note 的中文标签）。
    CookieStore 子类显式声明 source：chrome / manual / auto。"""
    m = getattr(cc, "source", None)
    return m if m in ("chrome", "manual", "auto") else "chrome"


def _cookie_scopes(domains):
    """{父域: (store, [(host, name)], err)} ＋ 来源模式：每个父域只读一次 cookie，逐平台复用。

    为什么不按平台精确域读、也不共用一个 store：
      · _CookieStore.load() 有 300s TTL 缓存，cookie_header() 又固定用默认 host_filter，
        同一实例换 filter 会命中上一次的缓存（拿到别的域的行）；
      · ChromeCookies._fetch 是 host_key LIKE %filter%，按 crd.example.com 过滤会漏掉挂在
        父域 .example.com 上的共享 BUC 会话 cookie → 请求头缺凭据 → 误判会话失效。
    故每个父域各建一个 store 实例：缓存内容 = 该父域全部 cookie，cookie_header() 的后缀匹配
    即可拼出「父域共享 ＋ 子域专属」的完整请求头。返回的行只留 (host, name)，值不进本模块。
    """
    out, mode = {}, "chrome"
    for dom in dict.fromkeys(_parent_domain(d) for d in domains):
        try:
            cc = cookie_store()
            mode = _mode_of(cc)  # store 建成即能定源，后面 load 失败也不丢
            rows = cc.load(host_filter=dom, force=True)
            out[dom] = (cc, [(str(h).lstrip("."), str(n)) for h, n, _ in rows], None)
        except PermissionError:
            out[dom] = (None, [], "需授予终端「完全磁盘访问权限」后重跑")
        except (SystemExit, Exception) as e:  # noqa: BLE001  缺 cookie 来源时逐域降级
            out[dom] = (None, [], (str(e).split("\n")[0] or type(e).__name__)[:120])
    return out, mode


def _domain_cookie_count(rows, domain):
    """该平台域下可见的 cookie 条数（含父域共享，与 cookie_header 的后缀匹配同口径）。只数条数。"""
    return sum(1 for h, _n in rows if h == domain or h.endswith("." + domain))


def _renew_note(why, renew):
    """会话失效的 note：给出登记表里的浏览器续期入口（URL 本身无凭据）。"""
    return f"{why}：user-browser-use 访问 {renew} 一次即续期" if renew else f"{why}：浏览器登录一次即续期"


def _redirect_note(r, base):
    """30x 的 note 片段：只写状态码与 Location 主机名（完整 Location 可能带回跳参数，不入库）。
    同域跳转（如 fbi 的 / → /fbi/home.htm 规范化 301）显式标注「同域」——本脚本只跟随
    同主机跳转（≤2 跳），出现在这里说明跳转链未收敛，读日志时不会误以为已经看到了 SSO。"""
    loc = r["location"]
    if not loc:
        return f"HTTP {r['code']} → SSO"
    host = urllib.parse.urlsplit(base).hostname or ""
    if loc == host or host.endswith("." + loc):
        return f"HTTP {r['code']} → 同域 {loc}"
    return f"HTTP {r['code']} → {loc}"


def _same_host_chain(r, base):
    """终点仍是 30x 时，跳转目标是否仍在同一主机（含父域）：是＝同域链未收敛，否＝疑似 SSO。"""
    loc = r.get("location")
    host = urllib.parse.urlsplit(base).hostname or ""
    return bool(loc) and (loc == host or host.endswith("." + loc))


def _hops_after(hops):
    """跳转链前缀（note 描述用）：'同域 1 跳后 ' 或空。"""
    return ("同域 %d 跳后 " % len(hops)) if hops else ""


def _follow_same_host(url, timeout, cookie, max_hops=4):
    """带 Cookie GET 并跟随同主机跳转（≤max_hops 跳），返回 (final_r, hops)。

    只跟随同主机跳转（/ → /home.htm 一类规范化 301）——跨域一律停在原地：内网 SSO 拦截
    固定跳 login.example.com，停在那里才能判「会话失效」。链上响应的 Set-Cookie 进
    内存 jar 续持（部分平台的同域 302 靠它推进，不带 jar 会在同域里死循环）。hops 只记
    (code, 主机名)。
    """
    hops, jar, r, cur = [], {}, None, url
    for i in range(max_hops + 1):
        r = _http_get(cur, timeout=timeout, cookie=cookie, jar=jar)
        nxt = r.get("location_url")
        if r["code"] in _REDIRECTS and nxt:
            same = (urllib.parse.urlsplit(nxt).hostname or "") == (urllib.parse.urlsplit(cur).hostname or "")
            if same and i < max_hops:
                hops.append((r["code"], r["location"]))
                cur = nxt
                continue
        break
    return r, hops


def _check_api(base, chk, cookie, renew):
    """kind=api：带 Cookie GET 只读接口（同域跳转 ≤2 跳），按 body 判活 → (status, note)。

    内网网关的会话失效常常仍是 HTTP 200（body 里 NOT_LOGIN / relogin，或直接返回 SSO 拦截
    HTML），所以不能只看状态码；json=true 时还要求 body 首字符是 { 或 [ 才算登录态有效。
    """
    r, hops = _follow_same_host(base + chk["path"], 9, cookie)
    code, body = r["code"], r["body"]
    if code is None:
        return "down", f"网络层不可达：{r['err']}"
    head = (body or b"").lstrip()[:512]
    for needle in chk["notLogin"]:
        if needle.encode("utf-8") in head:
            return "expired", _renew_note(f"会话失效（{needle}）", renew)
    if code in _REDIRECTS:
        if _same_host_chain(r, base):
            return "degraded", f"同域跳转链未收敛（{_redirect_note(r, base)}），人工核对"
        return "expired", _renew_note(f"会话失效（{_hops_after(hops)}{_redirect_note(r, base)}）", renew)
    if code == 200:
        if not chk["json"]:
            return "ok", f"登录态有效（{chk['path']} HTTP 200）"
        if head[:1] in (b"{", b"["):
            return "ok", f"登录态有效（{chk['path']} 返回 JSON）"
        return "expired", _renew_note("会话失效（返回 HTML 拦截页，非 JSON）", renew)
    return "degraded", f"带 Cookie HTTP {code}，登录态未能验证，人工核对"


def _check_redirect(base, chk, cookie, renew):
    """kind=redirect：带 Cookie GET 页面，跟随同域跳转（≤2 跳）后再判 → (status, note)。

    同域跳转常是规范化 301（如 / → /home.htm），不跟随会把「会话有效」误报成失效；
    跳完仍 200＝会话有效、跨域 30x（→ login.example.com）＝会话失效、
    同域链未收敛（超过跳数预算仍 30x）＝degraded 人工核对。
    """
    r, hops = _follow_same_host(base + chk["path"], 9, cookie)
    code = r["code"]
    if code is None:
        return "down", f"网络层不可达：{r['err']}"
    if code == 200:
        if hops:
            return "ok", f"登录态有效（{chk['path']} 同域 {len(hops)} 跳后 HTTP 200）"
        return "ok", f"登录态有效（{chk['path']} HTTP 200，未跳 SSO）"
    if code in _REDIRECTS:
        if _same_host_chain(r, base):
            return "degraded", f"同域跳转链未收敛（{_redirect_note(r, base)}），人工核对"
        return "expired", _renew_note(f"会话失效（{_hops_after(hops)}{_redirect_note(r, base)}）", renew)
    return "degraded", f"带 Cookie HTTP {code}，登录态未能验证，人工核对"


def _platform_skeleton(p):
    """platforms 项的契约字段（字段名固定，Node 侧直接消费）；status/note 由判活结果填。"""
    return {"key": p["key"], "name": p["name"], "domain": p["domain"],
            "status": "unknown", "cookieCount": 0, "note": "",
            "renew": p["renew"], "usedBy": list(p["usedBy"]), "identity": p["identity"],
            "checkedAt": stamp()}


def _load_cfg():
    fp = os.environ.get("OW_CONFIG_FILE") or os.path.join(
        os.path.expanduser("~"), ".open-workbench", "config.json")
    try:
        with open(fp, encoding="utf-8") as f:
            return json.load(f)
    except Exception:  # noqa: BLE001
        return {}


def _security_domains(cfg):
    """cookie 扫描父域：个人中心 OA 域（login.domains）优先，其次 config.json
    security.cookieDomains；均未配置时为空（不内置任何组织域）。"""
    doms = _oa_domains()
    if not doms:
        doms = [str(d).strip().lower() for d in (cfg.get("security") or {}).get("cookieDomains") or []]
        doms = [d for d in doms if "." in d and _PLAT_DOMAIN_RE.match(d)]
    return doms


def load_extra_cookie_plats(reg_plats):
    """接入开关（config.json integrations.cookie）里显式开启、且未在 platforms.json 登记的扫描域
    → 伪平台（redirect / 判活，续期入口即该域首页）。已登记域由 platforms.json 负责，不重复建。"""
    ints = (_load_cfg().get("integrations") or {}).get("cookie") or {}
    reg_hosts = {p["domain"] for p in reg_plats}
    out = []
    for host, on in ints.items():
        if on is not True:
            continue
        host = str(host).strip().lower()
        if host in reg_hosts or "." not in host or not _PLAT_DOMAIN_RE.match(host):
            continue
        out.append({"key": host, "name": host, "domain": host, "renew": "https://" + host + "/",
                    "usedBy": [], "identity": False,
                    "check": {"kind": "redirect", "path": "/", "notLogin": [], "json": False}})
    return out


# 扫描清单噪声过滤：SSO / 账号体系域不是「可接入平台」；父域本身只是作用域容器
_SCAN_NOISE_RE = re.compile(r"^(login|passport|sso|auth|accounts?|signin|cas|oauth)[.-]", re.I)
SCAN_CAP = 50           # 清单上限：超出只报 truncated，不在页面铺满长尾
SCAN_LIVE_MAX = 6       # 无凭据候选判活最多探 6 个域
SCAN_LIVE_BUDGET = 5.0  # 候选判活总预算（秒），避免拖慢刷新


def _match_platform(host, plats):
    """host 命中哪些已登记平台：最长域优先（更具体），按 key 去重。"""
    hits = [p for p in plats if host == p["domain"] or host.endswith("." + p["domain"])]
    hits.sort(key=lambda p: -len(p["domain"]))
    seen, out = set(), []
    for p in hits:
        if p["key"] not in seen:
            seen.add(p["key"])
            out.append(p)
    return out


def _probe_candidates(items):
    """未登记、未启用、无歧义的候选域：不带 Cookie GET / 看是否 30x 跳登录。

    30x（SSO 拦截）= candidate（候选可桥接）；2xx = reachable；网络失败 = down；
    预算/个数用完的标 unchecked，由页面显示「未探测」。绝不携带任何凭据。
    """
    used, start = 0, time.time()
    for it in items:
        if it["registered"] or it["enabled"] or it["ambiguous"]:
            continue
        if used >= SCAN_LIVE_MAX or time.time() - start > SCAN_LIVE_BUDGET:
            it["liveness"] = "unchecked"
            continue
        used += 1
        try:
            r = _http_get("https://" + it["host"] + "/", timeout=6)
        except (SystemExit, Exception) as e:  # noqa: BLE001  单域失败不影响清单
            r = {"code": None, "err": (str(e).split("\n")[0] or type(e).__name__)[:80]}
        if r["code"] is None:
            it.update(liveness="down", livenessNote=(r.get("err") or "")[:80])
        elif r["code"] in _REDIRECTS:
            it.update(liveness="candidate", livenessNote="30x → 登录页，可桥接")
        else:
            it.update(liveness="reachable", livenessNote=f"HTTP {r['code']}")


def _workbench_profile_dir():
    """工作台专用浏览器 profile（CDP 登录写入的那个库）；未配置回落默认目录。"""
    br = _load_cfg().get("browser") or {}
    root = str(br.get("profileDir") or "").strip() or os.path.join(
        os.path.expanduser("~"), ".open-workbench", "chrome-profile")
    return os.path.join(os.path.expanduser(root), "Default")


def _src_label(s):
    return "%s·%s" % (s.get("browser") or s.get("kind") or "?", s.get("profile") or "Default")


def _scan_host_counts(sources, scopes, active_label=""):
    """多来源 host→条数：同名 host 取各来源最大值（不因多浏览器重复累加）；
    再补 scopes（活跃来源实读）里多来源没覆盖的 host，来源标活跃来源。"""
    counts, src_of = {}, {}
    for s in sources:
        for h, n in (s.get("hostCounts") or {}).items():
            n = int(n or 0)
            counts[h] = max(counts.get(h, 0), n)
            if h not in src_of or n > src_of[h][1]:
                src_of[h] = (_src_label(s), n)
    for _dom, (_cc, rows, _err) in scopes.items():
        cnt = {}
        for h, _n in rows:
            cnt[h] = cnt.get(h, 0) + 1
        for h, n in cnt.items():
            if h not in counts:
                counts[h] = n
                src_of[h] = (active_label, n)
    return counts, src_of, set(scopes)


def _scan_domains(sources, scopes, reg_hosts, enabled_hosts, plats, cap=SCAN_CAP, active_label=""):
    """cookie 库里发现的可接入域清单（host/条数，值不进本模块）：
    platform=命中的已登记平台；ambiguous=命中多个平台需人工确认；
    registered=已登记域或其子域；enabled=开关已启用；source=覆盖该 host 的来源（浏览器·profile）。
    返回 (清单, 命中总数)——超过 cap 时只给前 cap 条，由调用方标 truncated。"""
    counts, src_of, parents = _scan_host_counts(sources, scopes, active_label)
    out, total = [], 0
    for host, n in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0])):
        if host in parents or _SCAN_NOISE_RE.match(host):
            continue
        total += 1
        if len(out) >= cap:
            continue
        hits = _match_platform(host, plats)
        keys = [p["key"] for p in hits]
        out.append({"host": host, "cookieCount": n,
                    "registered": host in reg_hosts or bool(hits),
                    "enabled": host in enabled_hosts,
                    "platform": keys[0] if keys else "",
                    "hits": keys,
                    "ambiguous": len(keys) > 1,
                    "caps": sorted({c for p in hits for c in (p.get("usedBy") or [])})[:10],
                    "source": src_of.get(host, ("", 0))[0]})
    _probe_candidates(out)
    return out, total


def _fill_platform(item, p, scopes, reuse):
    """就地写 status/note：crd / devata 复用扁平键结果（不发请求），其余按 check.kind 现打一次。"""
    chk = p["check"]
    # devata-records 沿用脚本已有的 records API 逻辑，其结果已在扁平 devata 键里
    rk = p["key"] if p["key"] in reuse else ("devata" if chk and chk["kind"] == "devata-records" else None)
    if rk:
        st, note, at = reuse[rk]
        item.update(status=st, note=note, checkedAt=at)
        return
    if not chk:
        item.update(status="unknown", note="未登记判活规格（只报该域 Cookie 条数）")
        return
    base = "https://" + p["domain"]
    cc, _rows, err = scopes.get(_parent_domain(p["domain"])) or (None, [], "cookie 作用域未读取")
    if cc is None:
        # Cookie 库不可用：无凭据探一次可达性——不可达 down，可达 degraded（登录态未能验证）
        r = _http_get(base + chk["path"], timeout=9)
        if r["code"] is None:
            item.update(status="down", note=f"网络层不可达：{r['err']}")
        else:
            item.update(status="degraded",
                        note=f"域名可达（HTTP {r['code']}）；cookie 库不可用（{err}），登录态未验证")
        return
    cookie = cc.cookie_header(base)  # 只在内存拼请求头：不打印、不落盘
    if chk["kind"] == "api":
        st, note = _check_api(base, chk, cookie, p["renew"])
    elif chk["kind"] == "redirect":
        st, note = _check_redirect(base, chk, cookie, p["renew"])
    else:
        st, note = "unknown", f"未识别的判活规格（kind={chk['kind'] or '空'}）"
    item.update(status=st, note=note)


def check_cookie_platforms(snap, crd_sem, plats, reg_hosts=None):
    """快照的 cookie 键：source（cookie 库来源与整体计数）＋ platforms（逐平台判活）＋
    scan（cookie 库里自动发现的可接入域清单，条数降序）。

    扁平键（kunpeng / devata / crd / probes）原样保留——assets/components/core.js、assets/pages/home.js、
    env.html 仍按扁平键消费；本键是 health.html 三类重构里 Cookie 类的输入。
    source 直接复用 kunpeng 项（同一次 cookie 库读取，不重复读盘）。
    reg_hosts：platforms.json 登记域全集（含被开关关闭的）——scan 据此标 registered，
    与「当前正判活的域」（plats）区分。扫描父域并入 scopes：security.cookieDomains 下
    的全部 host 都可被发现，不限于已登记平台的父域。
    """
    if reg_hosts is None:
        reg_hosts = {p["domain"] for p in plats}
    enabled_hosts = {p["domain"] for p in plats}
    kp = snap.get("kunpeng") or {}
    source = {"mode": "chrome", "status": kp.get("status") or "unknown",
              "cookieCount": int(kp.get("cookieCount") or 0),
              "domainCount": int(kp.get("domainCount") or 0),
              "note": kp.get("note") or ""}
    crd_flat = snap.get("crd") or {}
    dev_flat = snap.get("devata") or {}
    reuse = {"crd": (crd_sem, crd_flat.get("note", ""), crd_flat.get("checkedAt") or stamp()),
             "devata": (dev_flat.get("status") or "unknown", dev_flat.get("note", ""),
                        dev_flat.get("checkedAt") or stamp())}

    cfg = _load_cfg()
    sec = _security_domains(cfg)
    scopes, mode = _cookie_scopes([p["domain"] for p in plats] + sec)
    source["mode"] = mode
    active = next((cc for cc, _r, _e in scopes.values() if cc is not None), None)
    source["browser"] = getattr(active, "browser", "") or ""
    source["profile"] = getattr(active, "profile", "") or ""

    sources = []
    if sec or scopes:
        filters = list(dict.fromkeys(sec + [_parent_domain(p["domain"]) for p in plats]))
        try:
            scanned = scan_cookie_sources(filters, _workbench_profile_dir())
        except (SystemExit, Exception) as e:  # noqa: BLE001  扫描失败只降级，不影响判活
            scanned = []
            msg = "扫描失败：" + (str(e).split("\n")[0] or type(e).__name__)[:100]
            source["note"] = (source["note"] + "；" if source["note"] else "") + msg
        sources = [{k: s.get(k) for k in
                    ("browser", "profile", "kind", "status", "cookieCount", "hostCount", "note")}
                   for s in scanned]

    def src_for(domain):
        best = None
        for s in scanned:
            n = sum(v for h, v in (s.get("hostCounts") or {}).items()
                    if h == domain or h.endswith("." + domain))
            if n and (best is None or n > best[0]):
                best = (n, _src_label(s))
        if best:
            return best[1]
        return source["browser"] + "·" + source["profile"] if source["browser"] else mode

    items = []
    active_label = source["browser"] + "·" + source["profile"] if source["browser"] else mode
    for p in plats:
        item = _platform_skeleton(p)
        item["source"] = src_for(p["domain"])
        sc = scopes.get(_parent_domain(p["domain"]))
        if sc:
            item["cookieCount"] = _domain_cookie_count(sc[1], p["domain"])
        try:
            _fill_platform(item, p, scopes, reuse)
        except (SystemExit, Exception) as e:  # noqa: BLE001  逐项隔离：单平台异常不牵连其余平台与整份快照
            msg = (str(e).split("\n")[0] or type(e).__name__)[:120]
            item.update(status="down", note=f"{type(e).__name__}: {msg}")
        items.append(item)
        print(f"      {item['key']:12s} {item['status']:9s} {item['note']}")
    scan = {"domains": [], "sources": [], "cap": SCAN_CAP, "totalHosts": 0,
            "truncated": False, "checkedAt": stamp()}
    if sources or scopes:
        domains, total = _scan_domains(scanned, scopes, reg_hosts, enabled_hosts, plats,
                                       active_label=active_label)
        scan.update(domains=domains, sources=sources, totalHosts=total,
                    truncated=total > len(domains))
    return {"source": source, "platforms": items, "scan": scan}


def main():
    plats_all = load_platforms()
    crd_registered = any(p["key"] == "crd" for p in plats_all)
    aliyun = _is_aliyun_oa()
    print("[1/4] kunpeng cookie + devata API ...")
    snap = check_kunpeng_devata()
    print(f"      kunpeng={snap['kunpeng']['status']} devata={snap['devata']['status']}")

    probes = load_probes()
    print(f"[2/4] 配置探针 x{len(probes)} ...")
    for p in probes:
        st, note = http_probe(p["url"], p["ms"] / 1000)
        snap[p["k"]] = {"status": st, "note": note, "name": p["name"],
                        "fix": p["fix"], "checkedAt": stamp()}
        print(f"      {p['k']:12s} {st:9s} {note}")

    if crd_registered and aliyun:
        print("[3/4] crd（已登记平台）...")
        snap["crd"], crd_sem = check_crd(snap["kunpeng"]["status"] == "ok")
    else:
        why = "未在 platforms 登记 crd 平台" if not crd_registered else "当前 OA 域与登记平台不匹配"
        print(f"[3/4] crd（{why}，跳过）...")
        snap["crd"] = {"status": "unconfigured", "checkedAt": stamp(),
                       "note": why + "，CRD 判活不适用；登录态请以个人中心校验为准"}
        crd_sem = None

    # Cookie 接入开关：integrations.cookie 显式布尔优先（已登记平台可关，扫描发现的新域可开）
    ints = (_load_cfg().get("integrations") or {}).get("cookie") or {}
    if not aliyun:
        # 非内部 OA：只判活落在当前 OA 域内的平台，避免登记了但无关的平台行误报红色
        scan_parents = set(_security_domains(_load_cfg()))
        plats_all = [p for p in plats_all if _parent_domain(p["domain"]) in scan_parents]
    plats = [p for p in plats_all
             if not isinstance(ints.get(p["domain"]), bool) or ints[p["domain"]] is True]
    extra = load_extra_cookie_plats(plats_all)
    reg_hosts = {p["domain"] for p in plats_all}
    allplats = plats + extra
    print(f"[4/4] cookie 平台判活 x{len(allplats)}（platforms.json x{len(plats)} ＋ 开关接入 x{len(extra)}）...")
    cookie = check_cookie_platforms(snap, crd_sem, allplats, reg_hosts)

    doc = {"generatedAt": stamp(), **snap, "cookie": cookie}
    js = "window.__SYS_STATUS__ = " + json.dumps(doc, ensure_ascii=False) + ";"
    atomic_write(OUT, "// Open Workbench · 系统健康快照（由 tools/fetch/gen_sysstatus.py 生成，仅状态/计数，无凭据）\n" + js + "\n")
    # 同一份 doc 再落一份纯 JSON：Node 侧汇总直接 JSON.parse，不用从 .js 里剥 window.__SYS_STATUS__
    atomic_write(OUT_JSON, json.dumps(doc, ensure_ascii=False, indent=1) + "\n")
    print(f"saved {OUT}")
    print(f"saved {OUT_JSON}")
    for k, v in snap.items():
        print(f"  {k:12s} {v['status']:9s} {v.get('note', '')}")
    src = cookie["source"]
    print(f"  {'cookie':12s} {src['status']:9s} {src['note']}")


if __name__ == "__main__":
    main()
