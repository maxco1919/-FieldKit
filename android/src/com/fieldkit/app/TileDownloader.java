package com.fieldkit.app;

import android.content.Context;
import android.os.PowerManager;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * MBTiles 离线包预下载。
 *
 * 结构：
 *   主任务线程 ── 起 1 个写库线程 + N 个下载线程
 *   下载线程只负责 HTTP 拉字节，塞进有界队列；
 *   写库线程单线程消费，每 50 张提交一次事务。
 *
 * 为什么不让每个下载线程自己写库：SQLiteDatabase 的事务是「数据库级」的，
 * 多线程各自 beginTransaction 会直接抛异常；逐条 insert 又慢到不可用。
 * 单写线程 + 批量事务是这里唯一干净的做法。
 *
 * 状态用轮询暴露（stateJson），不走回调推送到 WebView：
 * 用户切到后台、Activity 被回收时下载仍在继续，回来只需重新拉一次状态。
 */
public final class TileDownloader {

    private static final String TAG = "FieldKitTiles";

    /** 并发数。OSM 类公益瓦片服务对并发很敏感，3 路是「能接受」与「别太过分」的折中。 */
    private static final int WORKERS = 3;

    /** 单张瓦片响应上限，防止某个源返回一张巨大的图把库撑爆 */
    private static final int MAX_TILE_BYTES = 1_500_000;

    private static final String DEFAULT_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
    private static final String UA =
            "FieldKit/2.4 (Android; offline map prefetch; contact: FieldKitApp)";

    private static final TileData POISON = new TileData(-1, 0, 0, null);

    /** 服务端明确表示「这里没有瓦片」，不该记成失败 */
    private static final byte[] MISSING = new byte[0];

    private static final TileDownloader INSTANCE = new TileDownloader();

    public static TileDownloader get() {
        return INSTANCE;
    }

    private Context app;
    private PowerManager.WakeLock wake;

    /* ---- 任务状态（网页只读） ---- */
    private volatile String state = "idle";      // idle | running | done | cancelled | error
    private volatile int total = 0;
    private final AtomicInteger done = new AtomicInteger();
    private final AtomicInteger failed = new AtomicInteger();
    private final AtomicInteger missing = new AtomicInteger();
    private final java.util.concurrent.atomic.AtomicLong bytes =
            new java.util.concurrent.atomic.AtomicLong();
    private volatile String pack = "";
    private volatile String msg = "";
    private volatile long startedAt = 0L;
    private volatile boolean stop = false;
    /** 本次任务的瓦片格式：png（栅格图片）或 pbf（矢量数据） */
    private volatile String format = TileFormat.PNG;
    /** 下载完成后是否通过「标准只读方式重新打开」的自检 */
    private volatile boolean verified = false;

    private TileDownloader() {
    }

    public synchronized void init(Context c) {
        if (app == null && c != null) app = c.getApplicationContext();
    }

    /** 瓦片包目录：优先外部私有目录（不占内部存储，也能用文件管理器拷出来） */
    public File dir() {
        File base = null;
        if (app != null) base = app.getExternalFilesDir(null);
        if (base == null && app != null) base = app.getFilesDir();
        if (base == null) base = new File("/data/local/tmp");
        File t = new File(base, "tiles");
        if (!t.exists()) {
            //noinspection ResultOfMethodCallIgnored
            t.mkdirs();
        }
        return t;
    }

    public boolean running() {
        return "running".equals(state);
    }

    /* ---------------- 启动 ---------------- */

