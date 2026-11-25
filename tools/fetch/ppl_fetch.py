#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""拉取鲲鹏商务项目（PPL）并写入 tools/inbox/ppl_records.json。"""
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sa_cookies import cookie_store, load_kunpeng as _load_kunpeng  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent.parent
TOOLS = ROOT / "tools"
INBOX = TOOLS / "inbox"
CONFIG = TOOLS / "lifecycle.json"
OUT = INBOX / "ppl_records.json"


def load_config():
    try:
        return json.loads(CONFIG.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}


def load_kunpeng():
    """kunpeng 模块查找统一走 sa_cookies（OW_KUNPENG_TOOLS → ~/.qoder/skills → ~/.qoderwork/tools），需支持 project_search。"""
    return _load_kunpeng(require="KunpengEcidClient.project_search").KunpengEcidClient


def pool_index():
    try:
        rows = json.loads((INBOX / "pool_records.json").read_text(encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        rows = []
    return rows


def text(value):
    return "" if value is None else str(value).strip()


def find_pool(row, pool):
    cid = text(row.get("cid") or row.get("customerId"))
    name = text(row.get("customerName"))
    for item in pool:
        if cid and cid == text(item.get("cid")):
            return item
    compact = lambda s: s.replace("网络技术有限公司", "").replace("股份有限公司", "").replace("集团有限公司", "").replace("有限公司", "")
    cn = compact(name)
    for item in pool:
        pn = compact(text(item.get("name")))
        if name and (name == text(item.get("name")) or cn == pn or (len(cn) >= 2 and cn in pn) or (len(pn) >= 2 and pn in cn)):
            return item
    return None


def pick(row, pool):
    item = find_pool(row, pool)
    keys = (
        "projectName", "projectId", "customerName", "cid", "projectStage",
        "projectStageNameCn", "projectPrice", "projectCate", "projectState",
        "winRate", "expectedGaapStartDate", "expectedContractDate",
        "gmtCreateTime", "businessManager", "departmentEmpName"
    )
    out = {key: row.get(key) for key in keys if row.get(key) not in (None, "")}
    for key in ("expectedGaapStartDate", "expectedContractDate", "gmtCreateTime"):
        value = out.get(key)
        if isinstance(value, (int, float)) and value > 0:
            from datetime import datetime
            out[key] = datetime.fromtimestamp(value / 1000).strftime("%Y-%m-%d")
    rate = text(out.get("winRate"))
    if rate.startswith("PROJECT_WINRATE_"):
        out["winRate"] = int(rate.rsplit("_", 1)[-1])
    managers = out.get("businessManager")
    if isinstance(managers, list):
        out["businessManager"] = "、".join(dict.fromkeys(text(x.get("nickName") or x.get("employName")) for x in managers if isinstance(x, dict) and (x.get("nickName") or x.get("employName"))))
    department = out.get("departmentEmpName")
    if isinstance(department, (list, dict)):
        out["departmentEmpName"] = ""
    out["inPool"] = bool(item)
    if item:
        out["ecid"] = item.get("ecid")
        out["poolName"] = item.get("name")
    return out


def pull_all(client, view_id, states, maximum):
    pool = pool_index()
    rows, page, page_size, total = [], 1, min(100, maximum), None
    while len(rows) < maximum:
        result = client.project_search(view_id=view_id, state=states or None, page=page, size=page_size)
        batch = result.get("rows") or []
        total = result.get("total")
        rows.extend(pick(row, pool) for row in batch)
        if not batch or len(batch) < page_size or (total is not None and len(rows) >= int(total)):
            break
        page += 1
    return rows[:maximum], total


def main():
    cfg = load_config().get("ppl") or {}
    view_id = int(cfg.get("viewId") or 1)
    maximum = max(1, min(int(cfg.get("max") or 500), 2000))
    state_names = cfg.get("states") or ["normal", "uncertified"]
    state_map = {
        "normal": "PROJECT_STATE_NORMAL",
        "completed": "PROJECT_STATE_COMPLETED",
        "uncertified": "PROJECT_STATE_UNCERTIFIED",
    }
    states = [state_map[s] for s in state_names if s in state_map]
    KunpengEcidClient = load_kunpeng()
    try:
        rows, total = pull_all(KunpengEcidClient(cookie_store(fallback=True)), view_id, states, maximum)
    except RuntimeError as exc:
        msg = str(exc)
        if "挑战页" not in msg and "登录态失效" not in msg:
            raise
        # 自愈：chrome-db 的 SSO 已过期但 cookie 仍读得到，FallbackCookies 不会自动切换。
        # 切自有浏览器通道（零授权）：headless 访问 devata 主页静默续期 SSO 后再拉一轮。
        kp = _load_kunpeng()
        if not hasattr(kp, "BrowserCookies"):
            raise
        try:
            store = kp.BrowserCookies()
            store.load(force=True)
            rows, total = pull_all(KunpengEcidClient(store), view_id, states, maximum)
            print("  ⤷ 主通道登录态失效，已切自有浏览器通道续期后重拉", file=sys.stderr)
        except Exception as exc2:  # noqa: BLE001 自愈失败时兜住原始报错
            first = lambda e: str(e).strip().splitlines()[0] if str(e).strip() else e.__class__.__name__
            raise SystemExit(
                "[x] PPL 拉取失败：主通道与自愈通道（自有浏览器续期）均被登录挑战——"
                "请在 Chrome 打开一次 https://opportunity.devata.example.com/newProject/ 后重试；"
                "短时间高频调用也可能触发风控，请稍候再试\n"
                f"    主通道：{first(exc)}\n    自愈通道：{first(exc2)}"
            ) from None
    temp = OUT.with_suffix(".json.tmp")
    temp.parent.mkdir(parents=True, exist_ok=True)
    temp.write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8")
    temp.replace(OUT)
    print(f"saved {OUT} · {len(rows)} PPL（总数 {total if total is not None else '未知'}）")


if __name__ == "__main__":
    main()
