"""阶段 3 Python 修复的离线用例：FY 周期定位（阿里财年 4 月起算 + env 覆盖）、
核心 cookie 层与 kunpeng 可选集成的解耦（工具链缺失时核心登录/判活照常）、快照原子写。

运行：python3 test/test_python_correctness.py -v（npm test 经 test/python_correctness.test.js 调起）
"""
import base64
import datetime
import hashlib
import json
import os
import pathlib
import sqlite3
import struct
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools", "fetch"))

import chrome_cookies  # noqa: E402
import fetch_okr  # noqa: E402
import gen_sysstatus  # noqa: E402
import kunpeng_adapter  # noqa: E402
import oa_discover  # noqa: E402
import ppl_fetch  # noqa: E402
import sa_cookies  # noqa: E402
import whoami  # noqa: E402


class CurrentFy(unittest.TestCase):
    """阿里财年：FY27 = 2026-04-01 ~ 2027-03-31。"""

    def test_boundaries(self):
        cases = [
            (datetime.datetime(2026, 3, 31), "FY26"),
            (datetime.datetime(2026, 4, 1), "FY27"),
            (datetime.datetime(2026, 10, 11), "FY27"),
            (datetime.datetime(2027, 1, 15), "FY27"),
            (datetime.datetime(2027, 3, 31), "FY27"),
            (datetime.datetime(2027, 4, 1), "FY28"),
            (datetime.datetime(2025, 12, 31), "FY26"),
        ]
        for d, want in cases:
            self.assertEqual(fetch_okr.current_fy(d), want, str(d))

    def test_default_is_today(self):
        t = datetime.datetime.now()
        self.assertEqual(fetch_okr.current_fy(), fetch_okr.current_fy(t))

    def test_env_override(self):
        old = os.environ.get("OW_OKR_PERIOD")
        try:
            os.environ["OW_OKR_PERIOD"] = " fy26 "
            self.assertEqual(fetch_okr.current_fy(), "FY26")
            os.environ["OW_OKR_PERIOD"] = "FY25"
            self.assertEqual(fetch_okr.current_fy(datetime.datetime(2026, 10, 11)), "FY25")
        finally:
            if old is None:
                os.environ.pop("OW_OKR_PERIOD", None)
            else:
                os.environ["OW_OKR_PERIOD"] = old


class AtomicWrite(unittest.TestCase):
    """tmp + os.replace：进程中断不产生半截快照，成功后无 .tmp 残留。"""

    def test_write_and_no_tmp_left(self):
        with tempfile.TemporaryDirectory() as d:
            fp = os.path.join(d, "snap.js")
            gen_sysstatus.atomic_write(fp, "window.__X__ = 1;")
            with open(fp, encoding="utf-8") as f:
                self.assertEqual(f.read(), "window.__X__ = 1;")
            self.assertEqual(os.listdir(d), ["snap.js"])

    def test_overwrite(self):
        with tempfile.TemporaryDirectory() as d:
            fp = os.path.join(d, "snap.json")
            gen_sysstatus.atomic_write(fp, '{"a":1}')
            gen_sysstatus.atomic_write(fp, '{"a":2}')
            with open(fp, encoding="utf-8") as f:
                self.assertEqual(json.load(f), {"a": 2})


class ChromeCookieDecrypt(unittest.TestCase):
    """核心 cookie 层自带 AES-128-CBC 解密（纯标准库，不依赖 kunpeng_ecid / cryptography）。"""

    # FIPS-197 附录 C.1：key 000102…0f，密文 69c4…c55a → 明文 001122…eeff
    def test_aes_known_answer(self):
        key = bytes.fromhex("000102030405060708090a0b0c0d0e0f")
        ct = bytes.fromhex("69c4e0d86a7b0430d8cdb78070b4c55a")
        self.assertEqual(chrome_cookies._decrypt_block(ct, chrome_cookies._expand_key(key)).hex(),
                         "00112233445566778899aabbccddeeff")
        self.assertEqual(chrome_cookies.aes128_cbc_decrypt(key, ct, iv=b"\0" * 16).hex(),
                         "00112233445566778899aabbccddeeff")

    def test_chrome_value_unwrap(self):
        # 由 cryptography 生成的 fixture（key = pbkdf2('test-password', 'saltysalt', 1003)）：
        # 明文 = sha256(host) 前缀 + fixture-value-42 + PKCS7
        key = hashlib.pbkdf2_hmac("sha1", b"test-password", b"saltysalt", 1003, 16)
        ct = base64.b64decode(
            "Gqa0drvLCOJesoeEK5vHeJ0mjeQu3Vw5DiWV48aDwSZP0sfeMHXWVwM3PpDL0tpIQPNf7PXbxl+4v3ByV7015Q==")
        self.assertEqual(chrome_cookies.decrypt_value(b"v10" + ct, key, ".example.com"),
                         "fixture-value-42")
        self.assertEqual(chrome_cookies.decrypt_value(b"v20xx", key, ".example.com"), "")


