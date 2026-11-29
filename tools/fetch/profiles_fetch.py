#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""批量拉取客户运营点名客户的鲲鹏/企典画像 → profiles.json（页面快照 data/cust_profiles.js 由 refresh.js 拼装）。

每户 5 个只读请求：ecid_info（工商实体）/ detail_fields（价值+招聘标量字段）/
behavior ranking（云研兴趣 TOP）/ finance（融资）/ data_accounts（UID 总数）。
"""
import json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
# 公共核心不含浏览器 Cookie 提取层：main 会直接退出并说明
cookie_store = None
from kunpeng_adapter import load_kunpeng  # noqa: E402  客户经营可选集成
load_kunpeng()
from kunpeng_ecid import (KunpengEcidClient,  # noqa: E402
                          BEHAVIOR_RANKING_BODY, RECRUIT_FIELDS, VALUE_FIELDS)

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(os.path.dirname(HERE), "inbox")  # 读写均在 tools/inbox/（pool_records.json / profiles.json）
os.makedirs(OUT, exist_ok=True)

# short 名 → 客户池实体名（pool_records.json）
CUST_MAP_FILE = os.path.join(os.path.dirname(HERE), "cust_map.json")  # 个人客户映射，不入仓库；模板见 cust_map.json.example


def load_custs():
    """读 [{"short": 简称, "name": 客户池实体全名}]；缺失时给出指引并退出。"""
    try:
        with open(CUST_MAP_FILE, encoding="utf-8") as f:
            data = json.load(f)
        custs = [(c["short"], c["name"]) for c in (data.get("custs") or []) if c.get("short") and c.get("name")]
    except FileNotFoundError:
        raise SystemExit("[x] 缺少 %s：请复制 cust_map.json.example 为 cust_map.json 并填入你的客户映射" % CUST_MAP_FILE)
    except (ValueError, KeyError) as e:
        raise SystemExit("[x] %s 解析失败: %s" % (CUST_MAP_FILE, e))
    if not custs:
        raise SystemExit("[x] %s 中无有效客户映射" % CUST_MAP_FILE)
    return custs

def safe(fn, default=None):
    try:
        return fn()
    except Exception as e:  # noqa: BLE001
        print(f"    ! {type(e).__name__}: {str(e)[:120]}")
        return default

def num(x):
    if x in (None, "", "null"): return None
    try: return round(float(x), 2)
    except (TypeError, ValueError): return x

def atomic_write(fp, text):
    tmp = "%s.%d.tmp" % (fp, os.getpid())  # pid 后缀：并发刷新互不覆盖对方半成品
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(text)
    os.replace(tmp, fp)

def main():
    pool = {r["name"]: r for r in json.load(open(f"{OUT}/pool_records.json"))}
    if cookie_store is None:
        raise SystemExit("[x] 当前构建不含浏览器 Cookie 提取层，无法拉取客户画像")
    cli = KunpengEcidClient(cookie_store())
    out, fails = {}, []
    custs = load_custs()
    for i, (short, name) in enumerate(custs, 1):
        rec = pool.get(name)
        if not rec or not rec.get("ecid"):
            fails.append((short, "no-ecid-in-pool")); continue
        ecid = str(rec["ecid"])
        print(f"[{i}/{len(custs)}] {short} ecid={ecid}")
        time.sleep(0.15)

        info = safe(lambda: cli.ecid_info(ecid), {}) or {}
        ent = (info.get("data") or {}).get("entity") or {}
        fields = safe(lambda: cli.detail_fields(ecid), {}) or {}

        body = dict(BEHAVIOR_RANKING_BODY)
        body["externalSearchCondition"] = {"objectId": ecid}
        rank = safe(lambda: cli.olap_preview_raw(body), {}) or {}
        interest = [
            {"p": r.get("productName"), "cat": r.get("yunyanFstPrdName"),
             "pv": num(r.get("pv30d"))}
            for r in (rank.get("data") or [])[:3]
        ]

        fin = safe(lambda: cli.finance_list(ecid, 1, 5), {}) or {}
        fr = fin.get("data") or []
        if fr:
            print("    finance row sample:", json.dumps(fr[0], ensure_ascii=False)[:300])
        rounds = [
            {k: r.get(k) for k in ("finDateString", "finDate", "finRound",
                                   "finAmt", "currencyCode") if r.get(k)}
            for r in fr[:2]
        ]

        acc = safe(lambda: cli.data_accounts(ecid, 1, 1), {}) or {}
        accd = acc.get("data") or {}
        uids = accd.get("total") if isinstance(accd, dict) else None
        if uids is None and isinstance(accd, dict):
            uids = len(accd.get("data") or [])

        vp = {k: fields.get(k) for k in VALUE_FIELDS if fields.get(k) not in (None, "")}
        hr = {k: fields.get(k) for k in RECRUIT_FIELDS if fields.get(k) not in (None, "")}
        out[short] = {
            "ecid": ecid, "pool": name,
            "gc": rec.get("gc"), "lmGaap": num(rec.get("lmGaap")),
            "gaapD": num(rec.get("gaapD")), "gaapDRate": num(rec.get("gaapDRate")),
            "biz": rec.get("biz"), "area": rec.get("area"),
            "org": {k: ent.get(k) for k in ("orgName", "socialCreditCode", "orgType",
                                            "entStatus", "esDate", "regCap",
                                            "entAddress") if ent.get(k)},
            "value": {
                "ebizStatus": vp.get("ebizStatus"),
                "layerLabel": None, "layerDesc": None,
                "sumScore": num(vp.get("sum_score")),
                "latentScore": num(vp.get("latentScore")),
                "wishScore": num(vp.get("wishScore")),
                "industryScore": num(vp.get("industryScore")),
                "finRound": vp.get("fin_round"),
            },
            "hr": {
                "compStaff": num(hr.get("ocCompStaff")),
                "validHc": num(hr.get("ocValidHc")),
                "avgSalary": num(hr.get("ocValidAvgSalary")),
                "hc1m": num(hr.get("ocMonthHc1m")), "hc3m": num(hr.get("ocMonthHc3m")),
                "hc6m": num(hr.get("ocMonthHc6m")),
                "algoEmp": num(hr.get("algorithmEmpHc")), "dataEmp": num(hr.get("dataEmpHc")),
                "peEmp": num(hr.get("peEmpHc")), "beEmp": num(hr.get("backEndEmpHc")),
                "feEmp": num(hr.get("frontEndEmpHc")),
                "keyRecruit": hr.get("isHaveKeyRecruiting"),
            },
            "behavior": {
                "stayAll": num(fields.get("bestStayTotalTimeAll")),
                "bpPv": num(fields.get("bestpracticePvAll")),
                "topCat": fields.get("top3PvBestCategory"),
                "topTitle": fields.get("top3PvBestTitle"),
                "interest": interest,
            },
            "finance": {"total": fin.get("total"), "rounds": rounds},
            "uids": uids,
        }
        # 分层标签（layer_rules 映射）
        code = fields.get("layerExpCode")
        if code:
            try:
                for rule in cli.layer_rules():
                    if rule.get("code") == code:
                        out[short]["value"]["layerLabel"] = rule.get("label")
                        out[short]["value"]["layerDesc"] = rule.get("desc")
                        break
            except Exception:  # noqa: BLE001
                pass

    atomic_write(f"{OUT}/profiles.json", json.dumps(out, ensure_ascii=False, indent=1))
    print(f"\nsaved {len(out)} profiles; fails={fails}")

if __name__ == "__main__":
    main()
