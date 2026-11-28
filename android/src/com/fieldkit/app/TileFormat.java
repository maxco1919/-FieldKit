package com.fieldkit.app;

/**
 * 瓦片格式：栅格图片（png/jpg/webp）还是矢量数据（pbf/mvt）。
 *
 * <p>为什么单独一个类、不塞进 TileDownloader：这几条判断（Accept 头、Content-Type、
 * 单张大小估计、字节魔数）只要错一条，表现都是「下载完成但地图是空的」，而且
 * 在手机上完全看不出是哪一步错的。抽成纯逻辑就能用 JDK 直接单测，见
 * {@code test/TileFormatTest.java}。
 */
public final class TileFormat {

    public static final String PNG = "png";
    public static final String PBF = "pbf";

    private TileFormat() {
    }

    /** 归一化：认 mvt / vector 这些别名，其余一律当栅格 */
    public static String normalize(String f) {
        if (f == null) return PNG;
        String s = f.trim().toLowerCase();
        if ("pbf".equals(s) || "mvt".equals(s) || "vector".equals(s)) return PBF;
        return PNG;
    }

    public static boolean isVector(String f) {
        return PBF.equals(normalize(f));
    }

    /** 回给 WebView 的 MIME。矢量必须给 application/x-protobuf，写成图片类型 fetch 也照样能读，但不合规范 */
    public static String mimeOf(String f) {
        return isVector(f) ? "application/x-protobuf" : "image/png";
    }

    public static String accept(String f) {
        return isVector(f)
                ? "application/x-protobuf,application/octet-stream;q=0.9,*/*;q=0.5"
                : "image/png,image/webp,image/jpeg;q=0.9,image/*;q=0.8";
    }

    /**
     * 单张瓦片的体积估计，用来在下载前告诉用户「大概多大」。
     *
     * <p>矢量瓦片比栅格大得多：同样一块北京城区，z13–16 的栅格约 7 MB，
     * 矢量要 20 MB 上下。估小了会让人以为下载出错，估大了又不敢下。
     */
    public static int avgBytes(String f) {
        return isVector(f) ? 45000 : 18000;
    }

    /**
     * 这一坨字节像不像一张合法瓦片。
     *
     * <p>这道检查防的不是恶意数据，是「服务端返回 200 但内容是 HTML 错误页」——
     * 那种页面长度也有几百字节，按长度过滤挡不住，最后会变成几千行垃圾写进
     * SQLite，包看起来是好的，地图却打不开。
     */
    public static boolean looksLike(String f, byte[] d) {
        if (d == null || d.length < 4) return false;
        return isVector(f) ? looksLikePbf(d) : looksLikeImage(d);
    }

    static boolean looksLikeImage(byte[] d) {
        if (d.length < 8) return false;
        int b0 = d[0] & 0xff;
        if (b0 == 0x89 && (d[1] & 0xff) == 0x50) return true;            // PNG
        if (b0 == 0xff && (d[1] & 0xff) == 0xd8) return true;            // JPEG
        if (b0 == 0x52 && d[1] == 0x49 && d[2] == 0x46 && d[8] == 0x57) return true;  // RIFF....WEBP
        return false;
    }

    /**
     * MVT 顶层只有一个 repeated Layer（field 3, wire 2），所以正常瓦片首字节是 0x1a。
     *
     * <p>放宽到「首字节是合法 protobuf 标签」而不是死抠 0x1a：有些打包工具会在前面
     * 写别的字段。但同时要挡住明显是图片的魔数——把栅格源的地址填进矢量下载，
     * 是最容易犯的配置错误。
     */
    static boolean looksLikePbf(byte[] d) {
        int b0 = d[0] & 0xff;
        if (b0 == 0x89 || b0 == 0xff) return false;                      // PNG / JPEG
        if (b0 == 0x1a) return true;
        int wire = b0 & 0x07;
        if (wire == 4 || wire == 6 || wire == 7) return false;           // 非法 wire type
        // '<' 是 0x3c（wire 4）、'{' 是 0x7b（wire 3），HTML / JSON 到这里就断了
        return wire != 3;
    }
}