class ChromeDbRead(unittest.TestCase):
    """端到端：Chrome Cookies 表 → host 过滤 → v10 解密 → cookie_header。"""

    def test_read_fixture_db(self):
        import sqlite3
        key = hashlib.pbkdf2_hmac("sha1", b"test-password", b"saltysalt", 1003, 16)
        ct = base64.b64decode(
            "Gqa0drvLCOJesoeEK5vHeJ0mjeQu3Vw5DiWV48aDwSZP0sfeMHXWVwM3PpDL0tpIQPNf7PXbxl+4v3ByV7015Q==")
        with tempfile.TemporaryDirectory() as d:
            db = os.path.join(d, "Cookies")
            con = sqlite3.connect(db)
            con.execute("CREATE TABLE cookies (host_key TEXT, name TEXT, encrypted_value BLOB, value TEXT)")
            con.execute("INSERT INTO cookies VALUES (?,?,?,?)",
                        (".example.com", "BUC_SESSION", b"v10" + ct, ""))
            con.execute("INSERT INTO cookies VALUES (?,?,?,?)",
                        ("other.example.com", "X", b"", "plain"))
            con.commit()
            con.close()
            saved = chrome_cookies._master_key
            try:
                chrome_cookies._master_key = lambda *a: key
                cc = chrome_cookies.ChromeCookies(cookie_db=db)
                rows = cc.load("example.com", force=True)
                self.assertEqual(rows, [(".example.com", "BUC_SESSION", "fixture-value-42")])
                self.assertEqual(cc.cookie_header("https://crd.example.com/x"),
                                 "BUC_SESSION=fixture-value-42")
            finally:
                chrome_cookies._master_key = saved


class DevataProbe(unittest.TestCase):
    """健康快照的 devata 探活由核心实现（urllib），不依赖 kunpeng 客户端。"""

    class _Store:
        def __init__(self, ck="a=1"):
            self.ck = ck

        def cookie_header(self, url):
            return self.ck

        def xsrf_token(self, url):
            return "tok"

    def _probe(self, resp):
        saved = gen_sysstatus._http_get
        try:
            gen_sysstatus._http_get = lambda *a, **k: resp
            return gen_sysstatus._devata_probe(self._Store(), {"groupId": 1, "poolId": 2, "viewId": 3})
        finally:
            gen_sysstatus._http_get = saved

    def test_json_ok(self):
        st, note = self._probe({"code": 200, "body": b'{"records":[],"total":0}', "err": None})
        self.assertEqual(st, "ok")
        self.assertIn("JSON", note)

    def test_challenge_page_is_expired(self):
        st, _ = self._probe({"code": 200, "body": b"<html>sso-civil preLogin</html>", "err": None})
        self.assertEqual(st, "expired")

    def test_network_failure_is_down(self):
        st, _ = self._probe({"code": None, "body": b"", "err": "timeout"})
        self.assertEqual(st, "down")

    def test_empty_cookie_is_expired(self):
        saved = gen_sysstatus._http_get
        try:
            gen_sysstatus._http_get = lambda *a, **k: self.fail("无 cookie 不应发请求")
            st, _ = gen_sysstatus._devata_probe(self._Store(ck=""), {"groupId": 1, "poolId": 2, "viewId": 3})
            self.assertEqual(st, "expired")
        finally:
            gen_sysstatus._http_get = saved


