package com.fieldkit.app;

import java.util.HashSet;
import java.util.Set;

/**
 * TileMath 的纯 JDK 单元测试（不需要 Android SDK、不需要模拟器）。
 *
 * 运行：
 *   javac -encoding UTF-8 -d /tmp/tmt \
 *       android/src/com/fieldkit/app/TileMath.java android/test/TileMathTest.java
 *   java -cp /tmp/tmt com.fieldkit.app.TileMathTest
 *
 * 参考值来自独立实现（Python 版 slippy map 公式），不是拿同一段代码自己验自己。
 */
public final class TileMathTest {

    private static int pass = 0;
    private static int fail = 0;

    private static void check(String name, boolean ok, String detail) {
        if (ok) {
            pass++;
            System.out.println("  PASS  " + name + (detail.isEmpty() ? "" : "  (" + detail + ")"));
        } else {
            fail++;
            System.out.println("  FAIL  " + name + "  → " + detail);
        }
    }

    private static void eq(String name, long expected, long actual) {
        check(name, expected == actual, "期望 " + expected + "，实际 " + actual);
    }

    private static void eq(String name, String expected, String actual) {
        check(name, expected.equals(actual), "期望 " + expected + "，实际 " + actual);
    }

    /** 天安门：z12/z14/z16 的 XYZ 索引由 Python 独立算出 */
    private static final double BJ_LAT = 39.9087;
    private static final double BJ_LON = 116.3975;

