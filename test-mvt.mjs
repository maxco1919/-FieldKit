/* MVT 解码器单元测试（纯 Node，不需要浏览器）
 *
 *   node test-mvt.mjs
 *
 * 覆盖的是「二进制最容易写错」的地方：zigzag 增量的负数分支、packed 字段边界、
 * ClosePath 补起点、UTF-8 中文往返、未知字段跳过、坏数据要抛错而不是静默。
 * 参考值不是从实现里抄的，是按规范手算的。
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const MVT = require(join(root, 'mvt.js'));

let pass = 0, fail = 0;
const failed = [];

function check(name, ok, detail) {
  if (ok) {
    pass++;
    console.log('  ✓ ' + name);
  } else {
    fail++;
    failed.push(name);
    console.log('  ✗ ' + name + (detail ? '  ← ' + detail : ''));
  }
}

function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  check(name, ok, ok ? '' : '得到 ' + JSON.stringify(got) + '，期望 ' + JSON.stringify(want));
}

console.log('\n—— MVT 解码 ——');

const b64 = readFileSync(join(root, 'tools', 'mvt-sample.b64'), 'utf8').trim();
const bytes = new Uint8Array(Buffer.from(b64, 'base64'));
const tile = MVT.decode(bytes);

check('解出 10 个图层', tile.layers.length === 10, '实际 ' + tile.layers.length);
eq('图层顺序与写入顺序一致',
  tile.layers.map(l => l.name),
  ['water', 'landcover', 'building', 'transportation', 'transportation_name',
   'place', 'poi', 'waterway', 'boundary', 'mystery_layer']);
eq('extent 与 version 正确读回', [tile.layers[0].extent, tile.layers[0].version], [4096, 2]);

/* ---- 面要素：ClosePath 必须补回起点 ---- */
const water = tile.byName.water.features[0];
check('水面是面要素', water.type === MVT.POLYGON, 'type=' + water.type);
check('面环闭合（首尾同点）',
  water.geom[0].length === 5 &&
  water.geom[0][0][0] === water.geom[0][4][0] &&
  water.geom[0][0][1] === water.geom[0][4][1],
  JSON.stringify(water.geom[0]));
eq('面的四个角与规范坐标一致',
  water.geom[0].slice(0, 4),
  [[400, 600], [1500, 600], [1500, 2200], [400, 2200]]);
check('bbox 覆盖整个环',
  water.bbox.minX === 400 && water.bbox.maxX === 1500 &&
  water.bbox.minY === 600 && water.bbox.maxY === 2200,
  JSON.stringify(water.bbox));
eq('中文属性往返无损', water.props.name, '昆明湖');
eq('字符串属性', water.props['class'], 'lake');

/* ---- 线要素：id / 增量 / 未知字段 ---- */
const road = tile.byName.transportation.features[0];
check('线要素 type=2', road.type === MVT.LINE, 'type=' + road.type);
check('要素 id 读出来了', road.id === 42, 'id=' + road.id);
eq('线的三个顶点（含负增量）', road.geom[0], [[0, 2048], [2048, 1900], [4096, 2048]]);
check('未知字段（field 99）被跳过，不污染属性',
  !Object.prototype.hasOwnProperty.call(road.props, '99') &&
  road.props['class'] === 'primary',
  JSON.stringify(road.props));
eq('同一图层里的第二条线', tile.byName.transportation.features[1].geom[0].length, 2);

/* ---- 值类型：bool / double / 整数 ---- */
const bridge = tile.byName.transportation.features[1];
const tunnel = tile.byName.transportation.features[2];
check('bool true 解成 true', bridge.props.bridge === true, String(bridge.props.bridge));
check('bool false 解成 false（不是字符串 "false"）',
  tunnel.props.tunnel === false, String(tunnel.props.tunnel));
const bd = tile.byName.boundary.features[0];
check('整数属性是数字', bd.props.admin_level === 2, typeof bd.props.admin_level);
check('双精度属性还原', Math.abs(bd.props.length_km - 3.75) < 1e-12, String(bd.props.length_km));
check('bool 与数字同层不串味',
  bd.props.disputed === true && bd.props.admin_level === 2);

/* ---- 点要素：MoveTo 多段 ---- */
const places = tile.byName.place.features;
check('同一图层两个点各成一段',
  places.length === 2 && places[0].geom.length === 1 && places[1].geom.length === 1);
eq('点坐标', places[0].geom[0][0], [2048, 2048]);
eq('第二个点的中文名', places[1].props.name, '海淀区');

/* ---- zigzag 的负数分支 ---- */
// 规范里的编码：非负变 2n，负数变 -2n-1。编码器在 Python 侧，解码器在这里，
// 能对上才说明负数增量没读反——这一步错了整张图的坐标会整体镜像。
const zzEnc = (v) => (v >= 0 ? v * 2 : -v * 2 - 1);
check('zigzag 编解码往返一致（覆盖负数与 0）',
  [0, 1, -1, 2, -2, 1100, -1100, 4096, -4096, 999999, -999999]
    .every(v => MVT._zigzag(zzEnc(v)) === v));
check('zigzag 的具体值符合规范（-1 → 1，1 → 2，-1100 → 2199）',
  zzEnc(-1) === 1 && zzEnc(1) === 2 && zzEnc(-1100) === 2199 &&
  MVT._zigzag(2199) === -1100);

/* ---- 坏数据必须抛错，不能返回半个瓦片 ---- */
function throws(fn) {
  try { fn(); return false; } catch (e) { return true; }
}
check('空数据抛错', throws(() => MVT.decode(new Uint8Array(0))));
check('全 0xFF 抛错', throws(() => MVT.decode(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff]))));
check('截断的瓦片抛错', throws(() => MVT.decode(bytes.slice(0, 40))));
check('HTML 错误页抛错（服务端返回 200 但是网页的情况）',
  throws(() => MVT.decode(new TextEncoder().encode('<!DOCTYPE html><html>404</html>'))));
check('纯文本抛错', throws(() => MVT.decode(new TextEncoder().encode('not a tile'))));

/* ---- layerStats ---- */
const stats = MVT.layerStats(tile);
check('layerStats 统计要素数',
  stats.length === 10 && stats.find(s => s.name === 'transportation').features === 3,
  JSON.stringify(stats.map(s => s.name + ':' + s.features)));

/* ---- byName 与 layers 指向同一对象（渲染时按名取，不能是副本） ---- */
check('byName 与 layers 是同一份数据',
  tile.byName.water === tile.layers[0]);

console.log('\n—— 汇总 ——');
console.log('  通过 ' + pass + ' 项，失败 ' + fail + ' 项');
if (fail) {
  console.log('  失败：' + failed.join('、'));
  process.exit(1);
}