class CoreWithoutKunpeng(unittest.TestCase):
    """kunpeng_ecid 是可选集成：缺失时核心 cookie / 登录 / 健康快照不受影响，
    只有客户经营脚本经 kunpeng_adapter 拿到带修复指引的失败。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.saved = {k: os.environ.get(k) for k in ("HOME", "OW_KUNPENG_TOOLS", "OW_PROFILE_FILE")}
        os.environ["HOME"] = self.tmp.name
        os.environ["OW_KUNPENG_TOOLS"] = os.path.join(self.tmp.name, "no-such-kunpeng")
        os.environ.pop("OW_PROFILE_FILE", None)
        sa_cookies._KP = None
        kunpeng_adapter._KP = None
        sys.modules.pop("kunpeng_ecid", None)

    def tearDown(self):
        for k, v in self.saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        self.tmp.cleanup()
        kunpeng_adapter._KP = None

    def test_core_store_does_not_need_kunpeng(self):
        store = sa_cookies.cookie_store()
        self.assertIsInstance(store, chrome_cookies.ChromeCookies)
        self.assertEqual(store.source, "chrome")

    def test_health_snapshot_survives(self):
        # 隔离 HOME 后没有 Chrome 库 / devata 配置：kunpeng 键如实报未配置，devata 标 unconfigured
        out = gen_sysstatus.check_kunpeng_devata()
        self.assertIn(out["kunpeng"]["status"], ("down", "unconfigured"))
        self.assertEqual(out["devata"]["status"], "unconfigured")

    def test_adapter_gives_actionable_failure(self):
        with self.assertRaises(SystemExit) as ctx:
            kunpeng_adapter.load_kunpeng()
        self.assertIn("kunpeng_ecid", str(ctx.exception))
        self.assertIn("kunpengTools", str(ctx.exception))
        self.assertFalse(kunpeng_adapter.check()["ok"])

    def test_manual_profile_works_without_kunpeng(self):
        prof = {"source": {"mode": "manual"},
                "session": {"value": "a=1; b=2", "domains": ["example.com"]}}
        store = sa_cookies.cookie_store(profile=prof)
        self.assertEqual(store.source, "manual")
        self.assertEqual(store.cookie_header("https://crd.example.com/x"), "a=1; b=2")

    def test_cdp_mode_uses_snapshot_like_manual(self):
        prof = {"source": {"mode": "cdp"},
                "session": {"value": "ticket=1; csrf=2", "domains": ["example.com"]}}
        store = sa_cookies.cookie_store(profile=prof)
        self.assertEqual(store.source, "manual")
        self.assertEqual(store.cookie_header("https://crd.example.com/x"), "ticket=1; csrf=2")


class OaDomainAwareHealth(unittest.TestCase):
    """系统健康的 OA 域自适应：个人中心自定义 OA 链接 / 域名后，cookie 扫描与判活
    跟随该域；核心默认不内置任何组织域，未配置即空。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.saved = {k: os.environ.get(k) for k in ("OW_PROFILE_FILE", "OW_OA_URL")}
        os.environ.pop("OW_OA_URL", None)
        self.prof = os.path.join(self.tmp.name, "profile.json")
        os.environ["OW_PROFILE_FILE"] = self.prof

    def tearDown(self):
        for k, v in self.saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        self.tmp.cleanup()

    def _write(self, login):
        with open(self.prof, "w", encoding="utf-8") as f:
            json.dump({"user": {"empId": "u1"}, "login": login}, f)

    def test_custom_oa_domains_drive_scan(self):
        self._write({"oaUrl": "https://sso.corp.example.com/login",
                     "domains": [".Corp.Example.com", "corp.example.com", "bad"]})
        self.assertEqual(gen_sysstatus._oa_domains(), ["corp.example.com"])
        self.assertFalse(gen_sysstatus._is_aliyun_oa())
        self.assertEqual(gen_sysstatus._security_domains({}), ["corp.example.com"])

    def test_registered_platform_matches_configured_oa(self):
        self._write({"oaUrl": "https://login.example.com",
                     "domains": ["example.com", "example.com"]})
        self.assertEqual(gen_sysstatus._security_domains({}),
                         ["example.com", "example.com"])
        orig = gen_sysstatus.load_platforms
        gen_sysstatus.load_platforms = lambda fp=None: [{"key": "crd", "domain": "crd.example.com"}]
        try:
            self.assertTrue(gen_sysstatus._is_aliyun_oa())
        finally:
            gen_sysstatus.load_platforms = orig

    def test_no_profile_has_no_default_domains(self):
        self.assertFalse(os.path.exists(self.prof))
        self.assertFalse(gen_sysstatus._is_aliyun_oa())
        self.assertEqual(gen_sysstatus._security_domains({}), [])


