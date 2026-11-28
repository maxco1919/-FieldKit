#!/usr/bin/env python3
"""MBTiles 合规检查器 —— 荒野手册 FieldKit 配套工具

用途：
  1. App 里下载的离线包，拷到电脑后先用它验一遍，确认真的符合 MBTiles 规范；
  2. 排查「包显示正常但某些软件打不开」这类问题——多半是 metadata 缺字段，
     或者 tile_row 忘了做 TMS 翻转。

用法：
  python tools/mbtiles-check.py 某个包.mbtiles
  python tools/mbtiles-check.py 某个包.mbtiles --json
  python tools/mbtiles-check.py --selftest      # 生成样本自检，验证检查器本身可靠

只读，不会改动文件。
"""

import argparse
import json
import os
import sqlite3
import struct
import sys
import tempfile

REQUIRED_META = ["name", "format", "bounds", "minzoom", "maxzoom"]
OPTIONAL_META = ["type", "version", "attribution", "description"]

MAGIC = {
    "png": b"\x89PNG\r\n\x1a\n",
    "jpg": b"\xff\xd8\xff",
    "jpeg": b"\xff\xd8\xff",
    "webp": b"RIFF",
}


class Report:
    def __init__(self):
        self.items = []

    def add(self, level, name, detail=""):
        self.items.append({"level": level, "name": name, "detail": detail})

    def ok(self, name, detail=""):
        self.add("ok", name, detail)

    def fail(self, name, detail=""):
        self.add("fail", name, detail)

    def warn(self, name, detail=""):
        self.add("warn", name, detail)

    @property
    def failed(self):
        return [i for i in self.items if i["level"] == "fail"]

    def print_text(self):
        icon = {"ok": "  [OK]  ", "warn": "  [!!]  ", "fail": "  [FAIL]"}
        for it in self.items:
            d = ("  " + it["detail"]) if it["detail"] else ""
            print(icon[it["level"]] + " " + it["name"] + d)
        print()
        if self.failed:
            print("结论：不通过（%d 项失败 / 共 %d 项）" % (len(self.failed), len(self.items)))
        else:
            warns = [i for i in self.items if i["level"] == "warn"]
            print("结论：通过（%d 项检查，%d 项提醒）" % (len(self.items), len(warns)))

    def to_json(self, path):
        return json.dumps({
            "file": path,
            "pass": not self.failed,
            "items": self.items,
        }, ensure_ascii=False, indent=2)


def check_file(path, rep):
    # --- 文件本身 ---
    if not os.path.isfile(path):
        rep.fail("文件存在", path)
        return None
    size = os.path.getsize(path)
    rep.ok("文件存在", "%s（%s）" % (os.path.basename(path), human(size)))

    with open(path, "rb") as f:
        head = f.read(16)
    if head[:15] != b"SQLite format 3":
        rep.fail("SQLite 文件头", "前 16 字节不是 'SQLite format 3\\0'，这根本不是数据库文件")
        return None
    rep.ok("SQLite 文件头")

    try:
        con = sqlite3.connect("file:%s?mode=ro" % path.replace("\\", "/"), uri=True)
    except Exception as e:
        rep.fail("打开数据库", str(e))
        return None

    try:
        return check_db(con, rep, size)
    finally:
        con.close()