    /**
     * @return "ok" 或错误码：busy / empty / too_many / bad_url / no_ctx
     */
    public synchronized String start(String title, double south, double west,
                                     double north, double east, int zMin, int zMax,
                                     String urlTemplate, String fmt) {
        if (running()) return "busy";
        if (app == null) return "no_ctx";

        String tpl = (urlTemplate == null || urlTemplate.trim().isEmpty())
                ? DEFAULT_URL : urlTemplate.trim();
        if (!tpl.contains("{z}") || !tpl.contains("{x}") || !tpl.contains("{y}")) {
            return "bad_url";
        }
        if (!tpl.startsWith("http://") && !tpl.startsWith("https://")) {
            return "bad_url";
        }
        if (zMin < 0 || zMax > 20 || zMax < zMin) return "bad_zoom";

        final int[][] segs = TileMath.segments(south, west, north, east, zMin, zMax);
        final int count = TileMath.countSegments(segs);
        if (count <= 0) return "empty";
        if (count > TileMath.MAX_TILES) return "too_many";

        final String fmtNorm = TileFormat.normalize(fmt);
        format = fmtNorm;

        final String stamp = String.format(Locale.US, "%1$tY%1$tm%1$td-%1$tH%1$tM",
                System.currentTimeMillis());
        final String name = "flk-" + stamp;
        final File out = new File(dir(), name + ".mbtiles");

        state = "running";
        total = count;
        done.set(0);
        failed.set(0);
        missing.set(0);
        bytes.set(0L);
        pack = name;
        msg = "";
        startedAt = System.currentTimeMillis();
        stop = false;
        verified = false;

        final String titleFinal = (title == null || title.trim().isEmpty())
                ? name : title.trim();
        final String attribution = attributionOf(tpl);

        Thread t = new Thread(() -> runJob(segs, count, out, name, titleFinal, tpl,
                attribution, zMin, zMax, south, west, north, east, fmtNorm), "flk-tiles");
        t.setDaemon(true);
        t.start();
        return "ok";
    }

    /** 从瓦片源推导版权署名，写进 MBTiles 的 attribution 字段——这是规范要求，也是礼貌 */
    private static String attributionOf(String tpl) {
        if (tpl.contains("tile.openstreetmap.org")) return "© OpenStreetMap contributors";
        if (tpl.contains("opentopomap")) return "© OpenTopoMap (CC-BY-SA), © OpenStreetMap contributors";
        if (tpl.contains("arcgisonline")) return "© Esri";
        if (tpl.contains("google")) return "© Google";
        return "见瓦片源服务条款";
    }