class PplLoginChallengeHeal(unittest.TestCase):
    """PPL 登录挑战自愈：主通道被挑战（cookie 读得到但 SSO 过期，FallbackCookies 不会切换）
    → 切 BrowserCookies 续期重拉；非挑战类错误不触发自愈；自愈再失败时给出双通道合并报错。"""

    class _Store:
        def __init__(self, sink):
            self.sink = sink

        def load(self, force=False):
            self.sink["heal_loads"] += 1

    class _KP:
        def __init__(self, sink):
            self.sink = sink

        def BrowserCookies(self):  # noqa: N802 模拟 kunpeng 模块的类名风格
            return PplLoginChallengeHeal._Store(self.sink)

    def _run(self, first_error, second_error=None):
        """主通道抛 first_error，自愈后第二通道抛 second_error（None 则成功）；返回 (落盘数据或 None, sink, SystemExit 消息或 None)。"""
        sink = {"clients": [], "heal_loads": 0}

        class FakeClient:
            def __init__(self, store):
                sink["clients"].append(store)

            def project_search(self, view_id=None, state=None, page=1, size=100):
                err = first_error if len(sink["clients"]) == 1 else second_error
                if err:
                    raise RuntimeError(err)
                return {"rows": [{"projectName": "P1"}], "total": 1}

        saved = {n: getattr(ppl_fetch, n) for n in ("load_kunpeng", "fallback_store", "_load_kunpeng", "load_config", "pool_index", "OUT")}
        with tempfile.TemporaryDirectory() as d:
            out = pathlib.Path(d) / "ppl_records.json"
            try:
                ppl_fetch.load_kunpeng = lambda: FakeClient
                ppl_fetch.fallback_store = lambda: FakeClient
                ppl_fetch._load_kunpeng = lambda: PplLoginChallengeHeal._KP(sink)
                ppl_fetch.load_config = lambda: {"ppl": {"viewId": 1, "max": 10, "states": ["normal"]}}
                ppl_fetch.pool_index = lambda: []
                ppl_fetch.OUT = out
                data, exit_msg = None, None
                try:
                    ppl_fetch.main()
                    data = json.loads(out.read_text(encoding="utf-8"))
                except SystemExit as e:
                    exit_msg = str(e)
                return data, sink, exit_msg
            finally:
                for n, v in saved.items():
                    setattr(ppl_fetch, n, v)

    def test_challenge_triggers_browser_heal(self):
        data, sink, exit_msg = self._run("BUC 网关返回登录挑战页 (HTTP 200): https://x —— 请刷新登录态")
        self.assertIsNone(exit_msg)
        self.assertEqual(sink["heal_loads"], 1, "应经 BrowserCookies.load(force=True) 续期一次")
        self.assertEqual(len(sink["clients"]), 2, "挑战后应换通道重拉一轮")
        self.assertEqual(len(data), 1, "自愈后应正常落盘")

    def test_heal_failure_reports_both_channels(self):
        data, sink, exit_msg = self._run("SSO 登录态失效 (登录挑战页): https://x",
                                         second_error="BUC 网关返回登录挑战页 (HTTP 200): https://x")
        self.assertIsNone(data)
        self.assertEqual(sink["heal_loads"], 1)
        self.assertIsNotNone(exit_msg)
        self.assertIn("主通道", exit_msg)
        self.assertIn("自愈通道", exit_msg)

    def test_non_challenge_error_does_not_heal(self):
        with self.assertRaises(RuntimeError) as cm:
            self._run("接口返回非 JSON (HTTP 500): https://x | boom")
        # _run 内部把非挑战错误原样抛出（自愈分支外的 raise）
        self.assertIn("非 JSON", str(cm.exception))


class BrowserSelect(unittest.TestCase):
    """多浏览器：id 规范化与数据目录映射，供 profile.source.browser 选择。"""

    def test_aliases(self):
        self.assertEqual(chrome_cookies.browser_name("msedge"), "edge")
        self.assertEqual(chrome_cookies.browser_name("Brave-Browser"), "brave")
        self.assertEqual(chrome_cookies.browser_name("CHROME"), "chrome")
        self.assertIsNone(chrome_cookies.browser_name("safari"))

    def test_roots(self):
        self.assertTrue(chrome_cookies.browser_root("edge").endswith("Microsoft Edge"))
        self.assertTrue(chrome_cookies.browser_root("vivaldi").endswith("Vivaldi"))
        self.assertIsNone(chrome_cookies.browser_root("unknown"))

    def test_profile_cookie_db_supports_network_dir(self):
        """Chrome 96+ 的 Cookies 在 <profile>/Network/ 下，旧布局仍优先。"""
        with tempfile.TemporaryDirectory() as d:
            self.assertIsNone(chrome_cookies._profile_cookie_db(d))
            os.makedirs(os.path.join(d, "Network"))
            net = os.path.join(d, "Network", "Cookies")
            open(net, "w").close()
            self.assertEqual(chrome_cookies._profile_cookie_db(d), net)
            old = os.path.join(d, "Cookies")
            open(old, "w").close()
            self.assertEqual(chrome_cookies._profile_cookie_db(d), old)

    def test_unknown_browser_is_actionable(self):
        saved = os.environ.pop("OW_CHROME_COOKIE_DB", None)
        try:
            if os.name == "nt":
                self.skipTest("Windows 走 DPAPI 分支")
            with self.assertRaises(chrome_cookies.CookieError) as cm:
                chrome_cookies._find_db("Default", "safari")
            self.assertIn("未知浏览器", str(cm.exception))
        finally:
            if saved is not None:
                os.environ["OW_CHROME_COOKIE_DB"] = saved