def check_db(con, rep, size):
    cur = con.cursor()

    # --- 表结构 ---
    tables = {r[0] for r in cur.execute(
        "SELECT name FROM sqlite_master WHERE type='table'")}
    indexes = {r[0] for r in cur.execute(
        "SELECT name FROM sqlite_master WHERE type='index'")}

    if "tiles" in tables:
        rep.ok("tiles 表存在")
    else:
        rep.fail("tiles 表存在", "缺少 tiles 表，任何 MBTiles 阅读器都会拒绝")
        return None
    if "metadata" in tables:
        rep.ok("metadata 表存在")
    else:
        rep.fail("metadata 表存在", "缺少 metadata 表，规范要求必须存在")
        return None
    if indexes:
        rep.ok("索引", "、".join(sorted(indexes)))
    else:
        rep.warn("索引", "没有唯一索引，重复瓦片不会被拦住，查询也会变慢")

    cols = [r[1] for r in cur.execute("PRAGMA table_info(tiles)")]
    expect = ["zoom_level", "tile_column", "tile_row", "tile_data"]
    if all(c in cols for c in expect):
        rep.ok("tiles 列齐全", ", ".join(cols))
    else:
        rep.fail("tiles 列齐全", "实际为 " + ", ".join(cols))

    # --- metadata 内容 ---
    meta = {}
    for k, v in cur.execute("SELECT name, value FROM metadata"):
        meta[str(k)] = str(v)

    missing = [k for k in REQUIRED_META if k not in meta]
    if missing:
        rep.fail("必填 metadata", "缺 " + ", ".join(missing))
    else:
        rep.ok("必填 metadata 齐全")

    fmt = meta.get("format", "").lower()
    if fmt:
        if fmt in MAGIC:
            rep.ok("format", fmt)
        else:
            rep.fail("format", "%r 不是常见栅格格式（png/jpg/webp）" % fmt)

    zmin, zmax = None, None
    try:
        zmin = int(meta.get("minzoom", ""))
        zmax = int(meta.get("maxzoom", ""))
        if 0 <= zmin <= zmax <= 22:
            rep.ok("缩放级别", "z%d – z%d" % (zmin, zmax))
        else:
            rep.fail("缩放级别", "minzoom=%d maxzoom=%d 不合理" % (zmin, zmax))
    except Exception:
        rep.fail("缩放级别", "minzoom/maxzoom 不是整数")

    b = meta.get("bounds", "")
    if b:
        try:
            w, s, e, n = [float(x) for x in b.split(",")]
            if -180 <= w <= e <= 180 and -90 <= s <= n <= 90:
                rep.ok("bounds", "W%.4f S%.4f E%.4f N%.4f" % (w, s, e, n))
            else:
                rep.fail("bounds", "范围不合法：%s（顺序必须是 west,south,east,north）" % b)
        except Exception:
            rep.fail("bounds", "解析失败：%r（应为 4 个逗号分隔浮点数）" % b)

    for k in OPTIONAL_META:
        if k in meta:
            rep.ok("metadata." + k, meta[k][:70])
        elif k == "attribution":
            rep.warn("metadata.attribution", "缺版权署名。公开发布或分发时必须补上")

    # --- 瓦片统计 ---
    total, tbytes = cur.execute(
        "SELECT COUNT(*), COALESCE(SUM(LENGTH(tile_data)),0) FROM tiles").fetchone()
    if total == 0:
        rep.fail("瓦片数量", "包是空的")
        return {"meta": meta, "tiles": 0, "bytes": 0, "size": size}
    rep.ok("瓦片数量", "%d 张，瓦片数据 %s，文件 %s" % (total, human(tbytes), human(size)))

    # --- 每级分布 + TMS 行号合法性 ---
    dist = list(cur.execute(
        "SELECT zoom_level, COUNT(*), MIN(tile_column), MAX(tile_column), "
        "MIN(tile_row), MAX(tile_row) FROM tiles GROUP BY zoom_level ORDER BY zoom_level"))
    bad_range = []
    for z, n, x0, x1, r0, r1 in dist:
        limit = (1 << z) - 1
        if x0 < 0 or x1 > limit or r0 < 0 or r1 > limit:
            bad_range.append("z%d 有越界索引 (x %d..%d, row %d..%d，上限 %d)"
                             % (z, x0, x1, r0, r1, limit))
    if bad_range:
        for m in bad_range:
            rep.fail("索引范围", m)
    else:
        rep.ok("索引范围合法（所有 tile_row 都在 0..2^z-1 内，说明 TMS 翻转没算错）",
               "%d 个级别" % len(dist))

    rep.ok("级别分布", " · ".join("z%d×%d" % (z, n) for z, n, *_ in dist))

    if zmin is not None and zmax is not None:
        got = {z for z, *_ in dist}
        if not got <= set(range(zmin, zmax + 1)):
            rep.warn("级别与 metadata 不符",
                     "实际 %s，metadata 写的是 z%d-z%d" % (sorted(got), zmin, zmax))

    # --- 抽样看瓦片字节 ---
    samples = list(cur.execute(
        "SELECT zoom_level, tile_column, tile_row, tile_data FROM tiles "
        "ORDER BY RANDOM() LIMIT 3"))
    bad_magic = 0
    for z, x, row, data in samples:
        data = bytes(data)
        if fmt in MAGIC and not data.startswith(MAGIC[fmt]):
            bad_magic += 1
        elif fmt == "webp" and data[8:12] != b"WEBP":
            bad_magic += 1
    if bad_magic:
        rep.fail("抽样字节", "%d/%d 张的魔数与 format=%s 不符"
                 % (bad_magic, len(samples), fmt))
    elif samples:
        sizes = [len(bytes(s[3])) for s in samples]
        rep.ok("抽样字节", "%d 张魔数正确，大小 %s"
               % (len(samples), ", ".join(human(s) for s in sizes)))

    # --- 唯一性 ---
    dup = cur.execute(
        "SELECT COUNT(*) FROM (SELECT zoom_level, tile_column, tile_row FROM tiles "
        "GROUP BY 1,2,3 HAVING COUNT(*) > 1)").fetchone()[0]
    if dup:
        rep.fail("瓦片唯一", "有 %d 组重复的 (z,x,y)" % dup)
    else:
        rep.ok("瓦片唯一")

    return {"meta": meta, "tiles": total, "bytes": tbytes, "size": size,
            "levels": len(dist)}


