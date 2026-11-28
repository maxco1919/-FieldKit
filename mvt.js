/* MVT（Mapbox Vector Tile）解码器
 *
 * 为什么自己写而不用 MapLibre GL：MapLibre JS 是 900 KB 的 WebGL 引擎，还要配
 * 字体 glyph（中文一套十几 MB）和 sprite 精灵图。这个 App 的安装包才 128 KB，
 * 装进去等于换了个项目。而矢量瓦片的核心其实只有两件事——把 Protobuf 解成
 * 「图层 → 要素 → 坐标序列」，再按样式分层画出来。前者是这份文件，后者在 app.js。
 *
 * 和 MapLibre 保持一致的：
 *   · 同一套 MVT 规范（v2），同一种图层 / 要素 / 标签 / 几何命令结构
 *   · 同一套样式思路：source-layer + filter + paint，按 zoom 插值
 *   · 同一套标注模型：候选点 → 按优先级排 → 贪心避让 → 放不下的丢掉
 * 不同的：
 *   · Canvas 2D 而不是 WebGL；CPU 画几千条线够了，省掉一整个 GPU 渲染管线
 *   · 文字用系统字体 fillText，中文标注天然就有，不用 glyph 文件
 *
 * 纯函数，不碰 DOM，可以在 Node 里直接跑（test-mvt.mjs）。
 *
 * 规范：https://github.com/mapbox/vector-tile-spec/tree/master/2.1
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MVT = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* 几何类型枚举（规范里就是这么定的，不是我们编的） */
  const POINT = 1, LINE = 2, POLYGON = 3;

  /* ---------------- Protobuf 基础 ---------------- */

  function Cursor(bytes, i) {
    this.b = bytes;
    this.i = i || 0;
  }

  function varint(c) {
    let out = 0, mul = 1, byte;
    do {
      if (c.i >= c.b.length) throw new Error('varint 读越界');
      byte = c.b[c.i++];
      // 用乘法而不是 << 累加：<< 是 32 位运算，超过 2^31 会静默变负数
      out += (byte & 0x7f) * mul;
      mul *= 128;
      if (mul > 1.8e19) throw new Error('varint 过长');
    } while (byte & 0x80);
    return out;
  }

  /** 二进制补码的无符号变长整数 → 有符号（MVT 的几何增量用这个） */
  function zigzag(v) {
    return (v % 2 === 0) ? v / 2 : -(v + 1) / 2;
  }

  function utf8(b, from, to) {
    let s = '';
    let i = from;
    const end = to == null ? b.length : to;
    while (i < end) {
      const c = b[i++];
      if (c < 0x80) {
        s += String.fromCharCode(c);
      } else if (c < 0xE0) {
        s += String.fromCharCode(((c & 0x1F) << 6) | (b[i++] & 0x3F));
      } else if (c < 0xF0) {
        const c2 = b[i++], c3 = b[i++];
        s += String.fromCharCode(((c & 0x0F) << 12) | ((c2 & 0x3F) << 6) | (c3 & 0x3F));
      } else {
        const c2 = b[i++], c3 = b[i++], c4 = b[i++];
        let cp = ((c & 0x07) << 18) | ((c2 & 0x3F) << 12) | ((c3 & 0x3F) << 6) | (c4 & 0x3F);
        cp -= 0x10000;
        s += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
      }
    }
    return s;
  }

  function skip(c, wire) {
    if (wire === 0) {
      varint(c);
    } else if (wire === 1) {
      c.i += 8;
    } else if (wire === 2) {
      c.i += varint(c);
    } else if (wire === 5) {
      c.i += 4;
    } else if (wire === 3) {
      // 老式的 group 编码，规范已废弃但留着不至于把整块搞崩
      for (;;) {
        if (c.i >= c.b.length) return;
        const k = varint(c);
        if ((k & 7) === 4) return;
        skip(c, k & 7);
      }
    } else if (wire === 4) {
      return;
    } else {
      throw new Error('未知 wire type ' + wire);
    }
    if (c.i > c.b.length) throw new Error('字段越过数据末尾');
  }

  /** 读一个 length-delimited 字段，返回它的字节视图（不复制） */
  function view(c) {
    const n = varint(c);
    const start = c.i;
    if (start + n > c.b.length) throw new Error('子消息越过数据末尾');
    c.i = start + n;
    return c.b.subarray(start, start + n);
  }

  /**
   * 读一个字符串字段。
   *
   * 必须先把长度读出来、再取起点——写成 utf8(c.b, c.i, c.i + varint(c)) 会错：
   * JS 从左到右求值，第二个 c.i 是在 varint 已经把游标往前推之后才读的，
   * 结果偏移翻倍，读到一堆乱码或者直接越界。
   */
  function strField(c) {
    const n = varint(c);
    const start = c.i;
    if (start + n > c.b.length) throw new Error('字符串越过数据末尾');
    c.i = start + n;
    return utf8(c.b, start, start + n);
  }

  /* ---------------- 值 ---------------- */

  function readValue(bytes) {
    const c = new Cursor(bytes);
    let v = null;
    while (c.i < c.b.length) {
      const k = varint(c), f = k >>> 3, w = k & 7;
      if (f === 1 && w === 2) {
        v = strField(c);
      } else if (f === 2 && w === 5) {
        v = new DataView(c.b.buffer, c.b.byteOffset + c.i, 4).getFloat32(0, true);
        c.i += 4;
      } else if (f === 3 && w === 1) {
        v = new DataView(c.b.buffer, c.b.byteOffset + c.i, 8).getFloat64(0, true);
        c.i += 8;
      } else if ((f === 4 || f === 5) && w === 0) {
        v = varint(c);
      } else if (f === 6 && w === 0) {
        v = zigzag(varint(c));
      } else if (f === 7 && w === 0) {
        v = varint(c) !== 0;
      } else {
        skip(c, w);
      }
    }
    return v;
  }

  /** packed repeated uint32：读成一串数字 */
  function packed(c) {
    const v = view(c);
    const out = [];
    const inner = new Cursor(v);
    while (inner.i < inner.b.length) out.push(varint(inner));
    return out;
  }

  /* ---------------- 几何 ---------------- */

  /**
   * 把命令流解成坐标序列。
   *
   * 命令字：低 3 位是类型（1=MoveTo 2=LineTo 7=ClosePath），高位是重复次数。
   * 坐标是相对上一点的增量，而且是 zigzag 编码——直接读会得到一堆负数错位。
   * 返回的是「若干条独立折线」：点要素就一堆单点，线要素就一条，面要素是多边形环。
   */
  function decodeGeom(cmds) {
    const parts = [];
    let i = 0, x = 0, y = 0, cur = null;

    while (i < cmds.length) {
      const cmd = cmds[i++];
      const id = cmd & 7, count = cmd >>> 3;
      if (count === 0) throw new Error('几何命令的 count 为 0');

      if (id === 1) {                       // MoveTo：开新的一段
        for (let n = 0; n < count; n++) {
          x += zigzag(cmds[i++]);
          y += zigzag(cmds[i++]);
          cur = [[x, y]];
          parts.push(cur);
        }
      } else if (id === 2) {                // LineTo：往当前段追加
        for (let n = 0; n < count; n++) {
          x += zigzag(cmds[i++]);
          y += zigzag(cmds[i++]);
          if (!cur) { cur = [[x, y]]; parts.push(cur); }
          else cur.push([x, y]);
        }
      } else if (id === 7) {                // ClosePath：补回起点
        if (cur && cur.length) {
          const f = cur[0], l = cur[cur.length - 1];
          if (f[0] !== l[0] || f[1] !== l[1]) cur.push([f[0], f[1]]);
        }
      } else {
        throw new Error('未知几何命令 ' + id);
      }
    }
    return parts;
  }

  function bboxOf(parts) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let a = 0; a < parts.length; a++) {
      const pt = parts[a];
      for (let b = 0; b < pt.length; b++) {
        const p = pt[b];
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[1] > maxY) maxY = p[1];
      }
    }
    return { minX, minY, maxX, maxY };
  }

  /* ---------------- 要素 ---------------- */

  function readFeature(bytes, keys, values) {
    const c = new Cursor(bytes);
    let id = -1, type = 0, tagIdx = null, cmds = null;

    while (c.i < c.b.length) {
      const k = varint(c), f = k >>> 3, w = k & 7;
      if (f === 1 && w === 0) id = varint(c);
      else if (f === 2 && w === 2) tagIdx = packed(c);
      else if (f === 3 && w === 0) type = varint(c);
      else if (f === 4 && w === 2) cmds = packed(c);
      else skip(c, w);
    }
    if (!type || !cmds) return null;

    const props = {};
    if (tagIdx) {
      for (let i = 0; i + 1 < tagIdx.length; i += 2) {
        const key = keys[tagIdx[i]];
        if (key === undefined) continue;
        props[key] = values[tagIdx[i + 1]];
      }
    }

    const geom = decodeGeom(cmds);
    if (!geom.length) return null;

    return { id, type, props, geom, bbox: bboxOf(geom) };
  }

  /* ---------------- 图层 / 瓦片 ---------------- */

  function readLayer(bytes) {
    const c = new Cursor(bytes);
    const keys = [];
    const values = [];
    const raw = [];
    let name = '';
    let version = 1;
    let extent = 4096;

    while (c.i < c.b.length) {
      const k = varint(c), f = k >>> 3, w = k & 7;
      if (f === 15 && w === 0) version = varint(c);
      else if (f === 1 && w === 2) name = strField(c);
      else if (f === 2 && w === 2) raw.push(view(c));
      else if (f === 3 && w === 2) keys.push(strField(c));
      else if (f === 4 && w === 2) values.push(readValue(view(c)));
      else if (f === 5 && w === 0) extent = varint(c) || 4096;
      else skip(c, w);
    }

    const features = [];
    for (let i = 0; i < raw.length; i++) {
      const f = readFeature(raw[i], keys, values);
      if (f) features.push(f);
    }
    return { name, version, extent, features };
  }

  /**
   * 解一整张瓦片。
   *
   * 除了标准的 layers 数组，还多给一个 byName 索引——渲染时每个样式层都要按
   * 图层名取要素，线性查一遍 layers 会把这点性能全吃掉。
   */
  function decode(bytes) {
    if (!bytes || !bytes.length) throw new Error('瓦片是空的');
    if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);

    const c = new Cursor(bytes);
    const layers = [];
    const byName = {};

    while (c.i < c.b.length) {
      const k = varint(c), f = k >>> 3, w = k & 7;
      if (f === 3 && w === 2) {
        const l = readLayer(view(c));
        if (l.name) {
          layers.push(l);
          // 同名图层理论上不该出现，真出现了就合并，不要互相覆盖丢数据
          if (byName[l.name]) byName[l.name].features = byName[l.name].features.concat(l.features);
          else byName[l.name] = l;
        }
      } else {
        skip(c, w);
      }
    }
    if (!layers.length) throw new Error('瓦片里没有图层（可能不是 pbf）');
    return { layers, byName };
  }

  /** 图层名与要素数，用来诊断「这个包的命名体系我不认识」 */
  function layerStats(tile) {
    const out = [];
    for (let i = 0; i < tile.layers.length; i++) {
      out.push({ name: tile.layers[i].name, features: tile.layers[i].features.length });
    }
    return out;
  }

  return {
    decode,
    layerStats,
    /* 下面几个导出来只为单元测试，业务代码不该直接用 */
    _zigzag: zigzag,
    _varint: (bytes) => varint(new Cursor(bytes)),
    _decodeGeom: decodeGeom,
    POINT, LINE, POLYGON
  };
});