class CustomHostFilters(unittest.TestCase):
    """非阿里 OA：host_filters 随 profile.login.domains 下发，读取不再只认内网后缀。"""

    class _Store(chrome_cookies.CookieStore):
        def __init__(self, **kw):
            super().__init__(**kw)
            self.seen = None

        def _fetch(self, host_filter):
            self.seen = host_filter
            return [(host_filter[0], "S", "1")]

    def test_default_and_custom(self):
        d = self._Store()
        d.load()
        self.assertEqual(d.seen, chrome_cookies.COOKIE_HOST_FILTERS)
        c = self._Store(host_filters=("corp.example.com",))
        self.assertEqual(c.load(), [("corp.example.com", "S", "1")])
        self.assertEqual(c.seen, ("corp.example.com",))


class WhoamiGenericOa(unittest.TestCase):
    """通用 OA：OA 链接由 profile.login 决定；支持 USER_INFO / JSON / 仅可达+手填身份；
    跳登录页 / 401 判失效；cookie 值不出现在返回文本里。"""

    class _Store:
        def __init__(self, cookie="S=secret-cookie"):
            self.cookie = cookie

        def cookie_header(self, url):
            return self.cookie

    class _Resp:
        def __init__(self, body, url):
            self.body = body.encode("utf-8")
            self.url = url

        def read(self):
            return self.body

        def geturl(self):
            return self.url

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    class _Opener:
        def __init__(self, resp=None, error=None):
            self.resp, self.error = resp, error
            self.req = None

        def open(self, req, timeout=10):
            self.req = req
            if self.error:
                raise self.error
            return self.resp

    def _run(self, oa, body="", final=None, cookie="S=secret-cookie", login=None, error=None):
        with tempfile.TemporaryDirectory() as d:
            prof = {"version": 1, "user": {}, "login": dict({"oaUrl": oa}, **(login or {}))}
            fp = os.path.join(d, "profile.json")
            with open(fp, "w", encoding="utf-8") as f:
                json.dump(prof, f)
            saved_file, saved_opener = os.environ.get("OW_PROFILE_FILE"), fetch_okr.OPENER
            os.environ["OW_PROFILE_FILE"] = fp
            opener = self._Opener(self._Resp(body, final or oa), error)
            fetch_okr.OPENER = opener
            try:
                out = whoami.whoami(store=self._Store(cookie))
                return out, opener
            finally:
                fetch_okr.OPENER = saved_opener
                if saved_file is None:
                    os.environ.pop("OW_PROFILE_FILE", None)
                else:
                    os.environ["OW_PROFILE_FILE"] = saved_file

    def test_json_identity(self):
        out, opener = self._run("https://oa.corp.example.com", body='{"data":{"userId":"E100","nickName":"小张"}}')
        self.assertTrue(out["ok"], out)
        self.assertEqual(out["user"]["empId"], "E100")
        self.assertEqual(out["user"]["nick"], "小张")
        self.assertEqual(out["verified"], "json")
        self.assertNotIn("secret-cookie", json.dumps(out))

    def test_fallback_identity_when_page_has_none(self):
        out, _ = self._run("https://oa.corp.example.com", body="<html>welcome</html>",
                           login={"fallback": {"empId": "E200", "nick": "小李"}})
        self.assertTrue(out["ok"], out)
        self.assertEqual(out["user"]["empId"], "E200")
        self.assertEqual(out["verified"], "manual")

    def test_login_redirect_is_expired(self):
        out, _ = self._run("https://oa.corp.example.com", final="https://oa.corp.example.com/login?next=/")
        self.assertFalse(out["ok"])
        self.assertEqual(out["code"], "expired")

    def test_no_identity_without_fallback(self):
        out, _ = self._run("https://oa.corp.example.com", body="<html>welcome</html>")
        self.assertFalse(out["ok"])
        self.assertEqual(out["code"], "no_identity")

    def test_empty_cookie(self):
        out, opener = self._run("https://oa.corp.example.com", cookie="")
        self.assertFalse(out["ok"])
        self.assertEqual(out["code"], "no_cookie")
        self.assertIsNone(opener.req)

    def test_bad_oa_url(self):
        out, _ = self._run("javascript:alert(1)")
        self.assertFalse(out["ok"])
        self.assertEqual(out["code"], "bad_oa")

    def test_sso_entry_host_uses_crd_identity_endpoint(self):
        self.assertEqual(whoami._default_check_url("https://login.example.com"),
                         "https://crd.example.com/sso/login/user/info")
        self.assertEqual(whoami._default_check_url("https://sso.corp.example.com"),
                         "https://sso.corp.example.com")
        self.assertEqual(whoami._default_check_url("https://crd.example.com"),
                         "https://crd.example.com/sso/login/user/info")

    def test_identity_wins_over_login_shell_text(self):
        html = ('<html><script src="https://login.example.com/sso-civil.js"></script>'
                '<script>window.USER_INFO = {openId:"E300",name:"王五(小王)",nickNameCn:"小王"};</script></html>')
        out, _ = self._run("https://crd.example.com", body=html,
                           final="https://crd.example.com/okr/my/owner")
        self.assertTrue(out["ok"], out)
        self.assertEqual(out["user"]["empId"], "E300")
        self.assertEqual(out["verified"], "user_info")


