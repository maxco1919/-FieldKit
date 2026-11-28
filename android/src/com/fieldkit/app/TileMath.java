package com.fieldkit.app;

import java.util.Locale;

/**
 * 瓦片坐标数学 —— 纯 JDK，不 import 任何 Android 类。
 *
 * 这样做的原因：没有模拟器/真机时，原生逻辑完全无法运行验证。
 * 把「算哪些瓦片、算多少张、估多大」这类容易出错的纯计算抽出来，
 * 就能用 javac + java 直接跑断言（见 test/TileMathTest.java）。
 *
 * 坐标约定：
 *   - 对外（OSM/XYZ）y 从上往下 0..2^z-1
 *   - MBTiles 规范内部用 TMS，tile_row 从下往上，需要翻转
 *   - 经纬度一律 WGS-84
 */
public final class TileMath {

    /** 单个离线包允许的最大瓦片数。防止用户误把 z 拉到 19 下掉几万张。 */
    public static final int MAX_TILES = 12000;

    /** 估算体积用的单张平均值：PNG 瓦片 10~30 KB，取中位偏保守值。 */
    public static final int AVG_TILE_BYTES = 18000;

    /** Web 墨卡托能表示的最大纬度。超出部分无瓦片。 */
    public static final double MAX_LAT = 85.05112878;

    private TileMath() {
    }

    private static int clamp(int v, int lo, int hi) {
        return v < lo ? lo : (v > hi ? hi : v);
    }

    /* ---------------- 经纬度 ↔ 瓦片 ---------------- */

    public static int lonToX(double lon, int z) {
        int n = 1 << z;
        double x = (lon + 180.0) / 360.0 * n;
        return clamp((int) Math.floor(x), 0, n - 1);
    }

    /** 标准 Web 墨卡托：y 向下增大 */
    public static int latToY(double lat, int z) {
        int n = 1 << z;
        double r = Math.toRadians(clampLat(lat));
        double y = (1.0 - Math.log(Math.tan(r) + 1.0 / Math.cos(r)) / Math.PI) / 2.0 * n;
        return clamp((int) Math.floor(y), 0, n - 1);
    }

    /** 瓦片中心经度 */
    public static double xToLon(int x, int z) {
        int n = 1 << z;
        return (x + 0.5) / n * 360.0 - 180.0;
    }

    /** 瓦片中心纬度 */
    public static double yToLat(int y, int z) {
        int n = 1 << z;
        double t = Math.PI - 2.0 * Math.PI * (y + 0.5) / n;
        return Math.toDegrees(Math.atan(Math.sinh(t)));
    }

    public static double clampLat(double lat) {
        return lat > MAX_LAT ? MAX_LAT : (lat < -MAX_LAT ? -MAX_LAT : lat);
    }

    /* ---------------- XYZ ↔ TMS ---------------- */

    /** MBTiles 的 tile_row 是 TMS 方案，与 XYZ 的 y 上下相反 */
    public static int yToTms(int y, int z) {
        return (1 << z) - 1 - y;
    }

    public static int tmsToY(int row, int z) {
        return (1 << z) - 1 - row;
    }

    /* ---------------- 范围与统计 ---------------- */

    /**
     * 某一缩放级别下覆盖 bbox 的瓦片范围。
     * @return {x0, y0, x1, y1}，闭区间
     */
    public static int[] range(double south, double west, double north, double east, int z) {
        int x0 = lonToX(west, z);
        int x1 = lonToX(east, z);
        int y0 = latToY(north, z);   // 北边 y 小
        int y1 = latToY(south, z);
        if (x1 < x0) { int t = x0; x0 = x1; x1 = t; }
        if (y1 < y0) { int t = y0; y0 = y1; y1 = t; }
        return new int[]{x0, y0, x1, y1};
    }

    /** 某一级别覆盖 bbox 的瓦片数 */
    public static int countAt(double south, double west, double north, double east, int z) {
        int[] r = range(south, west, north, east, z);
        return (r[2] - r[0] + 1) * (r[3] - r[1] + 1);
    }

