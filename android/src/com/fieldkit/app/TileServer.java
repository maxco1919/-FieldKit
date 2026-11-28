package com.fieldkit.app;

import java.io.File;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 把已下载的 MBTiles 包暴露成 HTTP 瓦片。
 *
 * <p>为什么不走 base64 桥接：一张 256×256 的 PNG 约 6–18 KB，转成 base64 要膨胀
 * 1/3，一路 String 跨 JNI 传进 JS，再喂给 Image 解码——一屏 12 张就是二十几万字符的
 * 字符串。而走 WebView 的资源拦截，浏览器自己会做解码、内存缓存、甚至复用解码结果，
 * JS 侧只需要一个 {@code <img src>}。
 *
 * <p>另一个好处是：{@code shouldInterceptRequest} 在 WebView 的后台线程上执行，
 * 天然不占 UI 线程，读 SQLite 不会卡界面。
 *
 * <p>包句柄做了 LRU 缓存。一个包反复 open/close 的话，每次都要重新建连接、
 * 预编译语句，拖动地图时每帧几十次请求会非常明显。同时开的上限压到 4 个，
 * 避免用户存了十几个包时把文件句柄耗光。
 */
public final class TileServer {

    /** 同时保持打开的包数量上限 */
    private static final int MAX_OPEN = 4;

    /** 按访问顺序排列，最近的放最后；超过上限就关掉最久没用的 */
    private static final LinkedHashMap<String, TileStore> OPEN =
            new LinkedHashMap<String, TileStore>(8, 0.75f, true) {
                @Override
                protected boolean removeEldestEntry(Map.Entry<String, TileStore> e) {
                    if (size() <= MAX_OPEN) return false;
                    TileStore old = e.getValue();
                    if (old != null) old.close();
                    return true;
                }
            };

    private static File dir;

    private TileServer() {
    }

    public static synchronized void init(File tileDir) {
        if (dir == null || !dir.equals(tileDir)) {
            closeAll();
            dir = tileDir;
        }
    }

    /** 包名只允许字母数字下划线短横，杜绝 ../ 之类的路径穿越 */
    public static boolean validName(String name) {
        return name != null && name.matches("[A-Za-z0-9_-]{1,64}");
    }

    public static synchronized File fileOf(String name) {
        if (dir == null || !validName(name)) return null;
        File f = new File(dir, name + ".mbtiles");
        return f.isFile() ? f : null;
    }

    public static synchronized List<String> packs() {
        List<String> out = new ArrayList<>();
        if (dir == null || !dir.isDirectory()) return out;
        File[] fs = dir.listFiles();
        if (fs == null) return out;
        for (File f : fs) {
            String n = f.getName();
            if (n.endsWith(".mbtiles")) out.add(n.substring(0, n.length() - 8));
        }
        return out;
    }

    /** 取一张瓦片；没有就返回 null（调用方据此回 404，前端会画成「瓦片缺失」） */
    public static synchronized byte[] tile(String name, int z, int x, int y) {
        if (z < 0 || z > 22) return null;
        int n = 1 << z;
        // XYZ 方案里 x 循环、y 不能越界
        if (x < 0 || x >= n || y < 0 || y >= n) return null;

        TileStore s = store(name, false);
        if (s == null) return null;
        try {
            return s.getTile(z, x, y);
        } catch (Exception e) {
            // 包被外面删掉、磁盘拔了之类：把这个句柄丢掉，下次重新打开
            drop(name);
            return null;
        }
    }

    /** 某个包是否覆盖这一级（省掉前端一次白跑请求） */
    public static synchronized boolean hasZoom(String name, int z) {
        TileStore s = store(name, false);
        if (s == null) return false;
        try {
            int mn = parse(s.meta(TileStore.META_MINZOOM), 0);
            int mx = parse(s.meta(TileStore.META_MAXZOOM), 22);
            return z >= mn && z <= mx;
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * 这个包的 MIME。
     *
     * <p>栅格给 image/png，矢量给 application/x-protobuf。类型给错的话浏览器
     * 那边 <img> 会解析失败、fetch 倒是能读到字节，表现是「栅格一片空白、
     * 矢量正常」——查起来很绕，所以这里按包自带的 metadata 老实返回。
     */
    public static synchronized String mimeOf(String name) {
        TileStore s = store(name, false);
        if (s == null) return "image/png";
        try {
            return TileFormat.mimeOf(s.meta(TileStore.META_FORMAT));
        } catch (Exception e) {
            return "image/png";
        }
    }

    /** 删包前必须先放掉句柄，否则 Windows/部分 ROM 上文件删不掉 */
    public static synchronized void drop(String name) {
        TileStore s = OPEN.remove(name);
        if (s != null) s.close();
    }

    public static synchronized void closeAll() {
        for (TileStore s : OPEN.values()) {
            if (s != null) s.close();
        }
        OPEN.clear();
    }

    private static TileStore store(String name, boolean create) {
        if (dir == null || !validName(name)) return null;
        if (OPEN.containsKey(name)) return OPEN.get(name);

        File f = new File(dir, name + ".mbtiles");
        if (!f.isFile() || f.length() == 0) return null;

        TileStore s = null;
        try {
            s = new TileStore(f).openRead();
            // 摸一下 metadata，确认不是个空壳文件
            if (s.meta(TileStore.META_FORMAT) == null && s.tileCount() == 0) {
                s.close();
                return null;
            }
        } catch (Exception e) {
            if (s != null) s.close();
            return null;
        }
        OPEN.put(name, s);
        return s;
    }

    private static int parse(String v, int def) {
        try {
            return v == null ? def : Integer.parseInt(v.trim());
        } catch (Exception e) {
            return def;
        }
    }

    /** 调试用：当前打开了哪些包 */
    public static synchronized String openNames() {
        StringBuilder sb = new StringBuilder();
        Iterator<String> it = OPEN.keySet().iterator();
        while (it.hasNext()) {
            if (sb.length() > 0) sb.append(',');
            sb.append(it.next());
        }
        return sb.toString();
    }
}