class OaDiscover(unittest.TestCase):
    """OA 自动识别：SSO 域名 / 访问频次加权，噪声域名过滤，输出不含 Cookie 值。"""

    def test_sso_host_wins_and_noise_filtered(self):
        now = 1_700_000_000
        recent = int((now + oa_discover.CHROME_EPOCH_OFFSET) * 1_000_000)
        ev = {
            "sso.corp.example.com": {"cookies": 6, "visits": 4, "last": recent, "sso_cookie": True,
                                     "sources": {("chrome", "Default"): [6, 4]}, "scheme": "https"},
            "portal.corp.example.com": {"cookies": 2, "visits": 30, "last": recent, "sso_cookie": False,
                                        "sources": {("chrome", "Default"): [2, 30]}, "scheme": "https"},
            "github.com": {"cookies": 9, "visits": 99, "last": recent, "sso_cookie": False,
                           "sources": {("chrome", "Default"): [9, 99]}, "scheme": "https"},
        }
        out = oa_discover.candidates(ev, limit=5, now=now)
        hosts = [c["host"] for c in out]
        self.assertEqual(hosts[0], "sso.corp.example.com")
        self.assertIn("portal.corp.example.com", hosts)
        self.assertNotIn("github.com", hosts)
        self.assertEqual(out[0]["url"], "https://sso.corp.example.com")
        self.assertEqual(out[0]["browser"], "chrome")
        self.assertNotIn("cookie\"", json.dumps(out))

    def test_weak_evidence_dropped(self):
        now = 1_700_000_000
        ev = {"www.example.com": {"cookies": 0, "visits": 1, "last": 0,
                                  "sources": {("chrome", "Default"): [0, 1]}, "scheme": "https"}}
        self.assertEqual(oa_discover.candidates(ev, now=now), [])

    def test_perms_error_marks_tcc_denial(self):
        self.assertTrue(oa_discover.perms_error(
            ["Cookies: [Errno 1] Operation not permitted: '/x'", "History: authorization denied"]))
        self.assertFalse(oa_discover.perms_error(["未找到 Chrome Cookies 数据库"]))
        self.assertFalse(oa_discover.perms_error([]))

    def test_discover_reads_copies_without_values(self):
        tmp = tempfile.mkdtemp()
        db = os.path.join(tmp, "Cookies")
        con = sqlite3.connect(db)
        con.execute("CREATE TABLE cookies (host_key TEXT, name TEXT)")
        for host, name in (("login.corp.example.com", "sso_ticket"), ("login.corp.example.com", "csrf"),
                           (".corp.example.com", "x")):
            con.execute("INSERT INTO cookies VALUES (?, ?)", (host, name))
        con.commit()
        con.close()
        old = os.environ.get("OW_CHROME_COOKIE_DB")
        os.environ["OW_CHROME_COOKIE_DB"] = db
        try:
            out = oa_discover.discover("chrome", 5)
        finally:
            if old is None:
                os.environ.pop("OW_CHROME_COOKIE_DB", None)
            else:
                os.environ["OW_CHROME_COOKIE_DB"] = old
            import shutil
            shutil.rmtree(tmp, ignore_errors=True)
        self.assertTrue(out["ok"], out)
        self.assertEqual(out["candidates"][0]["host"], "login.corp.example.com")
        self.assertNotIn("sso_ticket", json.dumps(out))

    def test_profile_dir_scans_workbench_browser(self):
        import shutil
        tmp = tempfile.mkdtemp()
        prof = os.path.join(tmp, "Default")
        os.makedirs(os.path.join(prof, "Network"))
        con = sqlite3.connect(os.path.join(prof, "Network", "Cookies"))
        con.execute("CREATE TABLE cookies (host_key TEXT, name TEXT)")
        for _ in range(4):
            con.execute("INSERT INTO cookies VALUES ('sso.corp.example.com', 'sso_ticket')")
        con.commit()
        con.close()
        try:
            out = oa_discover.discover(None, 5, prof)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
        self.assertTrue(out["ok"], out)
        self.assertEqual(out["candidates"][0]["host"], "sso.corp.example.com")
        self.assertEqual(out["candidates"][0]["browser"], "workbench")
        self.assertNotIn("sso_ticket", json.dumps(out))

    def test_profile_dir_missing_reports_workbench_hint(self):
        out = oa_discover.discover(None, 5, "/nonexistent/ow-workbench-profile")
        self.assertFalse(out["ok"])
        self.assertIn("工作台浏览器", out["note"])


