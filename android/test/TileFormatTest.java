package com.fieldkit.app;

import java.util.Arrays;

/**
 * TileFormat 的单元测试。纯 JDK，不需要模拟器：
 *
 * <pre>
 *   javac -encoding UTF-8 -d /tmp/tft src/com/fieldkit/app/TileFormat.java test/TileFormatTest.java
 *   java -cp /tmp/tft com.fieldkit.app.TileFormatTest
 * </pre>
 */
public class TileFormatTest {

    static int pass = 0, fail = 0;

    static void check(String name, boolean ok) {
        check(name, ok, null);
    }

    static void check(String name, boolean ok, String detail) {
        if (ok) {
            pass++;
            System.out.println("  [OK]   " + name);
        } else {
            fail++;
            System.out.println("  [FAIL] " + name + (detail == null ? "" : "  <- " + detail));
        }
    }

    static byte[] bytes(int... v) {
        byte[] b = new byte[v.length];
        for (int i = 0; i < v.length; i++) b[i] = (byte) v[i];
        return b;
    }

    static byte[] ascii(String s) {
        byte[] b = new byte[s.length()];
        for (int i = 0; i < s.length(); i++) b[i] = (byte) s.charAt(i);
        return b;
    }

    public static void main(String[] args) {
        System.out.println("TileFormat");

        check("null 归一化成 png", TileFormat.PNG.equals(TileFormat.normalize(null)));
        check("mvt / vector 别名都归一成 pbf",
                TileFormat.PBF.equals(TileFormat.normalize("MVT"))
                        && TileFormat.PBF.equals(TileFormat.normalize(" vector ")));
        check("认不出的格式当栅格", TileFormat.PNG.equals(TileFormat.normalize("webp-ish")));

        check("矢量 MIME 是 x-protobuf",
                "application/x-protobuf".equals(TileFormat.mimeOf("pbf")),
                TileFormat.mimeOf("pbf"));
        check("栅格 MIME 是 png", "image/png".equals(TileFormat.mimeOf("png")));

        check("矢量的 Accept 不带 image/*",
                TileFormat.accept("pbf").indexOf("image/") < 0, TileFormat.accept("pbf"));
        check("栅格的 Accept 首选 png",
                TileFormat.accept("png").startsWith("image/png"));
        check("矢量单张估计比栅格大（否则预估体积会严重偏小）",
                TileFormat.avgBytes("pbf") > TileFormat.avgBytes("png") * 2,
                TileFormat.avgBytes("pbf") + " vs " + TileFormat.avgBytes("png"));

        /* PNG 魔数 89 50 4E 47 */
        byte[] png = bytes(0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0);
        check("认得出 PNG", TileFormat.looksLike("png", png));
        check("PNG 当矢量会被拒（填错源的第一道防线）", !TileFormat.looksLike("pbf", png));

        byte[] jpg = bytes(0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0, 0, 0, 0);
        check("认得出 JPEG", TileFormat.looksLike("png", jpg));
        check("JPEG 当矢量会被拒", !TileFormat.looksLike("pbf", jpg));

        byte[] webp = ascii("RIFF1234WEBPVP8 ");
        check("认得出 WebP", TileFormat.looksLike("png", webp), Arrays.toString(webp));

        /* MVT：0x1a = field 3 wire 2 */
        byte[] mvt = bytes(0x1A, 0x05, 0x0A, 0x03, 0x61, 0x62, 0x63, 0, 0);
        check("认得出 MVT（首字节 0x1a）", TileFormat.looksLike("pbf", mvt));
        check("MVT 当栅格会被拒（类型填错也要拦）", !TileFormat.looksLike("png", mvt));

        check("HTML 错误页不算瓦片（矢量）",
                !TileFormat.looksLike("pbf", ascii("<!DOCTYPE html><html>404</html>")));
        check("HTML 错误页不算瓦片（栅格）",
                !TileFormat.looksLike("png", ascii("<!DOCTYPE html><html>404</html>")));
        check("JSON 错误页不算瓦片",
                !TileFormat.looksLike("pbf", ascii("{\"error\":\"invalid key\"}")));
        check("短数据一律拒绝",
                !TileFormat.looksLike("pbf", bytes(0x1A, 0x01)) && !TileFormat.looksLike("png", null));

        System.out.println();
        System.out.println("通过 " + pass + " 项，失败 " + fail + " 项");
        if (fail > 0) System.exit(1);
    }
}
