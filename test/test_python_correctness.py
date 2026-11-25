"""阶段 3 Python 修复的离线用例：FY 周期定位（阿里财年 4 月起算 + env 覆盖）、
kunpeng 惰性导入降级（工具链缺失时只降级相关检测项）、快照原子写。

运行：python3 test/test_python_correctness.py -v（npm test 经 test/python_correctness.test.js 调起）
"""
import datetime
import importlib
import json
import os
import pathlib
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools", "fetch"))

import fetch_okr  # noqa: E402
import gen_sysstatus  # noqa: E402
import ppl_fetch  # noqa: E402
import sa_cookies  # noqa: E402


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


class KunpengLazyImport(unittest.TestCase):
    """kunpeng_ecid 缺失（OW_KUNPENG_TOOLS 指向不存在路径）时：
    模块仍可导入，kunpeng / devata 检测项标 unconfigured 而非整体失败。"""

    def test_missing_kunpeng_degrades_gracefully(self):
        # load_kunpeng 查找顺序 OW_KUNPENG_TOOLS → ~/.qoder/... → ~/.qoderwork/...：
        # 后两个随 ~ 展开，故同时隔离 HOME 才能确保找不到
        old_home = os.environ.get("HOME")
        old_tools = os.environ.get("OW_KUNPENG_TOOLS")
        with tempfile.TemporaryDirectory() as d:
            os.environ["HOME"] = d
            os.environ["OW_KUNPENG_TOOLS"] = os.path.join(d, "no-such-kunpeng")
            try:
                sa_cookies._KP = None  # load_kunpeng 的模块级缓存，必须清掉才会重新查找
                sys.modules.pop("kunpeng_ecid", None)
                importlib.reload(gen_sysstatus)
                self.assertFalse(gen_sysstatus.KP_OK)
                out = gen_sysstatus.check_kunpeng_devata()
                self.assertEqual(out["kunpeng"]["status"], "unconfigured")
                self.assertEqual(out["devata"]["status"], "unconfigured")
                self.assertEqual(out["devata"]["checkedAt"], out["kunpeng"]["checkedAt"])
            finally:
                if old_home is None:
                    os.environ.pop("HOME", None)
                else:
                    os.environ["HOME"] = old_home
                if old_tools is None:
                    os.environ.pop("OW_KUNPENG_TOOLS", None)
                else:
                    os.environ["OW_KUNPENG_TOOLS"] = old_tools
                sa_cookies._KP = None
                sys.modules.pop("kunpeng_ecid", None)
                importlib.reload(gen_sysstatus)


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

        saved = {n: getattr(ppl_fetch, n) for n in ("load_kunpeng", "cookie_store", "_load_kunpeng", "load_config", "pool_index", "OUT")}
        with tempfile.TemporaryDirectory() as d:
            out = pathlib.Path(d) / "ppl_records.json"
            try:
                ppl_fetch.load_kunpeng = lambda: FakeClient
                ppl_fetch.cookie_store = lambda fallback=False: FakeClient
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


if __name__ == "__main__":
    unittest.main()