class CookieSourceScan(unittest.TestCase):
    """多来源只计数扫描：不解密、不落值；Safari 解析；平台映射歧义；候选判活有预算。"""

    def _db(self, d, rows):
        fp = os.path.join(d, "Cookies")
        con = sqlite3.connect(fp)
        con.execute("CREATE TABLE cookies (host_key TEXT, name TEXT, encrypted_value BLOB)")
        con.executemany("INSERT INTO cookies VALUES (?,?,?)", rows)
        con.commit()
        con.close()
        return fp

    def test_sqlite_counts_without_decrypt(self):
        with tempfile.TemporaryDirectory() as d:
            fp = self._db(d, [("crd.corp.example.com", "a", b"v10secret"),
                              ("crd.corp.example.com", "b", b"v10secret"),
                              ("other.example.com", "c", b"v10secret")])
            with mock.patch.object(chrome_cookies, "_master_key", side_effect=AssertionError("不得派生密钥")), \
                    mock.patch.object(chrome_cookies, "decrypt_value", side_effect=AssertionError("不得解密")):
                counts = chrome_cookies._sqlite_host_counts(fp, ["corp.example.com"])
            self.assertEqual(counts, {"crd.corp.example.com": 2})

    def test_scan_sources_env_db_counts_only(self):
        with tempfile.TemporaryDirectory() as d:
            fp = self._db(d, [("crd.corp.example.com", "a", b"x"),
                              ("devata.corp.example.com", "b", b"x")])
            old = os.environ.get("OW_CHROME_COOKIE_DB")
            os.environ["OW_CHROME_COOKIE_DB"] = fp
            try:
                with mock.patch.object(chrome_cookies, "safari_cookie_file", return_value=None):
                    out = chrome_cookies.scan_cookie_sources(["corp.example.com"])
            finally:
                if old is None:
                    os.environ.pop("OW_CHROME_COOKIE_DB", None)
                else:
                    os.environ["OW_CHROME_COOKIE_DB"] = old
            self.assertEqual(len(out), 1)
            s = out[0]
            self.assertEqual((s["browser"], s["kind"], s["status"]), ("chrome", "chromium", "ok"))
            self.assertEqual(s["cookieCount"], 2)
            self.assertEqual(s["hostCounts"], {"crd.corp.example.com": 1, "devata.corp.example.com": 1})
            self.assertNotIn("v10", json.dumps(out))

    def test_safari_binarycookies_domain_counts(self):
        def rec(domain):
            dom = domain.encode() + b"\0"
            return struct.pack("<IIIII", 20 + len(dom), 0, 0, 0, 20) + dom
        r1, r2 = rec(".crd.corp.example.com"), rec(".other.example.com")
        page = b"\0" * 4 + struct.pack("<I", 2) + struct.pack("<II", 16, 16 + len(r1)) + r1 + r2
        data = b"cook" + struct.pack(">I", 1) + struct.pack(">I", len(page)) + page
        with tempfile.TemporaryDirectory() as d:
            fp = os.path.join(d, "Cookies.binarycookies")
            with open(fp, "wb") as f:
                f.write(data)
            counts = chrome_cookies.safari_host_counts(fp, ["corp.example.com"])
        self.assertEqual(counts, {"crd.corp.example.com": 1})

    def test_safari_garbage_raises(self):
        with tempfile.TemporaryDirectory() as d:
            fp = os.path.join(d, "x.binarycookies")
            with open(fp, "wb") as f:
                f.write(b"nope")
            with self.assertRaises(ValueError):
                chrome_cookies.safari_host_counts(fp, [])

    def test_match_platform_longest_first_and_ambiguous(self):
        plats = [{"key": "parent", "domain": "corp.example.com"},
                 {"key": "crd", "domain": "crd.corp.example.com"}]
        hits = gen_sysstatus._match_platform("api.crd.corp.example.com", plats)
        self.assertEqual([p["key"] for p in hits], ["crd", "parent"])
        self.assertEqual([p["key"] for p in gen_sysstatus._match_platform("gone.example.com", plats)], [])

    def test_scan_domains_ambiguity_and_truncation(self):
        plats = [{"key": "parent", "domain": "corp.example.com", "usedBy": ["a"]},
                 {"key": "crd", "domain": "crd.corp.example.com", "usedBy": ["b"]}]
        hc = {"api.crd.corp.example.com": 5}
        for i in range(60):
            hc["h%02d.corp.example.com" % i] = 1
        sources = [{"browser": "chrome", "profile": "Default", "kind": "chromium", "status": "ok",
                    "cookieCount": sum(hc.values()), "hostCount": len(hc), "hostCounts": hc}]
        with mock.patch.object(gen_sysstatus, "_http_get", return_value={"code": 302, "err": None}) as get:
            out, total = gen_sysstatus._scan_domains(sources, {}, set(), set(), plats, cap=50)
        self.assertEqual(len(out), 50)
        self.assertEqual(total, 61)
        self.assertLessEqual(get.call_count, gen_sysstatus.SCAN_LIVE_MAX)
        top = out[0]
        self.assertEqual(top["host"], "api.crd.corp.example.com")
        self.assertTrue(top["ambiguous"])
        self.assertEqual(top["hits"], ["crd", "parent"])
        self.assertTrue(top["registered"])
        self.assertEqual(top["source"], "chrome·Default")
        # 已登记/歧义项不参与无凭据判活；其余只探预算内的域
        self.assertNotIn("liveness", top)

    def test_probe_candidates_bounded_and_credential_free(self):
        items = [{"host": "h%d.example.com" % i, "registered": False, "enabled": False, "ambiguous": False}
                 for i in range(20)]
        calls = []

        def fake_get(url, **kw):
            calls.append((url, kw))
            return {"code": 301, "err": None}
        with mock.patch.object(gen_sysstatus, "_http_get", side_effect=fake_get):
            gen_sysstatus._probe_candidates(items)
        self.assertLessEqual(len(calls), gen_sysstatus.SCAN_LIVE_MAX)
        for _url, kw in calls:
            self.assertFalse(kw.get("cookie"), "候选判活不得携带 Cookie")
        self.assertEqual(items[0]["liveness"], "candidate")
        self.assertEqual(items[-1]["liveness"], "unchecked")

    def test_check_cookie_platforms_wires_scan_sources(self):
        """check_cookie_platforms 必须用带 hostCounts 的原始扫描结果生成清单（曾误传裁掉计数的快照版）。"""
        snap = {"kunpeng": {"status": "ok", "cookieCount": 2, "domainCount": 1, "note": ""}}
        scanned = [{"browser": "chrome", "profile": "Default", "kind": "chromium", "status": "ok",
                    "cookieCount": 2, "hostCount": 1,
                    "hostCounts": {"crd.corp.example.com": 2}, "note": ""}]
        old = os.environ.get("OW_CONFIG_FILE")
        with tempfile.TemporaryDirectory() as d:
            fp = os.path.join(d, "config.json")
            with open(fp, "w", encoding="utf-8") as f:
                json.dump({"security": {"cookieDomains": ["corp.example.com"]}}, f)
            os.environ["OW_CONFIG_FILE"] = fp
            try:
                with mock.patch.object(gen_sysstatus, "_cookie_scopes", return_value=({}, "chrome")), \
                        mock.patch.object(gen_sysstatus, "scan_cookie_sources", return_value=scanned), \
                        mock.patch.object(gen_sysstatus, "_http_get", return_value={"code": 302, "err": None}):
                    out = gen_sysstatus.check_cookie_platforms(snap, "unknown", [])
            finally:
                if old is None:
                    os.environ.pop("OW_CONFIG_FILE", None)
                else:
                    os.environ["OW_CONFIG_FILE"] = old
        scan = out["scan"]
        self.assertEqual([d["host"] for d in scan["domains"]], ["crd.corp.example.com"])
        self.assertEqual(scan["domains"][0]["source"], "chrome·Default")
        self.assertEqual(scan["totalHosts"], 1)
        self.assertNotIn("hostCounts", scan["sources"][0], "快照来源不带逐 host 计数明细")
        self.assertIn("hostCounts", scanned[0])


if __name__ == "__main__":
    unittest.main()