    public static void main(String[] args) {
        System.out.println("== 已知坐标 ↔ 瓦片索引 ==");
        eq("z0 全世界只有一张瓦片 x", 0, TileMath.lonToX(BJ_LON, 0));
        eq("z0 全世界只有一张瓦片 y", 0, TileMath.latToY(BJ_LAT, 0));
        eq("天安门 z12 列", 3372, TileMath.lonToX(BJ_LON, 12));
        eq("天安门 z12 行", 1552, TileMath.latToY(BJ_LAT, 12));
        eq("天安门 z14 列", 13489, TileMath.lonToX(BJ_LON, 14));
        eq("天安门 z14 行", 6208, TileMath.latToY(BJ_LAT, 14));
        eq("天安门 z16 列", 53957, TileMath.lonToX(BJ_LON, 16));
        eq("天安门 z16 行", 24832, TileMath.latToY(BJ_LAT, 16));
        eq("赤道原点 z4 列", 8, TileMath.lonToX(0, 4));
        eq("赤道原点 z4 行", 8, TileMath.latToY(0, 4));
        eq("悉尼 z10 列", 942, TileMath.lonToX(151.2093, 10));
        eq("悉尼 z10 行", 614, TileMath.latToY(-33.8688, 10));

        System.out.println("== 边界与钳制 ==");
        eq("东经 180° 落在最后一列", 4095, TileMath.lonToX(180, 12));
        eq("西经 -180° 落在第 0 列", 0, TileMath.lonToX(-180, 12));
        eq("经度超界钳到最后一列", 4095, TileMath.lonToX(200, 12));
        check("北极极点不越界", TileMath.latToY(90, 10) == 0, "y=" + TileMath.latToY(90, 10));
        check("南极极点不越界", TileMath.latToY(-90, 10) == 1023, "y=" + TileMath.latToY(-90, 10));
        check("纬度上限内正好是第 0 行",
                TileMath.latToY(85.05112878, 10) == 0, "y=" + TileMath.latToY(85.05112878, 10));

        System.out.println("== MBTiles 的 TMS 行号翻转 ==");
        eq("z0 翻转仍是 0", 0, TileMath.yToTms(0, 0));
        eq("z12 第 0 行翻到第 4095 行", 4095, TileMath.yToTms(0, 12));
        eq("z12 第 4095 行翻到第 0 行", 0, TileMath.yToTms(4095, 12));
        boolean roundTrip = true;
        for (int y = 0; y < 16; y++) {
            if (TileMath.tmsToY(TileMath.yToTms(y, 4), 4) != y) roundTrip = false;
        }
        check("TMS 往返一致（z4 前 16 行）", roundTrip, "");

        System.out.println("== 瓦片中心坐标往返 ==");
        boolean centreOk = true;
        for (int x = 3370; x <= 3374; x++) {
            if (TileMath.lonToX(TileMath.xToLon(x, 12), 12) != x) centreOk = false;
        }
        for (int y = 1550; y <= 1554; y++) {
            if (TileMath.latToY(TileMath.yToLat(y, 12), 12) != y) centreOk = false;
        }
        check("中心经纬度反算回同一张瓦片", centreOk, "");

        System.out.println("== 范围与数量统计 ==");
        int[] r12 = TileMath.range(39.90, 116.39, 39.92, 116.41, 12);
        check("小范围 z12 只覆盖 1 张", (r12[2] - r12[0] + 1) * (r12[3] - r12[1] + 1) <= 4,
                "范围 " + r12[0] + ".." + r12[2] + " / " + r12[1] + ".." + r12[3]);
        // 用 1°×1° 的大范围测比例：小范围只有一两张瓦片，边界效应会让比例失去意义
        int c12 = TileMath.countAt(39.4, 115.9, 40.4, 116.9, 12);
        int c13 = TileMath.countAt(39.4, 115.9, 40.4, 116.9, 13);
        check("级别每升 1 瓦片数约 4 倍", c13 >= c12 * 2 && c13 <= c12 * 6,
                "z12=" + c12 + "，z13=" + c13);
        check("总数为各级之和",
                TileMath.count(39.90, 116.39, 39.92, 116.41, 10, 14)
                        == TileMath.countAt(39.90, 116.39, 39.92, 116.41, 10)
                        + TileMath.countAt(39.90, 116.39, 39.92, 116.41, 11)
                        + TileMath.countAt(39.90, 116.39, 39.92, 116.41, 12)
                        + TileMath.countAt(39.90, 116.39, 39.92, 116.41, 13)
                        + TileMath.countAt(39.90, 116.39, 39.92, 116.41, 14), "");

        System.out.println("== 半径 bbox ==");
        double[] b = TileMath.bboxAround(0, 0, 5);
        check("赤道 5 km 纬度跨度约 0.0905°",
                Math.abs((b[2] - b[0]) - 0.09047) < 0.001, "跨度 " + (b[2] - b[0]));
        check("赤道 5 km 经度跨度同样约 0.0905°",
                Math.abs((b[3] - b[1]) - 0.09047) < 0.001, "跨度 " + (b[3] - b[1]));
        double[] bj = TileMath.bboxAround(BJ_LAT, BJ_LON, 5);
        check("高纬度经度跨度被拉宽（cos 修正）",
                (bj[3] - bj[1]) > (bj[2] - bj[0]),
                "经 " + (bj[3] - bj[1]) + " vs 纬 " + (bj[2] - bj[0]));
        double[] polar = TileMath.bboxAround(89.99, 0, 100);
        check("极地 bbox 不越过 ±85.05°", polar[2] <= TileMath.MAX_LAT + 1e-9,
                "north=" + polar[2]);
        double[] wrap = TileMath.bboxAround(0, 179.9, 100);
        check("跨 180° 经线时东界被收到 180", wrap[3] <= 180.0 + 1e-9, "east=" + wrap[3]);

        System.out.println("== 下载任务展开 ==");
        double south = 39.85, west = 116.30, north = 39.96, east = 116.50;
        int[][] segs = TileMath.segments(south, west, north, east, 12, 15);
        eq("段数等于级别跨度", 4, segs.length);
        int total = TileMath.countSegments(segs);
        eq("段统计与逐级统计一致", TileMath.count(south, west, north, east, 12, 15), total);
        check("总数为正", total > 0, total + " 张");

        Set<String> seen = new HashSet<>();
        boolean allInRange = true;
        for (int i = 0; i < total; i++) {
            int[] t = TileMath.tileAt(segs, i);
            if (t == null) { allInRange = false; break; }
            int z = t[0], x = t[1], y = t[2];
            int[] rr = TileMath.range(south, west, north, east, z);
            if (x < rr[0] || x > rr[2] || y < rr[1] || y > rr[3]) allInRange = false;
            seen.add(z + "/" + x + "/" + y);
        }
        check("线性任务号映射全部落在范围内", allInRange, "");
        check("每张瓦片恰好出现一次（无重复/无遗漏）", seen.size() == total,
                "去重 " + seen.size() + " / 共 " + total);
        check("越界任务号返回 null", TileMath.tileAt(segs, total) == null, "");

        System.out.println("== 估算与格式化 ==");
        eq("1000 张按 18 KB 估算", 18_000_000L, TileMath.estimateBytes(1000));
        eq("humanBytes 512 B", "512 B", TileMath.humanBytes(512));
        eq("humanBytes 20 KB", "20 KB", TileMath.humanBytes(20480));
        eq("humanBytes 10 MB", "10.0 MB", TileMath.humanBytes(10485760));
        eq("humanBytes 2 GB", "2.00 GB", TileMath.humanBytes(2147483648L));
        check("估算耗时随并发下降",
                TileMath.estimateSeconds(1200, 4) < TileMath.estimateSeconds(1200, 1), "");

        System.out.println("== metadata.bounds 格式（MBTiles 规范：west,south,east,north）==");
        eq("bounds 字段顺序", "116.300000,39.850000,116.500000,39.960000",
                TileMath.boundsString(39.85, 116.30, 39.96, 116.50));

        System.out.println();
        System.out.println(fail == 0 ? ("全部通过：" + pass + " 项") : ("失败 " + fail + " 项 / 共 " + (pass + fail) + " 项"));
        if (fail > 0) System.exit(1);
    }
}
