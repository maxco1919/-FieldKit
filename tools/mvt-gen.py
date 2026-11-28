#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""造一张 MVT 测试瓦片（纯标准库，不需要 protobuf 库）

为什么要有这个：离线环境里拿不到真实矢量瓦片，而 MVT 解码器最容易错的地方
恰恰是「zigzag 增量」「packed 字段边界」「ClosePath 要不要补起点」这些二进制细节。
用同一个规范反过来写一个编码器，两边对上，才能证明解码是对的。

生成的 base64 存到 tools/mvt-sample.b64，两个测试脚本都会读它：
  · test-mvt.mjs   —— Node 里直接解，验证图层 / 要素 / 几何 / 值类型
  · test-v2.mjs    —— 通过假桥喂给网页层，验证样式匹配与画布贴图

用法：
    python tools/mvt-gen.py                # 写入 tools/mvt-sample.b64
    python tools/mvt-gen.py --dump         # 顺手把内容摘要打出来
"""

import base64
import os
import struct
import sys

EXTENT = 4096


# ---------------- Protobuf 基础 ----------------

def varint(n):
    if n < 0:
        raise ValueError("varint 不接受负数")
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def zigzag(n):
    return (n << 1) if n >= 0 else ((-n << 1) - 1)


def tag(field, wire):
    return varint((field << 3) | wire)


def ld(field, payload):
    """length-delimited 字段"""
    return tag(field, 2) + varint(len(payload)) + payload


def vu(field, value):
    return tag(field, 0) + varint(value)


def value_msg(v):
    if isinstance(v, bool):
        return vu(7, 1 if v else 0)
    if isinstance(v, float):
        return tag(3, 1) + struct.pack("<d", v)
    if isinstance(v, int):
        return vu(4, v)
    return ld(1, str(v).encode("utf-8"))


# ---------------- 几何编码 ----------------

def geom(parts, closed):
    """parts: 若干条折线；closed: 面要素要发 ClosePath"""
    out = b""
    px = py = 0
    for part in parts:
        if not part:
            continue
        out += varint((1 << 3) | 1)                      # MoveTo × 1
        out += varint(zigzag(part[0][0] - px))
        out += varint(zigzag(part[0][1] - py))
        px, py = part[0]

        rest = part[1:]
        if closed and rest and rest[-1] == part[0]:
            # 面要素的最后一个点常写回起点；ClosePath 会自己补，重复了反而多一个顶点
            rest = rest[:-1]
        if rest:
            out += varint((len(rest) << 3) | 2)          # LineTo × N
            for (x, y) in rest:
                out += varint(zigzag(x - px))
                out += varint(zigzag(y - py))
                px, py = x, y
        if closed:
            out += varint((1 << 3) | 7)                  # ClosePath × 1
    return out


# ---------------- 图层 ----------------

class Layer:
    def __init__(self, name, extent=EXTENT, version=2):
        self.name = name
        self.extent = extent
        self.version = version
        self.keys = []
        self.kidx = {}
        self.vals = []
        self.vidx = {}
        self.feats = []

    def _key(self, k):
        if k not in self.kidx:
            self.kidx[k] = len(self.keys)
            self.keys.append(k)
        return self.kidx[k]

    def _val(self, v):
        key = (type(v).__name__, v)
        if key not in self.vidx:
            self.vidx[key] = len(self.vals)
            self.vals.append(value_msg(v))
        return self.vidx[key]

    def add(self, ftype, parts, props=None, fid=None, extra=b"", closed=None):
        if closed is None:
            closed = (ftype == 3)
        pairs = b""
        for k, v in (props or {}).items():
            pairs += varint(self._key(k)) + varint(self._val(v))
        f = b""
        if fid is not None:
            f += vu(1, fid)
        if pairs:
            f += ld(2, pairs)
        f += vu(3, ftype)
        f += ld(4, geom(parts, closed))
        f += extra
        self.feats.append(f)
        return self

    def encode(self):
        out = ld(1, self.name.encode("utf-8"))
        for f in self.feats:
            out += ld(2, f)
        for k in self.keys:
            out += ld(3, k.encode("utf-8"))
        for v in self.vals:
            out += ld(4, v)
        out += vu(5, self.extent)
        out += vu(15, self.version)
        return out


def build_tile():
    layers = []

    water = Layer("water")
    # 环走一圈再回来：最后一段 dx=-1100，专门用来验证 zigzag 的负数分支
    water.add(3, [[(400, 600), (1500, 600), (1500, 2200), (400, 2200)]],
              {"class": "lake", "name": "昆明湖"})
    layers.append(water)

    land = Layer("landcover")
    land.add(3, [[(2000, 200), (4000, 200), (4000, 900), (2000, 900)]],
             {"class": "grass"})
    layers.append(land)

    bld = Layer("building")
    bld.add(3, [[(2500, 2500), (2700, 2500), (2700, 2700), (2500, 2700)]],
            {"building": "yes", "height": 12.5})
    layers.append(bld)

    road = Layer("transportation")
    road.add(2, [[(0, 2048), (2048, 1900), (4096, 2048)]],
             {"class": "primary", "name": "长安街"}, fid=42,
             extra=vu(99, 7))          # 未知字段：解码器必须跳过而不是崩
    road.add(2, [[(0, 1000), (4096, 1000)]],
             {"class": "motorway", "bridge": True})
    road.add(2, [[(3000, 0), (3000, 4096)]],
             {"class": "path", "tunnel": False})
    layers.append(road)

    rname = Layer("transportation_name")
    rname.add(2, [[(0, 2048), (4096, 2048)]], {"name": "长安街", "class": "primary"})
    layers.append(rname)

    place = Layer("place")
    place.add(1, [[(2048, 2048)]],
              {"name": "天安门", "class": "capital", "rank": 1})
    place.add(1, [[(600, 3600)]],
              {"name": "海淀区", "class": "suburb", "rank": 9})
    layers.append(place)

    poi = Layer("poi")
    poi.add(1, [[(1200, 1500)]], {"name": "故宫", "class": "attraction"})
    layers.append(poi)

    ww = Layer("waterway")
    ww.add(2, [[(1800, 0), (1840, 2000), (1850, 4096)]], {"class": "river"})
    layers.append(ww)

    bd = Layer("boundary")
    bd.add(2, [[(0, 3000), (4096, 3000)]],
           {"admin_level": 2, "disputed": True, "length_km": 3.75})
    layers.append(bd)

    # 故意放一个样式里没有的图层：渲染器应当忽略它，但不能崩，
    # 而且要把图层名列出来——用户下了别的命名体系的包时，这是唯一的线索
    mystery = Layer("mystery_layer")
    mystery.add(1, [[(100, 100)]], {"foo": "bar"})
    layers.append(mystery)

    out = b""
    for l in layers:
        out += ld(3, l.encode())
    return out, layers


def build_alien():
    """一张「图层命名体系不认识」的瓦片。

    真实场景：用户把矢量源换成了自建 tilemaker 或者别的 schema，图层叫
    road / water_area 而不是 transportation / water。渲染器应当什么也不画，
    但必须把图层名列出来——否则用户只看到一张空底图，根本猜不到原因。
    """
    layers = []
    a = Layer("road_network")
    a.add(2, [[(0, 500), (4096, 500)]], {"kind": "main"})
    layers.append(a)
    b = Layer("water_area")
    b.add(3, [[(100, 100), (900, 100), (900, 900), (100, 900)]], {"kind": "lake"})
    layers.append(b)
    out = b""
    for l in layers:
        out += ld(3, l.encode())
    return out, layers


def main():
    data, layers = build_tile()
    alien, alien_layers = build_alien()
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    out = os.path.join(root, "tools", "mvt-sample.b64")
    with open(out, "w", encoding="utf-8") as f:
        f.write(base64.b64encode(data).decode("ascii"))
        f.write("\n")

    out2 = os.path.join(root, "tools", "mvt-alien.b64")
    with open(out2, "w", encoding="utf-8") as f:
        f.write(base64.b64encode(alien).decode("ascii"))
        f.write("\n")

    print("瓦片 %d 字节 → %s" % (len(data), out))
    print("异名瓦片 %d 字节 → %s" % (len(alien), out2))
    if "--dump" in sys.argv:
        for l in layers:
            print("  %-22s %d 个要素  extent=%d v%d"
                  % (l.name, len(l.feats), l.extent, l.version))
        for l in alien_layers:
            print("  [异名] %-16s %d 个要素" % (l.name, len(l.feats)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
