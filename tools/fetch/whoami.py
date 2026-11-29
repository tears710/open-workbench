#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Open Workbench · OA 登录态解析 / 会话校验（由 bridge 登录与「校验」调用；最后一行输出 JSON）。

OA 入口由 profile.login.oaUrl（或 OW_OA_URL）决定，默认 crd.example.com：
  1) 阿里系（example.com / example.com）请求 <oa>/sso/login/user/info，解析 window.USER_INFO；
    入口是登录跳板（login. / sso. 主机，如 login.example.com）时改请求 CRD 的身份接口；
  2) 其它 OA 请求用户填写的链接本身，支持：
     - 页面内 window.USER_INFO（同 1 的白名单字段）
     - JSON 返回体（user / data 包裹，字段见 parse_json_identity）
     - 仅校验可达：解析不到身份时用登录表单里手填的工号 / 显示名
  身份优先于「登录壳」判断：应用页常引用 login.example.com 等字样，不能因此判失效。
  会话失效 → {"ok":false,"code":"expired","note":...}
--parse <file>：只解析本地 HTML/JS 片段里的 USER_INFO（离线自测用）

红线：只输出身份白名单字段与状态，cookie 值不进 stdout / stderr。
"""
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

PHOTO = "https://work.example.com/photo/{id}.220x220.jpg"
DEFAULT_OA = "https://crd.example.com"
DEFAULT_IDENTITY_PATH = "/sso/login/user/info"
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36"
NAME_RE = re.compile(r"^(.*?)\s*[(（]\s*(.*?)\s*[)）]\s*$")
LOGIN_URL_RE = re.compile(r"(^|[/.@_-])(login|signin|sign-in|sso|auth|passport)([/.?=&_-]|$)", re.I)
SSO_HOST_RE = re.compile(r"^(login|signin|sign-in|sso|auth|passport)([.-]|$)", re.I)
LOGIN_BODY = ("sso-civil", "ssoConfig", "login.example.com")
ID_KEYS = ("empId", "employeeId", "employeeNo", "workNo", "jobNumber", "openId", "userId", "uid", "account")
NICK_KEYS = ("nick", "nickName", "nickname", "displayName", "display_name", "userName", "username", "name")
REAL_KEYS = ("realName", "real_name", "fullName", "full_name", "cnName")


def emit(obj):
    print(json.dumps(obj, ensure_ascii=False))


def split_name(name, nick_cn=None):
    """「真名(花名)」→ (realName, nick)；nickNameCn 优先作花名；无括号时整串作真名。"""
    s = str(name or "").strip()
    m = NAME_RE.match(s)
    real, nick = (m.group(1).strip(), m.group(2).strip()) if m else (s, "")
    if nick_cn and str(nick_cn).strip():
        nick = str(nick_cn).strip()
    return real, nick or real


def photo_url(emp_id, template=None):
    """template=None 走阿里预设；空串或缺少 {id} 表示不使用头像模板。"""
    if not emp_id:
        return ""
    t = (PHOTO if template is None else str(template or "")).strip()
    if not t or "{id}" not in t:
        return ""
    return t.replace("{id}", urllib.parse.quote(str(emp_id)))


def parse_identity(ui, avatar_template=None):
    """USER_INFO 白名单标量 → 工作台 user 字段。"""
    emp = str(ui.get("openId") or ui.get("empId") or "").strip()
    real, nick = split_name(ui.get("name"), ui.get("nickNameCn"))
    user = {
        "empId": emp, "nick": nick, "realName": real, "avatar": photo_url(emp, avatar_template),
        "email": ui.get("email") or "", "dept": ui.get("deptName") or "", "deptNo": str(ui.get("deptNo") or ""),
        "job": ui.get("jobName") or "", "isManager": bool(ui.get("isManager")),
        "crdUserId": str(ui.get("id") or ui.get("userId") or ui.get("_id") or ""),
    }
    return {k: v for k, v in user.items() if v not in ("", None)}


def parse_html(html):
    from fetch_okr import js_scalars, SAFE_USER_KEYS  # noqa: E402
    m = re.search(r"window\.USER_INFO\s*=\s*(\{.*?\});", html or "", re.S)
    if not m:
        return None
    scalars = js_scalars(m.group(1))
    return {k: v for k, v in scalars.items() if k in SAFE_USER_KEYS}


def _pick_first(obj, keys):
    for k in keys:
        v = obj.get(k)
        if isinstance(v, (str, int)) and str(v).strip():
            return str(v).strip()
    return ""


def parse_json_identity(obj, host="", avatar_template=None):
    """通用 JSON → user 字段；支持 {user|data|result:{...}} 一至两层包裹。识别不到工号返回 None。"""
    if not isinstance(obj, dict):
        return None
    nodes = [obj]
    for k in ("user", "data", "result", "account"):
        v = obj.get(k)
        if isinstance(v, dict):
            nodes.append(v)
            for k2 in ("user", "profile", "info"):
                if isinstance(v.get(k2), dict):
                    nodes.append(v[k2])
    for node in nodes:
        emp = _pick_first(node, ID_KEYS)
        if not emp:
            continue
        nick = _pick_first(node, NICK_KEYS)
        real = _pick_first(node, REAL_KEYS)
        if not real and nick:
            real, nick2 = split_name(nick)
            nick = nick2
        if avatar_template is None:
            # 公共核心不内置任何组织头像服务：未显式给模板时默认不拼头像
            avatar = ""
        else:
            avatar = photo_url(emp, avatar_template)
        user = {
            "empId": emp, "nick": nick or real or emp, "realName": real or nick or emp,
            "avatar": avatar, "email": _pick_first(node, ("email", "mail")),
            "dept": _pick_first(node, ("dept", "deptName", "department", "orgName")),
            "job": _pick_first(node, ("job", "jobName", "title", "position")),
        }
        return {k: v for k, v in user.items() if v not in ("", None)}
    return None


def _valid_url(url):
    try:
        p = urllib.parse.urlparse(url)
    except ValueError:
        return False
    return p.scheme in ("http", "https") and bool(p.netloc)


def _origin(url):
    p = urllib.parse.urlparse(url)
    return "%s://%s" % (p.scheme, p.netloc)


def _default_check_url(oa):
    p = urllib.parse.urlparse(oa)
    host = (p.hostname or "").lower()
    if (host == "crd.example.com" or host.endswith((".example.com", ".example.com"))) \
            and p.path in ("", "/"):
        if SSO_HOST_RE.match(host):
            return _origin(DEFAULT_OA) + DEFAULT_IDENTITY_PATH
        return _origin(oa) + DEFAULT_IDENTITY_PATH
    return oa


def identify(body, host="", avatar_template=None):
    """页面正文 → (user, 来源)。先认身份再判登录壳：应用页里出现 login.* 字样不算失效。"""
    ui = parse_html(body)
    if ui:
        user = parse_identity(ui, avatar_template)
        if user.get("empId"):
            return user, "user_info"
    if (body or "").lstrip()[:1] in ("{", "["):
        try:
            obj = json.loads(body)
        except ValueError:
            return None, ""
        user = parse_json_identity(obj, host, avatar_template)
        if user:
            return user, "json"
    return None, ""


def _login_redirect(start, final, body=""):
    """跳转到登录页 / 返回登录壳页 → 会话失效。"""
    if final and final != start and LOGIN_URL_RE.search(final):
        return True
    low = (body or "")[:20000].lower()
    return any(m.lower() in low for m in LOGIN_BODY)


def _fallback_identity(profile, env):
    fb = (profile.get("login") or {}).get("fallback") or {}
    emp = str(env.get("OW_LOGIN_EMP") or fb.get("empId") or "").strip()
    if not emp:
        return None
    nick = str(env.get("OW_LOGIN_NICK") or fb.get("nick") or "").strip()
    real = str(env.get("OW_LOGIN_REAL") or fb.get("realName") or "").strip()
    return {"empId": emp, "nick": nick or real or emp, "realName": real or nick or emp}


def whoami(store=None, oa_url=None):
    from fetch_okr import OPENER  # noqa: E402
    # 公共核心只支持个人中心粘贴的共享会话（不含浏览器 Cookie 库读取层）
    from manual_cookies import ManualCookies, read_profile  # noqa: E402
    profile = read_profile() or {}
    login = profile.get("login") or {}
    oa = oa_url or os.environ.get("OW_OA_URL") or login.get("oaUrl") or DEFAULT_OA
    if not _valid_url(oa):
        return {"ok": False, "code": "bad_oa", "note": "OA 系统链接不合法（需 http/https）：" + str(oa)[:120]}
    provider = (os.environ.get("OW_IDENTITY_PROVIDER") or "auto").strip().lower()
    if provider not in ("auto", "oa", "generic"):
        provider = "auto"
    identity_url = (os.environ.get("OW_IDENTITY_URL") or "").strip()
    if identity_url and not _valid_url(identity_url):
        identity_url = ""
    if identity_url:
        check = identity_url
    elif provider == "generic":
        check = oa
    else:
        check = os.environ.get("OW_OA_CHECK_URL") or login.get("checkUrl") or _default_check_url(oa)
    host = urllib.parse.urlparse(oa).hostname or oa
    tpl_env = os.environ.get("OW_AVATAR_TEMPLATE")
    if tpl_env is None:
        internal = host.endswith(("example.com", "example.com"))
        avatar_template = None if internal and provider != "generic" else ""
    else:
        avatar_template = tpl_env.strip()
    st = store or ManualCookies(profile)
    ck = st.cookie_header(check) or st.cookie_header(oa)
    if not ck:
        return {"ok": False, "code": "no_cookie",
                "note": "未取到 %s 的 Cookie：在所选浏览器登录该 OA，或粘贴登录后的会话 Cookie" % host}
    hdrs = {"Cookie": ck, "User-Agent": UA, "Accept": "text/html,application/json;q=0.9,*/*;q=0.8"}
    last = ""
    for _ in range(2):
        req = urllib.request.Request(check, headers=hdrs)
        try:
            with OPENER.open(req, timeout=20) as r:
                body = r.read().decode("utf-8", "ignore")
                final = r.geturl()
        except urllib.error.HTTPError as e:
            loc = e.headers.get("Location", "") if e.headers else ""
            if e.code in (301, 302, 303, 307, 308) and (LOGIN_URL_RE.search(loc) or "login.example.com" in loc):
                return {"ok": False, "code": "expired",
                        "note": "%s 登录态失效（%d → %s）：在浏览器打开 OA 续期，或重新粘贴 Cookie" % (host, e.code, loc[:120])}
            if e.code in (401, 403):
                return {"ok": False, "code": "expired",
                        "note": "%s 登录态失效（HTTP %d）：在浏览器打开 OA 续期，或重新粘贴 Cookie" % (host, e.code)}
            last = f"HTTP {e.code}（{check}）"
            time.sleep(1)
            continue
        except Exception as e:  # noqa: BLE001
            last = f"{type(e).__name__}: {str(e)[:120]}"
            time.sleep(1)
            continue
        user, how = identify(body, host, avatar_template)
        if user:
            return {"ok": True, "user": user, "verified": how, "oa": oa}
        if _login_redirect(check, final, body):
            return {"ok": False, "code": "expired",
                    "note": "%s 登录态失效（返回登录页）：在浏览器打开 OA 续期，或重新粘贴 Cookie" % host}
        fb = _fallback_identity(profile, os.environ)
        if fb:
            return {"ok": True, "user": fb, "verified": "manual", "oa": oa,
                    "note": "OA 页面可达；未解析出身份字段，使用手填身份"}
        return {"ok": False, "code": "no_identity",
                "note": "%s 可访问但未解析出身份：请填写工号 / 显示名后重试" % host}
    return {"ok": False, "code": "network", "note": "%s 请求失败：%s" % (host, last)}


def main(argv):
    if "--parse" in argv:
        fp = argv[argv.index("--parse") + 1]
        with open(fp, encoding="utf-8") as f:
            ui = parse_html(f.read())
        tpl_env = os.environ.get("OW_AVATAR_TEMPLATE")
        emit({"ok": bool(ui), "user": parse_identity(ui, tpl_env.strip() if tpl_env is not None else None) if ui else None})
        return
    oa = None
    if "--oa" in argv:
        oa = argv[argv.index("--oa") + 1]
    try:
        emit(whoami(oa_url=oa))
    except SystemExit as e:
        emit({"ok": False, "code": "no_store", "note": str(e)[:200]})
    except PermissionError:
        emit({"ok": False, "code": "permission", "note": "读取浏览器 Cookies 被拒：需授予终端 / Node「完全磁盘访问权限」，或改用手工 Cookie"})
    except Exception as e:  # noqa: BLE001
        emit({"ok": False, "code": "error", "note": f"{type(e).__name__}: {str(e)[:160]}"})


if __name__ == "__main__":
    main(sys.argv[1:])
