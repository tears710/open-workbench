#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""拉全量「我的客户」记录 → tools/inbox/pool_records.json（name→ecid 映射，客户池快照取数用）。

groupId / poolId / viewId 读 OW_DEVATA_* env（refresh/bridge 经 childEnv 注入），
回退 config.json devata（OW_CONFIG_FILE 可覆盖路径）；都没有则 exit 2 输出 unconfigured。
"""
import json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
def cookie_store(*args, **kwargs):
    raise RuntimeError("当前构建不含浏览器 Cookie 提取层，ECID 抓取不可用")
from kunpeng_adapter import load_kunpeng  # noqa: E402  客户经营可选集成
KunpengEcidClient = load_kunpeng().KunpengEcidClient


def devata_params():
    g = os.environ.get("OW_DEVATA_GROUP")
    p = os.environ.get("OW_DEVATA_POOL")
    v = os.environ.get("OW_DEVATA_VIEW")
    if not (g and p and v):
        try:
            cfg = json.load(open(os.environ.get("OW_CONFIG_FILE")
                                 or os.path.expanduser("~/.open-workbench/config.json")))
            d = cfg.get("devata") or {}
            g = g or d.get("groupId")
            p = p or d.get("poolId")
            v = v or d.get("viewId")
        except Exception:  # noqa: BLE001
            pass
    return {"groupId": str(g), "poolId": str(p), "viewId": str(v)} if (g and p and v) else None


DEV = devata_params()
if not DEV:
    print("unconfigured: devata groupId/poolId/viewId 未配置（config.json devata 或 OW_DEVATA_* env）")
    sys.exit(2)

MAX_BLOCKED = 3  # 连续被拦截（会话失效/风控）重试上限，超过即失败退出，不覆盖已有快照


def atomic_write(fp, text):
    tmp = "%s.%d.tmp" % (fp, os.getpid())  # pid 后缀：并发刷新互不覆盖对方半成品
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(text)
    os.replace(tmp, fp)


try:
    ck = cookie_store()
except Exception as e:  # noqa: BLE001  公共核心快照不含浏览器 Cookie 提取层
    print(json.dumps({"ok": False, "note": "当前构建不含浏览器 Cookie 提取层：%s" % (str(e)[:120] or type(e).__name__)},
                     ensure_ascii=False))
    sys.exit(0)
cli = KunpengEcidClient(ck)
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(os.path.dirname(HERE), "inbox")  # 中间产物入 tools/inbox/（目录级 gitignore，新增零维护）
os.makedirs(OUT, exist_ok=True)

# 全量记录（pageSize 无硬限制；HTML 拦截页实为会话失效，浏览器访问 devata 一次即恢复）
all_recs = []
page = 1
PS = 20
blocked = 0
while True:
    p = {"isTree": "0", "pageSize": str(PS), "groupId": DEV["groupId"], "poolId": DEV["poolId"],
         "viewId": DEV["viewId"], "pageNo": str(page), "orderBy": "", "_maxTotalNum": "",
         "customFields": "", "_t": str(int(time.time() * 1000))}
    try:
        j = cli._get("https://olap.devata.example.com/poolGroup/records", **p)
    except RuntimeError as e:
        blocked += 1
        print(f"page {page}: blocked ({blocked}/{MAX_BLOCKED}), retry PS=6 -> {e}")
        if blocked >= MAX_BLOCKED:
            print("[x] 连续被拦截：疑似会话失效，浏览器访问一次 devata 即续期后重跑（本趟不写文件）")
            sys.exit(1)
        PS = 6
        time.sleep(1)
        continue
    blocked = 0
    d = j.get("data") if isinstance(j, dict) else None
    recs = d if isinstance(d, list) else (d or {}).get("records") if isinstance(d, dict) else None
    if not recs:
        print(f"page {page}: no records, raw keys={list(j.keys()) if isinstance(j,dict) else type(j)}")
        break
    all_recs.extend(recs)
    print(f"page {page}: +{len(recs)} (cum {len(all_recs)})")
    if len(recs) < PS: break
    page += 1
    time.sleep(0.3)

if not all_recs:
    # 会话失效时接口可能返回空页：写空文件会覆盖有效客户池快照，故失败退出保留旧数据
    print("[x] 拉取结果为空（0 条记录）：疑似会话失效，不写文件以保护已有快照；"
          "浏览器访问一次 devata 即续期后重跑")
    sys.exit(1)

rows = []
for r in all_recs:
    ecid = None
    custs = r.get("customers") or []
    if custs: ecid = str(custs[0].get("id") or "") or None
    rows.append({
        "name": r.get("name"), "cid": r.get("cid"), "ecid": ecid,
        "gc": r.get("extGcLevel"), "lmGaap": r.get("extLastMonthGaap"),
        "gaapD": r.get("extGaapD"), "gaapDRate": r.get("extGaapDRate"),
        "biz": r.get("bizCategoryInfo"), "area": r.get("areaInfo"),
    })
atomic_write(f"{OUT}/pool_records.json", json.dumps(rows, ensure_ascii=False, indent=1))
print(f"saved {len(rows)} rows -> pool_records.json")
missing = [r["name"] for r in rows if not r["ecid"]]
print("no-ecid rows:", missing)
