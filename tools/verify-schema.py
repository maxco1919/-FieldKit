#!/usr/bin/env python3
"""在真实 SQLite 上跑一遍 TileSchema.java 里的全部 SQL。

为什么需要这个：
  安卓端没有模拟器、没有真机时，TileStore / TileDownloader 一行都跑不起来，
  只能靠"编译通过"敷衍过去。但 SQL 打错一个列名，编译期是绝对发现不了的，
  要等到用户下载了几千张瓦片、写库那一刻才炸。

  这个脚本直接从 TileSchema.java 里把字符串字面量抠出来，在真正的 SQLite 上
  建表、绑定参数写入、读回，再用 mbtiles-check.py 做规范校验。
  它证明的是：语句语法正确、列名对得上、参数顺序没反、TMS 翻转方向对。

用法：
  python tools/verify-schema.py
"""

import os
import re
import sqlite3
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SCHEMA_JAVA = os.path.join(ROOT, "android", "src", "com", "fieldkit", "app", "TileSchema.java")

ok_count = 0
fail_count = 0


def check(name, ok, detail=""):
    global ok_count, fail_count
    if ok:
        ok_count += 1
        print("  [OK]   %s%s" % (name, ("  " + detail) if detail else ""))
    else:
        fail_count += 1
        print("  [FAIL] %s%s" % (name, ("  → " + detail) if detail else ""))


def parse_schema(path):
    """从 Java 源码里提取 `public static final String X = "..." + "...";`"""
    src = open(path, encoding="utf-8").read()
    pat = re.compile(
        r'public\s+static\s+final\s+String\s+(\w+)\s*=\s*((?:\s*"(?:[^"\\]|\\.)*"\s*\+?)+)\s*;',
        re.S)
    out = {}
    for name, blob in pat.findall(src):
        parts = re.findall(r'"((?:[^"\\]|\\.)*)"', blob)
        text = "".join(parts)
        text = (text.replace('\\"', '"').replace("\\n", "\n")
                    .replace("\\t", "\t").replace("\\\\", "\\"))
        out[name] = text
    return out


