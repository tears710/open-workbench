#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Open Workbench · 个人中心会话 Cookie（公共核心唯一的 Cookie 来源）。

公共核心不包含浏览器 Cookie 库读取层：只支持用户在个人中心粘贴的共享会话，
按 profile.json 的 `session`（或旧版按域 `cookies`）解析，供 whoami 等取数脚本在
内存里拼请求头。值不打印、不落盘。

用法：
    from manual_cookies import ManualCookies, read_profile, parse_cookie_text
    st = ManualCookies(read_profile())
    header = st.cookie_header("https://oa.example.com/")
"""
import json
import os
import urllib.parse

PROFILE_ENV = "OW_PROFILE_FILE"


class CookieError(Exception):
    """会话缺失 / 无法解析。"""


def read_profile(path=None):
    """读 bridge 注入的 profile.json（OW_PROFILE_FILE），缺失或损坏时返回空 dict。"""
    fp = path or os.environ.get(PROFILE_ENV) or ""
    if not fp:
        return {}
    try:
        with open(fp, encoding="utf-8") as f:
            doc = json.load(f)
        return doc if isinstance(doc, dict) else {}
    except (OSError, ValueError):
        return {}


def parse_cookie_text(text):
    """三种粘贴格式 → [(name, value)]：请求头 / 分号对 / DevTools JSON 数组。"""
    s = str(text or "").strip()
    if not s:
        return []
    if s[:1] in ("[", "{"):
        try:
            doc = json.loads(s)
        except ValueError:
            doc = None
        if isinstance(doc, dict):
            doc = doc.get("cookies") if isinstance(doc.get("cookies"), list) else [doc]
        if isinstance(doc, list):
            out = []
            for item in doc:
                if not isinstance(item, dict):
                    continue
                name = str(item.get("name") or "").strip()
                if not name:
                    continue
                out.append((name, str(item.get("value") if item.get("value") is not None else "")))
            return out
    if s.lower().startswith("cookie:"):
        s = s[7:]
    out, seen = [], set()
    for part in s.replace("\n", ";").split(";"):
        if "=" not in part:
            continue
        name, value = part.split("=", 1)
        name = name.strip()
        if not name or name in seen:
            continue
        seen.add(name)
        out.append((name, value.strip()))
    return out


def _host_of(url):
    return str(urllib.parse.urlparse(str(url or "")).hostname or "").lower()


def _domain_covers(domain, host):
    d = str(domain or "").lower().lstrip(".")
    return bool(d and host) and (host == d or host.endswith("." + d))


class ManualCookies:
    """个人中心粘贴的会话：优先共享 session（可带 domains 后缀），回退旧版按域存储。"""

    def __init__(self, profile=None):
        self.profile = profile if isinstance(profile, dict) else {}
        self.session_pairs = []
        self.domains = []
        self.by_domain = {}
        session = self.profile.get("session") if isinstance(self.profile.get("session"), dict) else {}
        if session.get("value"):
            self.session_pairs = parse_cookie_text(session.get("value"))
            self.domains = [str(d).strip().lower().lstrip(".")
                            for d in (session.get("domains") or []) if str(d).strip()]
        cookies = self.profile.get("cookies")
        if isinstance(cookies, dict):
            for domain, item in cookies.items():
                value = item.get("value") if isinstance(item, dict) else item
                pairs = parse_cookie_text(value)
                if pairs:
                    self.by_domain[str(domain).strip().lower().lstrip(".")] = pairs

    def cookie_header(self, url):
        host = _host_of(url)
        if not host:
            return ""
        picked = []
        if self.session_pairs:
            if not self.domains or any(_domain_covers(d, host) for d in self.domains):
                picked.extend(self.session_pairs)
        for domain, pairs in self.by_domain.items():
            if _domain_covers(domain, host):
                picked.extend(pairs)
        seen, out = set(), []
        for name, value in picked:
            if name in seen or any(ch in value for ch in ";\r\n\0"):
                continue
            seen.add(name)
            out.append("%s=%s" % (name, value))
        return "; ".join(out)

    def xsrf_token(self, url):
        for name, value in parse_cookie_text(self.cookie_header(url)):
            if name.upper().replace("_", "-") in ("XSRF-TOKEN", "XSRF", "CSRF-TOKEN"):
                return value
        return ""

    def load(self, host_filter=None, force=False):  # noqa: ARG002  与旧接口对齐，公共核心不扫描浏览器库
        raise CookieError("公共核心不含浏览器 Cookie 库：仅支持个人中心粘贴的会话")