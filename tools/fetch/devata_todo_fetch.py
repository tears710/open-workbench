#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Open Workbench · Devata 任务中心取数（待我处理审批 + PROCESSING 任务）

与 ~/.qoderwork/tools/devata-todo 同一套接口，但 Cookie 走工作台统一来源
（个人中心 Cookie 来源：chrome / manual / auto，由桥注入 OW_PROFILE_FILE；公共核心快照不含浏览器读取层），
因此手工粘贴的共享 BUC 会话也能直接复用。

输出：stdout 最后一段 JSON（refresh.js 按最后一行解析）。登录态失效不抛异常，
返回 {"ok": false, "auth": true, "note": ...}，刷新链路据此沿用上次结果并标注过期。

红线：Cookie 只在内存里拼请求头，不打印、不落盘。
"""
from __future__ import annotations

import json
import os
import sys
import time
from datetime import datetime

BPMS_HOST = "https://bpms.devata.example.com"
XOBJECT_HOST = "https://xobject.devata.example.com"
APP_NAME = "DEVATA_TASK_CENTER"
TENANT_ID = 1
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/130.0 Safari/537.36")
PAGE_SIZE = 50
MAX_PAGES = 3
TIMEOUT = 20

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
try:
    import requests  # noqa: E402
except ImportError:  # pragma: no cover
    print(json.dumps({"ok": False, "auth": False, "note": "缺少 requests：pip3 install requests"}, ensure_ascii=False))
    raise SystemExit(0)

# 公共核心不含浏览器 Cookie 提取层：main 会把这句异常转成「未接入」JSON
def cookie_store(*args, **kwargs):
    raise RuntimeError("当前构建不含浏览器 Cookie 提取层，Devata 待办不可用")


def source_label(store):  # noqa: ARG001
    return "unavailable"


class AuthExpired(RuntimeError):
    pass


def _ms(v):
    """接口时间可能是毫秒数、秒级数或 'yyyy-MM-dd HH:mm:ss' 字符串，统一给毫秒。"""
    if v is None or v == "":
        return None
    try:
        n = int(v)
        return n if n > 10 ** 12 else n * 1000
    except (TypeError, ValueError):
        pass
    s = str(v).strip().replace("T", " ")[:19]
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d"):
        try:
            return int(datetime.strptime(s, fmt).timestamp() * 1000)
        except ValueError:
            continue
    return None


def _get(session, store, url, params):
    clean = {k: v for k, v in (params or {}).items() if v is not None and v != ""}
    r = session.get(url, params=clean or None,
                    headers={"Cookie": store.cookie_header(url)}, timeout=TIMEOUT)
    ctype = str(r.headers.get("content-type") or "").lower()
    if r.status_code in (401, 403):
        raise AuthExpired("HTTP %s：登录态失效或无权限" % r.status_code)
    if "json" not in ctype:
        raise AuthExpired("接口返回登录页 / 非 JSON（HTTP %s）" % r.status_code)
    try:
        j = r.json()
    except ValueError:
        raise AuthExpired("接口返回非 JSON（HTTP %s）" % r.status_code) from None
    if isinstance(j, dict) and j.get("success") is False:
        raise AuthExpired("接口 success=false：%s" % str(j.get("message") or j.get("msg") or "")[:120])
    code = str(j.get("code")) if isinstance(j, dict) else None
    if code is not None and code not in ("200", "0"):
        raise RuntimeError("接口业务错误 code=%s" % code)
    return j


def _norm_approval(r):
    c = r.get("creator") or {}
    return {
        "instanceName": r.get("instanceName"),
        "tagName": r.get("tagName") or r.get("tagDesc"),
        "source": r.get("source"),
        "status": r.get("status"),
        "creator": {"name": c.get("name"), "nickName": c.get("nickName"), "dept": c.get("departmentDescCn")},
        "createMs": _ms(r.get("createTime")),
        "createTime": r.get("createTime") if isinstance(r.get("createTime"), str) else None,
        "customerName": r.get("customerName"),
        "instanceId": r.get("instanceId"),
        "taskId": r.get("taskId"),
        "url": r.get("url"),
    }


def _norm_task(r):
    content = r.get("taskContent")
    return {
        "taskId": r.get("taskId") or r.get("id"),
        "taskName": r.get("taskName"),
        "taskStatus": r.get("taskStatus"),
        "taskStatusZH": r.get("taskStatusZH"),
        "taskSource": r.get("taskSource"),
        "createMs": _ms(r.get("createDate")),
        "planCompleteMs": _ms(r.get("planCompleteDate")),
        "actualCompleteMs": _ms(r.get("actualCompleteDate")),
        "remainDays": r.get("remainDays"),
        "customerName": r.get("customerName"),
        "taskContent": (content[:200] if isinstance(content, str) else None),
        "jumpUrl": r.get("jumpUrl") or r.get("detailPcUrl"),
    }


def _pages(fetch, size=PAGE_SIZE, max_pages=MAX_PAGES):
    rows, total = [], None
    for page in range(1, max_pages + 1):
        batch = fetch(page, size)
        items = batch.get("items") or []
        total = batch.get("total", total)
        rows.extend(items)
        # 总量未知时按「本页不满」判断结束；已知总量时按累计
        if not items or (total is not None and len(rows) >= int(total or 0)) or len(items) < size:
            break
    return rows, total


def main():
    try:
        store = cookie_store()
    except (Exception, SystemExit) as e:  # noqa: BLE001  Cookie 读取失败也按「未接入」处理
        print(json.dumps({"ok": False, "auth": False,
                          "note": "Cookie 读取失败：%s" % (str(e)[:160] or type(e).__name__)},
                         ensure_ascii=False))
        return

    session = requests.Session()
    session.headers.update({"User-Agent": UA, "Accept": "application/json"})
    t0 = time.time()
    try:
        a_count = _get(session, store, BPMS_HOST + "/taskcenter/queryCount.json",
                       {"appName": APP_NAME}).get("data") or {}
        a_items, a_total = _pages(lambda p, s: (lambda j: {
            "items": [_norm_approval(x) for x in (j.get("data") or [])],
            "total": j.get("totalCount"),
        })(_get(session, store, BPMS_HOST + "/taskcenter/queryList.json", {
            "appName": APP_NAME, "pageIndex": p, "pageSize": s, "queryType": "MY_TODO_LIST",
        })))

        t_count = _get(session, store, XOBJECT_HOST + "/api/taskapi/tbtask/newQueryUserTbTaskTotalCount.json",
                       {"tenantId": TENANT_ID}).get("data") or {}

        def task_page(p, s):
            param = json.dumps({"pageNo": p, "pageSize": s, "tenantId": TENANT_ID, "showType": "PROCESSING"})
            j = _get(session, store, XOBJECT_HOST + "/api/taskapi/task/pageQueryTask.json", {"param": param})
            return {"items": [_norm_task(x) for x in (j.get("data") or [])], "total": j.get("totalCount")}

        t_items, t_total = _pages(task_page)

        print(json.dumps({
            "ok": True,
            "auth": True,
            "source": source_label(store),
            "fetchedAt": datetime.now().astimezone().isoformat(timespec="seconds"),
            "ms": int((time.time() - t0) * 1000),
            "approval": {"t": "待我处理", "total": a_total if a_total is not None else len(a_items),
                         "count": a_count, "items": a_items},
            "task": {"t": "进行中", "total": t_total if t_total is not None else len(t_items),
                     "count": t_count, "items": t_items},
        }, ensure_ascii=False))
    except AuthExpired as e:
        print(json.dumps({"ok": False, "auth": True,
                          "note": "Devata 登录态失效（%s）；请在 Chrome 打开 devata.example.com 后重试" % str(e)[:100]},
                         ensure_ascii=False))
    except Exception as e:  # noqa: BLE001  网络 / 接口异常都不挡本地待办
        print(json.dumps({"ok": False, "auth": False,
                          "note": "%s: %s" % (type(e).__name__, str(e)[:160])}, ensure_ascii=False))


if __name__ == "__main__":
    main()
