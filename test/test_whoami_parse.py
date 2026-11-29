"""whoami 离线解析：「真名(花名)」拆分、工号拼头像、身份字段解析。

运行：python3 test/test_whoami_parse.py -v（npm test 经 test/whoami_parse.test.js 调起）
"""
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools", "fetch"))

import manual_cookies  # noqa: E402
import whoami  # noqa: E402


class SplitName(unittest.TestCase):
    def test_real_and_nick(self):
        self.assertEqual(whoami.split_name("示例用户(示例昵称)"), ("示例用户", "示例昵称"))

    def test_fullwidth_parens(self):
        self.assertEqual(whoami.split_name("张三（三少）"), ("张三", "三少"))

    def test_nick_cn_preferred(self):
        self.assertEqual(whoami.split_name("示例用户(示例昵称)", "示例昵称二"), ("示例用户", "示例昵称二"))

    def test_no_parens(self):
        self.assertEqual(whoami.split_name("王五"), ("王五", "王五"))


class Identity(unittest.TestCase):
    def test_photo_url(self):
        self.assertEqual(whoami.photo_url("123456"), "https://work.example.com/photo/123456.220x220.jpg")
        self.assertEqual(whoami.photo_url(""), "")

    def test_photo_url_template(self):
        self.assertEqual(whoami.photo_url("E 1", "https://portal.example.com/a/{id}.png"),
                         "https://portal.example.com/a/E%201.png")
        self.assertEqual(whoami.photo_url("123456", ""), "")
        self.assertEqual(whoami.photo_url("123456", "https://portal.example.com/a.png"), "")

    def test_parse_identity_custom_template(self):
        u = whoami.parse_identity({"openId": "E9", "name": "张三(三少)"},
                                  "https://portal.example.com/a/{id}.png")
        self.assertEqual(u["avatar"], "https://portal.example.com/a/E9.png")

    def test_parse_json_identity_generic_no_avatar(self):
        u = whoami.parse_json_identity({"data": {"employeeNo": "E9", "displayName": "张三"}},
                                       "sso.corp.example.com")
        self.assertEqual(u["empId"], "E9")
        self.assertNotIn("avatar", u)
        u2 = whoami.parse_json_identity({"employeeNo": "E9"}, "sso.corp.example.com",
                                        "https://portal.example.com/a/{id}.png")
        self.assertEqual(u2["avatar"], "https://portal.example.com/a/E9.png")

    def test_parse_identity(self):
        u = whoami.parse_identity({"openId": "123456", "name": "示例用户(示例昵称)", "email": "a@b.com",
                                   "deptName": "解决方案架构部", "isManager": False})
        self.assertEqual(u["empId"], "123456")
        self.assertEqual(u["nick"], "示例昵称")
        self.assertEqual(u["realName"], "示例用户")
        self.assertTrue(u["avatar"].endswith("/123456.220x220.jpg"))
        self.assertEqual(u["dept"], "解决方案架构部")

    def test_parse_html(self):
        # CRD 页面里是 JS 对象字面量（键不带引号）
        html = "<script>window.USER_INFO = {openId: '123456', name: '示例用户(示例昵称)', isManager: false, token: 'SECRET'};</script>"
        ui = whoami.parse_html(html)
        self.assertEqual(ui.get("openId"), "123456")
        self.assertNotIn("token", ui)


class CookieText(unittest.TestCase):
    WANT = [("a", "1"), ("b", "x=y")]

    def test_header_form(self):
        self.assertEqual(manual_cookies.parse_cookie_text("Cookie: a=1; b=x=y"), self.WANT)

    def test_pairs_form(self):
        self.assertEqual(manual_cookies.parse_cookie_text("a=1;b=x=y\n"), self.WANT)

    def test_devtools_json(self):
        s = json.dumps([{"name": "a", "value": "1", "domain": ".example.com"}, {"name": "b", "value": "x=y"}])
        self.assertEqual(manual_cookies.parse_cookie_text(s), self.WANT)

    def test_dedup_and_empty(self):
        self.assertEqual(manual_cookies.parse_cookie_text("a=1; a=2; =bad; noeq"), [("a", "1")])
        self.assertEqual(manual_cookies.parse_cookie_text(""), [])


class ManualStore(unittest.TestCase):
    def test_cookie_header_by_domain(self):
        prof = {"cookies": {
            "crd.example.com": {"value": "Cookie: SESSION=s1; XSRF-TOKEN=t1"},
            "devata.example.com": {"value": json.dumps([{"name": "dv", "value": "9"}])},
        }}
        st = manual_cookies.ManualCookies(prof)
        h = st.cookie_header("https://crd.example.com/sso/login/user/info")
        self.assertIn("SESSION=s1", h)
        self.assertNotIn("dv=9", h)
        self.assertEqual(st.cookie_header("https://devata.example.com/x"), "dv=9")
        self.assertEqual(st.xsrf_token("https://crd.example.com/"), "t1")

    def test_shared_session_covers_all_subdomains(self):
        prof = {"session": {"value": "Cookie: SESSION=s1; XSRF-TOKEN=t1", "domains": ["example.com"]}}
        st = manual_cookies.ManualCookies(prof)
        for url in ("https://crd.example.com/x", "https://olap.devata.example.com/poolGroup/records",
                    "https://co-dict.example.com/", "https://fbi.example.com/"):
            self.assertEqual(st.cookie_header(url), "SESSION=s1; XSRF-TOKEN=t1", url)
        self.assertEqual(st.cookie_header("https://evil.test/"), "")
        self.assertEqual(st.cookie_header("https://example.com.evil.test/"), "")
        self.assertEqual(st.xsrf_token("https://devata.example.com/"), "t1")

    def test_session_default_domains(self):
        st = manual_cookies.ManualCookies({"session": {"value": "a=1"}})
        self.assertEqual(st.cookie_header("https://x.example.com/"), "a=1")

    def test_browser_layer_not_advertised(self):
        st = manual_cookies.ManualCookies({})
        with self.assertRaises(manual_cookies.CookieError):
            st.load()


if __name__ == "__main__":
    unittest.main()
