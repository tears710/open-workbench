#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Open Workbench · BUC 身份解析 / 共享会话校验（由 bridge 登录与「校验」调用；最后一行输出 JSON）。

默认：用 sa_cookies.cookie_store()（OW_PROFILE_FILE 指定来源）请求 CRD /sso/login/user/info，
      从 window.USER_INFO 白名单抽取身份 → {"ok":true,"user":{empId,nick,realName,avatar,email,dept,...}}
      会话失效 → {"ok":false,"code":"expired","note":...}
内网平台共用一份 BUC 会话 Cookie，CRD 身份接口通过即视为全部平台会话有效，不再逐平台探测。
--parse <file>：只解析本地 HTML/JS 片段里的 USER_INFO（离线自测用）

红线：只输出身份白名单字段与状态，cookie 值不进 stdout / stderr。
"""
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

PHOTO = "https://work.example.com/photo/{}.220x220.jpg"
CRD = "https://crd.example.com"
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36"
NAME_RE = re.compile(r"^(.*?)\s*[(（]\s*(.*?)\s*[)）]\s*$")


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


def photo_url(emp_id):
    return PHOTO.format(emp_id) if emp_id else ""


def parse_identity(ui):
    """USER_INFO 白名单标量 → 工作台 user 字段。"""
    emp = str(ui.get("openId") or ui.get("empId") or "").strip()
    real, nick = split_name(ui.get("name"), ui.get("nickNameCn"))
    user = {
        "empId": emp, "nick": nick, "realName": real, "avatar": photo_url(emp),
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


def whoami(store=None):
    from fetch_okr import OPENER, SESSION_EXPIRED  # noqa: E402
    from sa_cookies import cookie_store  # noqa: E402
    st = store or cookie_store()
    ck = st.cookie_header(CRD)
    if not ck:
        return {"ok": False, "code": "no_cookie", "note": "未取到 crd.example.com 的 Cookie：Chrome 未登录 CRD，或手工 Cookie 未填"}
    hdrs = {"Cookie": ck, "User-Agent": UA, "Accept": "text/html,application/json"}
    last = ""
    for _ in range(2):
        req = urllib.request.Request(CRD + "/sso/login/user/info", headers=hdrs)
        try:
            with OPENER.open(req, timeout=20) as r:
                body = r.read().decode("utf-8", "ignore")
        except urllib.error.HTTPError as e:
            loc = e.headers.get("Location", "") if e.headers else ""
            if e.code in (301, 302, 303, 307, 308) and "login.example.com" in loc:
                return {"ok": False, "code": "expired", "note": "BUC 会话失效（302 → login.example.com）：" + SESSION_EXPIRED.split("：", 1)[-1]}
            last = f"HTTP {e.code}"
            time.sleep(1)
            continue
        except Exception as e:  # noqa: BLE001
            last = f"{type(e).__name__}: {str(e)[:120]}"
            time.sleep(1)
            continue
        if "ssoConfig" in body or "sso-civil" in body:
            return {"ok": False, "code": "expired", "note": "BUC 会话失效（返回 SSO 登录页）：在该 Chrome profile 打开 crd.example.com 续期，或重新粘贴 Cookie"}
        ui = parse_html(body)
        if not ui:
            return {"ok": False, "code": "no_user_info", "note": "CRD 页面内未找到 window.USER_INFO（接口变更或会话异常）"}
        user = parse_identity(ui)
        if not user.get("empId"):
            return {"ok": False, "code": "no_emp", "note": "USER_INFO 中无 openId（工号）"}
        return {"ok": True, "user": user}
    return {"ok": False, "code": "network", "note": "CRD 请求失败：" + last}


def main(argv):
    if "--parse" in argv:
        fp = argv[argv.index("--parse") + 1]
        with open(fp, encoding="utf-8") as f:
            ui = parse_html(f.read())
        emit({"ok": bool(ui), "user": parse_identity(ui) if ui else None})
        return
    try:
        emit(whoami())
    except SystemExit as e:
        emit({"ok": False, "code": "no_store", "note": str(e)[:200]})
    except PermissionError:
        emit({"ok": False, "code": "permission", "note": "读取 Chrome Cookies 被拒：需授予终端 / Node「完全磁盘访问权限」，或改用手工 Cookie"})
    except Exception as e:  # noqa: BLE001
        emit({"ok": False, "code": "error", "note": f"{type(e).__name__}: {str(e)[:160]}"})


if __name__ == "__main__":
    main(sys.argv[1:])