def main():
    if not os.path.isfile(SCHEMA_JAVA):
        print("找不到 TileSchema.java")
        return 2

    sql = parse_schema(SCHEMA_JAVA)
    print("从 TileSchema.java 提取到 %d 条语句\n" % len(sql))

    need = ["PRAGMA_SYNC", "CREATE_METADATA", "CREATE_METADATA_INDEX", "CREATE_TILES",
            "CREATE_TILES_INDEX", "UPSERT_TILE", "UPSERT_META", "HAS_TILE", "GET_TILE",
            "COUNT_TILES", "SUM_BYTES", "META_ALL", "META_ONE"]
    missing = [k for k in need if k not in sql]
    check("常量齐全", not missing, "缺 " + ", ".join(missing) if missing else "")
    if missing:
        return 1

    db_path = os.path.join(tempfile.gettempdir(), "fieldkit-schema.mbtiles")
    if os.path.exists(db_path):
        os.remove(db_path)

    con = sqlite3.connect(db_path)
    cur = con.cursor()

    print("== 建表 ==")
    try:
        cur.execute(sql["PRAGMA_SYNC"])
        for key in ["CREATE_METADATA", "CREATE_METADATA_INDEX",
                    "CREATE_TILES", "CREATE_TILES_INDEX"]:
            cur.execute(sql[key])
        check("DDL 全部执行成功", True)
    except Exception as e:
        check("DDL 全部执行成功", False, str(e))
        return 1

    tables = {r[0] for r in cur.execute(sql["LIST_TABLES"])}
    check("tiles / metadata 两表都在", "tiles" in tables and "metadata" in tables,
          ", ".join(sorted(tables)))

    cols = [r[1] for r in cur.execute("PRAGMA table_info(tiles)")]
    check("tiles 列名与顺序符合规范",
          cols == ["zoom_level", "tile_column", "tile_row", "tile_data"], ", ".join(cols))

    idx = [r[0] for r in cur.execute(
        "SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%'")]
    check("唯一索引已创建", "tile_index" in idx and "name" in idx, ", ".join(idx))

    print("== 写入（模拟 TileStore.putTileInBatch 的绑定顺序）==")
    # 天安门 z14 的 XYZ 索引，与 TileMathTest 里的参考值一致
    Z, X, Y = 14, 13489, 6208
    TMS_ROW = (1 << Z) - 1 - Y          # 应为 10175
    tile = bytes.fromhex(
        "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4"
        "890000000d4944415478da63f8ffff3f0005fe02fea735d1c40000000049454e44ae426082")

    try:
        cur.execute(sql["UPSERT_TILE"], (Z, X, TMS_ROW, tile))
        check("UPSERT_TILE 四参数绑定成功", True)
    except Exception as e:
        check("UPSERT_TILE 四参数绑定成功", False, str(e))
        return 1

    row = cur.execute("SELECT zoom_level, tile_column, tile_row, LENGTH(tile_data) "
                      "FROM tiles").fetchone()
    check("落库的 tile_row 是 TMS 行号（翻转方向正确）",
          row[2] == TMS_ROW == 10175,
          "xyz y=%d → tms row=%d" % (Y, row[2]))
    check("tile_column 没被写串", row[1] == X, str(row[1]))
    check("BLOB 完整落库", row[3] == len(tile), "%d 字节" % row[3])

    hit = cur.execute(sql["HAS_TILE"], (Z, X, TMS_ROW)).fetchone()
    check("HAS_TILE 能查到", hit is not None)

    miss = cur.execute(sql["HAS_TILE"], (Z, X, Y)).fetchone()
    check("用未翻转的 y 查不到（说明没有重复翻转）", miss is None)

    got = cur.execute(sql["GET_TILE"], (Z, X, TMS_ROW)).fetchone()
    check("GET_TILE 取回的字节与写入一致", bytes(got[0]) == tile, "%d 字节" % len(got[0]))

    # 覆盖写：同一张瓦片再写一次，不该产生第二行
    cur.execute(sql["UPSERT_TILE"], (Z, X, TMS_ROW, tile))
    n = cur.execute(sql["COUNT_TILES"]).fetchone()[0]
    check("重复写入是替换而非追加（唯一索引生效）", n == 1, "%d 行" % n)

    print("== metadata ==")
    meta = {
        "name": "check", "format": "png",
        "bounds": "116.300000,39.850000,116.500000,39.960000",
        "minzoom": "14", "maxzoom": "14",
        "type": "baselayer", "version": "1",
        "attribution": "© OpenStreetMap contributors",
    }
    for k, v in meta.items():
        cur.execute(sql["UPSERT_META"], (k, v))
    check("UPSERT_META 两参数绑定成功", True, "%d 个字段" % len(meta))

    back = dict(cur.execute(sql["META_ALL"]).fetchall())
    check("META_ALL 读回全部字段", back == meta,
          "%d/%d" % (len(back), len(meta)))

    one = cur.execute(sql["META_ONE"], ("bounds",)).fetchone()
    check("META_ONE 按名取单值", one is not None and one[0] == meta["bounds"], str(one))

    total, nbytes = cur.execute("SELECT "
                                "(%s), (%s)" % (sql["COUNT_TILES"], sql["SUM_BYTES"])).fetchone()
    check("COUNT_TILES / SUM_BYTES 可用", total == 1 and nbytes == len(tile),
          "%d 张 / %d 字节" % (total, nbytes))

    con.commit()
    con.close()

    print("== 交给独立的规范检查器 ==")
    r = subprocess.run([sys.executable, os.path.join(HERE, "mbtiles-check.py"), db_path],
                       capture_output=True, text=True, encoding="utf-8", errors="replace")
    tail = [l for l in r.stdout.splitlines() if l.strip().startswith("结论")]
    check("mbtiles-check.py 判定通过", r.returncode == 0,
          tail[0].strip() if tail else r.stdout[-200:])

    if r.returncode != 0:
        print(r.stdout)
    print()
    print("结果：%d 项通过，%d 项失败" % (ok_count, fail_count))
    os.remove(db_path)
    return 0 if fail_count == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
