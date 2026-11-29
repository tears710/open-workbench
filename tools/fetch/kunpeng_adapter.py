#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Open Workbench · 客户经营（鲲鹏 CRM / devata）可选集成的唯一接入点。

核心层（登录、Cookie、判活、OKR 等）不依赖 kunpeng_ecid；只有客户池 / 画像 / PPL /
资源预测这些能力从这里取模块。安装方式（任一）：
  · ~/.qoder/skills/kunpeng-ecid-mcp/kunpeng_ecid.py（Qoder Skill 安装）
  · ~/.qoderwork/tools/kunpeng-ecid/kunpeng_ecid.py
  · config.json bins.kunpengTools 指向所在目录（env OW_KUNPENG_TOOLS）

缺失时抛出带修复指引的 SystemExit——只影响调用方的这一项能力，不影响核心功能。
"""
import sys

TOOL_HINT = ("请安装鲲鹏工具包（~/.qoder/skills/kunpeng-ecid-mcp），"
             "或在系统设置 config.json 的 bins.kunpengTools 指向 kunpeng_ecid.py 所在目录")

_KP = None


def kunpeng_candidates():
    import os
    out = []
    if os.environ.get("OW_KUNPENG_TOOLS"):
        out.append(os.path.expanduser(os.environ["OW_KUNPENG_TOOLS"]))
    out.append(os.path.expanduser("~/.qoder/skills/kunpeng-ecid-mcp"))
    out.append(os.path.expanduser("~/.qoderwork/tools/kunpeng-ecid"))
    return out


def _has(mod, dotted):
    obj = mod
    for part in dotted.split("."):
        obj = getattr(obj, part, None)
        if obj is None:
            return False
    return True


def load_kunpeng(require=None):
    """导入 kunpeng_ecid 并返回模块（require 为必需属性，如 KunpengEcidClient.project_search）。"""
    import os
    global _KP
    if _KP is not None and (not require or _has(_KP, require)):
        return _KP
    tried = []
    for cand in kunpeng_candidates():
        if not os.path.exists(os.path.join(cand, "kunpeng_ecid.py")):
            continue
        tried.append(cand)
        sys.modules.pop("kunpeng_ecid", None)
        sys.path.insert(0, cand)
        try:
            import kunpeng_ecid  # noqa: E402
        except ImportError as e:  # noqa: F401  依赖缺失（如 cryptography）继续找下一个候选
            sys.path.remove(cand)
            continue
        if require and not _has(kunpeng_ecid, require):
            sys.path.remove(cand)
            sys.modules.pop("kunpeng_ecid", None)
            continue
        _KP = kunpeng_ecid
        return _KP
    need = "（需支持 %s）" % require if require else ""
    raise SystemExit("[x] 未找到 kunpeng_ecid 模块%s；已查找：%s。%s"
                     % (need, ", ".join(tried) or ", ".join(kunpeng_candidates()), TOOL_HINT))


class _TwoChannel:
    """主通道（Chrome 库）失败时切自有浏览器通道（kunpeng BrowserCookies），保持 CookieStore 接口。"""

    def __init__(self, primary, browser):
        self._primary = primary
        self._browser = browser
        self.channel = None
        self.source = getattr(primary, "source", None)

    def load(self, host_filter=None, force=False):
        try:
            rows = self._primary.load(host_filter=host_filter, force=force)
            self.channel = "chrome-db"
            return rows
        except Exception:  # noqa: BLE001  未授权 / 库不存在 / Keychain 失败 → 自有浏览器
            self.channel = "browser-profile"
            return self._browser.load(host_filter=host_filter, force=force)

    def cookie_header(self, url):
        self.load()
        store = self._primary if self.channel == "chrome-db" else self._browser
        return store.cookie_header(url)

    def xsrf_token(self, url):
        self.load()
        store = self._primary if self.channel == "chrome-db" else self._browser
        return store.xsrf_token(url)


def fallback_store(profile=None):
    """客户经营脚本专用：Chrome 库 → 自有浏览器（CDP）双通道 Cookie。"""
    raise RuntimeError("[x] 当前构建不含浏览器 Cookie 提取层，请改用带本机工具的构建")
    base = cookie_store(profile)
    kp = load_kunpeng()
    fb = getattr(kp, "FallbackCookies", None)
    if fb is not None:
        try:
            return fb(chrome=base)
        except Exception:  # noqa: BLE001  仅构造自有浏览器通道失败时退回本地双通道包装
            pass
    return _TwoChannel(base, kp.BrowserCookies())


def client(cookie_store=None, **kwargs):
    """客户经营客户端：kunpeng KunpengEcidClient（默认挂双通道 Cookie）。"""
    kp = load_kunpeng(require="KunpengEcidClient.project_search")
    return kp.KunpengEcidClient(cookie_store or fallback_store(), **kwargs)


def check():
    """模块自检（doctor 可选调用）：返回 {ok, note}。"""
    try:
        kp = load_kunpeng()
    except SystemExit as e:
        return {"ok": False, "note": str(e).split("\n")[0][:160]}
    missing = [n for n in ("KunpengEcidClient.project_search", "BEHAVIOR_RANKING_BODY",
                           "RECRUIT_FIELDS", "VALUE_FIELDS") if not _has(kp, n)]
    if missing:
        return {"ok": False, "note": "版本漂移：缺 " + ", ".join(missing)}
    return {"ok": True, "note": "模块完整"}