    /** zMin..zMax（含两端）的总瓦片数 */
    public static int count(double south, double west, double north, double east, int zMin, int zMax) {
        int total = 0;
        for (int z = zMin; z <= zMax; z++) total += countAt(south, west, north, east, z);
        return total;
    }

    /** 按平均体积估算字节数（栅格默认值） */
    public static long estimateBytes(int tiles) {
        return (long) tiles * AVG_TILE_BYTES;
    }

    /** 按指定单张体积估算。矢量瓦片比栅格大得多，不能共用一个常数。 */
    public static long estimateBytes(int tiles, int perTile) {
        return (long) tiles * Math.max(1, perTile);
    }

    /**
     * 以某点为圆心、半径 r 公里的正方形 bbox。
     * 用正方形而不是圆：瓦片是方的，圆只会让边缘多切掉一圈。
     * @return {south, west, north, east}
     */
    public static double[] bboxAround(double lat, double lon, double radiusKm) {
        double dLat = radiusKm * 1000.0 / 110540.0;
        double cos = Math.cos(Math.toRadians(clampLat(lat)));
        if (Math.abs(cos) < 1e-9) cos = 1e-9;
        double dLon = radiusKm * 1000.0 / (111320.0 * Math.abs(cos));

        double south = clampLat(lat - dLat);
        double north = clampLat(lat + dLat);
        double west = lon - dLon;
        double east = lon + dLon;
        // 跨越 180° 经线时收拢到一侧，避免算出半个地球的瓦片
        west = Math.max(-180.0, west);
        east = Math.min(180.0, east);
        return new double[]{south, west, north, east};
    }

    /**
     * 把下载计划拆成「每个级别一段」的整数列表，避免一次性把上万个三元组建对象。
     * @return 每段 5 个 int：{z, x0, x1, y0, y1}
     */
    public static int[][] segments(double south, double west, double north, double east,
                                   int zMin, int zMax) {
        int levels = Math.max(0, zMax - zMin + 1);
        int[][] out = new int[levels][];
        for (int i = 0; i < levels; i++) {
            int z = zMin + i;
            int[] r = range(south, west, north, east, z);
            out[i] = new int[]{z, r[0], r[2], r[1], r[3]};
        }
        return out;
    }

    /** 依据段列表求总瓦片数 */
    public static int countSegments(int[][] segs) {
        int total = 0;
        for (int[] s : segs) {
            long w = (long) s[2] - s[1] + 1;
            long h = (long) s[4] - s[3] + 1;
            total += (int) (w * h);
        }
        return total;
    }

    /**
     * 给定一个 z 下的瓦片索引（按段推进），返回该段内第 n 个瓦片的 {x, y}。
     * 下载线程用它把线性任务号映射回坐标，不必先把全部瓦片展开成数组。
     */
    public static int[] tileAt(int[][] segs, int index) {
        int left = index;
        for (int[] s : segs) {
            int w = s[2] - s[1] + 1;
            int h = s[4] - s[3] + 1;
            int n = w * h;
            if (left < n) {
                return new int[]{s[0], s[1] + left % w, s[3] + left / w};
            }
            left -= n;
        }
        return null;
    }

    /** 把 bbox 格式化成 MBTiles metadata.bounds：west,south,east,north */
    public static String boundsString(double south, double west, double north, double east) {
        return String.format(Locale.US, "%.6f,%.6f,%.6f,%.6f", west, south, east, north);
    }

    /** 估算耗时（秒），按每张 0.12s、并发 3 路算 */
    public static int estimateSeconds(int tiles, int concurrency) {
        if (concurrency < 1) concurrency = 1;
        return (int) Math.ceil(tiles * 0.12 / concurrency) + 2;
    }

    /** 人类可读体积 */
    public static String humanBytes(long b) {
        if (b < 1024) return b + " B";
        if (b < 1024 * 1024) return String.format(Locale.US, "%.0f KB", b / 1024.0);
        if (b < 1024L * 1024 * 1024) return String.format(Locale.US, "%.1f MB", b / 1048576.0);
        return String.format(Locale.US, "%.2f GB", b / 1073741824.0);
    }
}