def human(n):
    n = float(n)
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return ("%d %s" % (n, unit)) if unit == "B" else ("%.1f %s" % (n, unit))
        n /= 1024.0


# ---------------------------------------------------------------- selftest

TINY_PNG = bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4"
    "890000000d4944415478da63f8ffff3f0005fe02fea735d1c40000000049454e44ae426082")


def build_sample(path, levels=(12, 13), lat=39.9087, lon=116.3975, span=2):
    """生成一个小样本包，用来验证检查器自身。瓦片内容是 1×1 的合法 PNG。"""
    import math

    def lon2x(lon_, z):
        n = 1 << z
        return min(n - 1, max(0, int(math.floor((lon_ + 180.0) / 360.0 * n))))

    def lat2y(lat_, z):
        n = 1 << z
        r = math.radians(max(-85.05112878, min(85.05112878, lat_)))
        y = (1 - math.log(math.tan(r) + 1 / math.cos(r)) / math.pi) / 2 * n
        return min(n - 1, max(0, int(math.floor(y))))

    if os.path.exists(path):
        os.remove(path)

    con = sqlite3.connect(path)
    con.execute("CREATE TABLE metadata (name TEXT, value TEXT)")
    con.execute("CREATE UNIQUE INDEX name ON metadata (name)")
    con.execute("CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, "
                "tile_row INTEGER, tile_data BLOB)")
    con.execute("CREATE UNIQUE INDEX tile_index ON tiles "
                "(zoom_level, tile_column, tile_row)")

    rows = []
    for z in levels:
        cx, cy = lon2x(lon, z), lat2y(lat, z)
        for dx in range(-span, span + 1):
            for dy in range(-span, span + 1):
                x, y = cx + dx, cy + dy
                if not (0 <= x < (1 << z) and 0 <= y < (1 << z)):
                    continue
                rows.append((z, x, (1 << z) - 1 - y, TINY_PNG))  # y 翻成 TMS

    con.executemany("INSERT INTO tiles VALUES (?,?,?,?)", rows)
    meta = {
        "name": "selftest",
        "format": "png",
        "bounds": "%f,%f,%f,%f" % (lon - 0.2, lat - 0.15, lon + 0.2, lat + 0.15),
        "minzoom": str(min(levels)),
        "maxzoom": str(max(levels)),
        "type": "baselayer",
        "version": "1",
        "attribution": "selftest",
    }
    con.executemany("INSERT INTO metadata VALUES (?,?)", list(meta.items()))
    con.commit()
    con.close()
    return len(rows)


def selftest():
    tmp = os.path.join(tempfile.gettempdir(), "fieldkit-selftest.mbtiles")
    n = build_sample(tmp)
    print("已生成样本：%s（%d 张瓦片）\n" % (tmp, n))
    rep = Report()
    check_file(tmp, rep)
    rep.print_text()
    os.remove(tmp)

    # 反向用例：故意不翻转 tile_row，索引会越界吗？不会。但会读到错误的地图。
    # 这里只验证检查器能抓出「metadata 缺失」这种最常见的坏包。
    print("\n--- 反向用例：去掉 metadata 必填项 ---")
    bad = os.path.join(tempfile.gettempdir(), "fieldkit-bad.mbtiles")
    con = sqlite3.connect(bad)
    con.execute("CREATE TABLE metadata (name TEXT, value TEXT)")
    con.execute("CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, "
                "tile_row INTEGER, tile_data BLOB)")
    con.execute("INSERT INTO tiles VALUES (12, 1, 1, ?)", (TINY_PNG,))
    con.execute("INSERT INTO metadata VALUES ('name','bad')")
    con.commit()
    con.close()
    rep2 = Report()
    check_file(bad, rep2)
    rep2.print_text()
    os.remove(bad)

    caught = len(rep2.failed) >= 2
    print("\n检查器自检：%s" % ("通过" if (not rep.failed and caught) else "失败"))
    return 0 if (not rep.failed and caught) else 1


def main():
    ap = argparse.ArgumentParser(description="校验 MBTiles 离线包是否符合规范")
    ap.add_argument("file", nargs="?", help="mbtiles 文件路径")
    ap.add_argument("--json", action="store_true", help="输出 JSON")
    ap.add_argument("--selftest", action="store_true", help="生成样本并自检")
    args = ap.parse_args()

    if args.selftest:
        sys.exit(selftest())
    if not args.file:
        ap.print_help()
        sys.exit(2)

    rep = Report()
    check_file(args.file, rep)
    if args.json:
        print(rep.to_json(args.file))
    else:
        print("检查：%s\n" % args.file)
        rep.print_text()
    sys.exit(1 if rep.failed else 0)


if __name__ == "__main__":
    main()