    private void acquireWake() {
        try {
            if (app == null) return;
            PowerManager pm = (PowerManager) app.getSystemService(Context.POWER_SERVICE);
            if (pm == null) return;
            wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "FieldKit:tiles");
            wake.setReferenceCounted(false);
            wake.acquire(30 * 60 * 1000L);
        } catch (Exception e) {
            Log.w(TAG, "获取 WakeLock 失败", e);
        }
    }

    private void releaseWake() {
        try {
            if (wake != null && wake.isHeld()) wake.release();
        } catch (Exception ignored) {
        }
        wake = null;
    }

    private void runJob(final int[][] segs, final int count, File out, String name,
                        String title, String tpl, String attribution,
                        int zMin, int zMax, double south, double west,
                        double north, double east, String fmt) {
        acquireWake();
        TileStore store = null;
        try {
            if (out.exists()) {
                //noinspection ResultOfMethodCallIgnored
                out.delete();
            }
            store = new TileStore(out).open();

            final BlockingQueue<TileData> q = new ArrayBlockingQueue<>(192);
            final TileStore st = store;
            final AtomicInteger written = new AtomicInteger();

            Thread writer = new Thread(() -> consume(q, st, written), "flk-tiles-writer");
            writer.start();

            final AtomicInteger cursor = new AtomicInteger(0);
            Thread[] ws = new Thread[WORKERS];
            for (int i = 0; i < WORKERS; i++) {
                ws[i] = new Thread(() -> work(segs, count, cursor, q, tpl, fmt), "flk-tiles-" + i);
                ws[i].start();
            }
            for (Thread w : ws) {
                try {
                    w.join();
                } catch (InterruptedException ignored) {
                }
            }
            // 收尾：放毒丸让写线程退出
            boolean queued = false;
            while (!queued) {
                try {
                    queued = q.offer(POISON, 500, TimeUnit.MILLISECONDS);
                } catch (InterruptedException e) {
                    break;
                }
            }
            try {
                writer.join(30_000);
            } catch (InterruptedException ignored) {
            }

            // metadata 必须在所有瓦片写完之后再写，否则打包工具可能读到半成品
            store.putMeta(TileStore.META_NAME, title);
            store.putMeta(TileStore.META_FORMAT, fmt);
            store.putMeta(TileStore.META_BOUNDS,
                    TileMath.boundsString(south, west, north, east));
            store.putMeta(TileStore.META_MINZOOM, String.valueOf(zMin));
            store.putMeta(TileStore.META_MAXZOOM, String.valueOf(zMax));
            store.putMeta(TileStore.META_TYPE, "baselayer");
            store.putMeta(TileStore.META_VERSION, "1");
            store.putMeta(TileStore.META_ATTRIBUTION, attribution);
            store.putMeta(TileStore.META_DESCRIPTION,
                    "FieldKit 离线包 · " + tpl + " · z" + zMin + "-" + zMax
                            + " · " + fmt);

            int got = written.get();
            long size = store.byteSize();
            store.close();
            store = null;

            if (got == 0) {
                state = "error";
                msg = "一张瓦片也没下到，检查网络或瓦片源地址";
                //noinspection ResultOfMethodCallIgnored
                out.delete();
            } else {
                // 自检：用标准只读方式重新打开一遍。能读出表结构和瓦片，才算真能用。
                TileStore.PackInfo pi = TileStore.inspect(out);
                verified = pi.ok;
                if (stop) {
                    state = "cancelled";
                    msg = "已停止，保留已下载的 " + got + " 张";
                } else if (pi.ok) {
                    state = "done";
                    msg = "完成 " + got + " 张，" + TileMath.humanBytes(size);
                } else {
                    state = "done";
                    msg = "下载了 " + got + " 张，但包自检未通过：" + pi.error;
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "下载任务失败", e);
            state = "error";
            msg = "出错：" + e.getClass().getSimpleName()
                    + (e.getMessage() == null ? "" : " / " + e.getMessage());
        } finally {
            if (store != null) store.close();
            releaseWake();
        }
    }

    /** 单写线程：批量提交事务 */
    private void consume(BlockingQueue<TileData> q, TileStore store, AtomicInteger written) {
        int inBatch = 0;
        boolean open = false;
        try {
            store.beginBatch();
            open = true;
            while (true) {
                TileData t = q.poll(500, TimeUnit.MILLISECONDS);
                if (t == null) {
                    // 长时间没新数据就把当前批提交掉，免得断电丢太多
                    if (inBatch > 0) {
                        store.endBatch(true);
                        inBatch = 0;
                        store.beginBatch();
                    }
                    continue;
                }
                if (t.z < 0) break;   // 毒丸

                store.putTileInBatch(t.z, t.x, t.y, t.data);
                written.incrementAndGet();
                if (++inBatch >= 50) {
                    store.endBatch(true);
                    inBatch = 0;
                    store.beginBatch();
                }
            }
            store.endBatch(true);
            open = false;
        } catch (Exception e) {
            Log.w(TAG, "写库线程异常", e);
            msg = "写库失败：" + e.getClass().getSimpleName();
        } finally {
            if (open) {
                try {
                    store.endBatch(false);
                } catch (Exception ignored) {
                }
            }
        }
    }

    /** 下载线程 */
    private void work(int[][] segs, int count, AtomicInteger cursor,
                      BlockingQueue<TileData> q, String tpl, String fmt) {
        while (!stop) {
            int i = cursor.getAndIncrement();
            if (i >= count) return;
            int[] t = TileMath.tileAt(segs, i);
            if (t == null) return;

            byte[] data = fetchWithRetry(tpl, t[0], t[1], t[2], fmt);
            if (data == MISSING) {
                missing.incrementAndGet();
                done.incrementAndGet();
                continue;
            }
            if (data == null) {
                failed.incrementAndGet();
                done.incrementAndGet();
                continue;
            }
            bytes.addAndGet(data.length);
            done.incrementAndGet();

            boolean put = false;
            while (!put && !stop) {
                try {
                    put = q.offer(new TileData(t[0], t[1], t[2], data),
                            300, TimeUnit.MILLISECONDS);
                } catch (InterruptedException e) {
                    return;
                }
            }
            // 轻微节流，别把公益瓦片源打疼
            try {
                Thread.sleep(40);
            } catch (InterruptedException e) {
                return;
            }
        }
    }

    private byte[] fetchWithRetry(String tpl, int z, int x, int y, String fmt) {
        String url = tpl.replace("{z}", String.valueOf(z))
                .replace("{x}", String.valueOf(x))
                .replace("{y}", String.valueOf(y))
                .replace("{-y}", String.valueOf(TileMath.yToTms(y, z)));
        for (int attempt = 0; attempt < 3 && !stop; attempt++) {
            if (attempt > 0) {
                try {
                    Thread.sleep(300L * attempt + (long) (Math.random() * 200));
                } catch (InterruptedException e) {
                    return null;
                }
            }
            byte[] r = fetchOnce(url, fmt);
            if (r != null) return r;
        }
        return null;
    }

    /** @return 瓦片字节 / MISSING / null（需要重试） */
    private byte[] fetchOnce(String urlStr, String fmt) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(urlStr).openConnection();
            c.setConnectTimeout(12_000);
            c.setReadTimeout(20_000);
            c.setInstanceFollowRedirects(true);
            c.setRequestProperty("User-Agent", UA);
            c.setRequestProperty("Accept", TileFormat.accept(fmt));

            int code = c.getResponseCode();
            if (code == 404 || code == 204 || code == 410) return MISSING;
            if (code == 429 || code >= 500) return null;   // 限流/服务端问题，重试
            if (code != 200) return MISSING;

            long len = c.getContentLength();
            if (len > MAX_TILE_BYTES) return MISSING;

            InputStream in = c.getInputStream();
            try {
                ByteArrayOutputStream bo = new ByteArrayOutputStream(
                        len > 0 && len < MAX_TILE_BYTES ? (int) len : 16_384);
                byte[] buf = new byte[8_192];
                int r;
                while ((r = in.read(buf)) > 0) {
                    bo.write(buf, 0, r);
                    if (bo.size() > MAX_TILE_BYTES) return MISSING;
                }
                byte[] d = bo.toByteArray();
                // 小于 60 字节的多半是服务端返回的错误页，别写进库
                if (d.length < 60) return MISSING;
                // 长度够也可能是个 HTML 错误页（200 但内容是网页）。按魔数再筛一道，
                // 否则几千行垃圾会写进 SQLite，包看着是好的、地图却打不开。
                return TileFormat.looksLike(fmt, d) ? d : MISSING;
            } finally {
                try {
                    in.close();
                } catch (Exception ignored) {
                }
            }
        } catch (Exception e) {
            return null;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /* ---------------- 取消 ---------------- */

    public void cancel() {
        if (!running()) return;
        stop = true;
        msg = "正在停止…";
    }

    /* ---------------- 状态与包列表 ---------------- */

    public String stateJson() {
        long elapsed = startedAt == 0 ? 0 : (System.currentTimeMillis() - startedAt) / 1000;
        return "{\"state\":\"" + state + "\""
                + ",\"format\":\"" + format + "\""
                + ",\"total\":" + total
                + ",\"done\":" + done.get()
                + ",\"failed\":" + failed.get()
                + ",\"missing\":" + missing.get()
                + ",\"bytes\":" + bytes.get()
                + ",\"elapsed\":" + elapsed
                + ",\"verify\":" + verified
                + ",\"pack\":\"" + esc(pack) + "\""
                + ",\"msg\":\"" + esc(msg) + "\"}";
    }

    public String packsJson() {
        File[] fs = dir().listFiles((d, n) -> n.endsWith(".mbtiles"));
        if (fs == null || fs.length == 0) return "[]";
        List<File> list = new ArrayList<>(Arrays.asList(fs));
        list.sort(Comparator.comparingLong(File::lastModified).reversed());

        StringBuilder sb = new StringBuilder("[");
        boolean first = true;
        for (File f : list) {
            TileStore.PackInfo p = TileStore.inspect(f);
            if (!first) sb.append(',');
            first = false;
            sb.append("{\"name\":\"").append(esc(p.name)).append('"')
                    .append(",\"title\":\"").append(esc(p.title)).append('"')
                    .append(",\"format\":\"").append(TileFormat.normalize(p.format)).append('"')
                    .append(",\"tiles\":").append(p.tiles)
                    .append(",\"minz\":").append(p.minZoom)
                    .append(",\"maxz\":").append(p.maxZoom)
                    .append(",\"bounds\":\"").append(esc(p.bounds)).append('"')
                    .append(",\"tileBytes\":").append(p.tileBytes)
                    .append(",\"diskBytes\":").append(p.diskBytes)
                    .append(",\"mtime\":").append(f.lastModified())
                    .append(",\"ok\":").append(p.ok)
                    .append(",\"error\":\"").append(esc(p.error)).append('"')
                    .append('}');
        }
        return sb.append(']').toString();
    }

    public String deletePack(String name) {
        if (name == null || !name.matches("[A-Za-z0-9_-]{1,64}")) return "bad_name";
        File f = new File(dir(), name + ".mbtiles");
        if (!f.exists()) return "missing";
        return f.delete() ? "ok" : "failed";
    }

    /** 抽查一张瓦片能不能读出来，给网页端一个「包确实可用」的证据 */
    public boolean probe(String name, int z, int x, int y) {
        if (name == null || !name.matches("[A-Za-z0-9_-]{1,64}")) return false;
        File f = new File(dir(), name + ".mbtiles");
        if (!f.isFile()) return false;
        android.database.sqlite.SQLiteDatabase d = null;
        android.database.Cursor c = null;
        try {
            d = android.database.sqlite.SQLiteDatabase.openDatabase(
                    f.getAbsolutePath(), null,
                    android.database.sqlite.SQLiteDatabase.OPEN_READONLY);
            c = d.rawQuery("SELECT 1 FROM tiles WHERE zoom_level=? "
                            + "AND tile_column=? AND tile_row=? LIMIT 1",
                    new String[]{String.valueOf(z), String.valueOf(x),
                            String.valueOf(TileMath.yToTms(y, z))});
            return c.moveToFirst();
        } catch (Exception e) {
            return false;
        } finally {
            try {
                if (c != null) c.close();
            } catch (Exception ignored) {
            }
            try {
                if (d != null) d.close();
            } catch (Exception ignored) {
            }
        }
    }

    /** 所有包占用的磁盘总量 */
    public long usedBytes() {
        File[] fs = dir().listFiles((d, n) -> n.endsWith(".mbtiles"));
        if (fs == null) return 0L;
        long s = 0;
        for (File f : fs) s += f.length();
        return s;
    }

    private static String esc(String s) {
        if (s == null) return "";
        StringBuilder b = new StringBuilder(s.length() + 8);
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"': b.append("\\\""); break;
                case '\\': b.append("\\\\"); break;
                case '\n': b.append("\\n"); break;
                case '\r': b.append("\\r"); break;
                case '\t': b.append("\\t"); break;
                default:
                    if (c < 0x20) b.append(' ');
                    else b.append(c);
            }
        }
        return b.toString();
    }

    private static final class TileData {
        final int z, x, y;
        final byte[] data;

        TileData(int z, int x, int y, byte[] data) {
            this.z = z;
            this.x = x;
            this.y = y;
            this.data = data;
        }
    }
}
