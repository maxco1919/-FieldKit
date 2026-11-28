package com.fieldkit.app;

import android.content.ContentValues;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteStatement;

import java.io.File;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * MBTiles 读写。
 *
 * MBTiles 就是按固定表结构组织的 SQLite，不需要任何第三方库——系统自带的
 * SQLiteDatabase 就够。全部 SQL 放在 {@link TileSchema}，这样能在电脑上用
 * 真实 SQLite 跑一遍验证。
 *
 * 三个最容易踩的坑，这里都处理了：
 *   1. tile_row 是 TMS 方案，y 要从上往下翻转（TileMath.yToTms）；
 *   2. metadata 是必填的，缺 name/format/bounds/minzoom/maxzoom 的包很多软件直接拒读；
 *   3. 逐条 insert 会逐条 fsync，一万张能慢到几分钟，必须批量事务 + 复用预编译语句。
 */
public final class TileStore implements AutoCloseable {

    public static final String META_NAME = "name";
    public static final String META_FORMAT = "format";
    public static final String META_BOUNDS = "bounds";
    public static final String META_MINZOOM = "minzoom";
    public static final String META_MAXZOOM = "maxzoom";
    public static final String META_TYPE = "type";
    public static final String META_VERSION = "version";
    public static final String META_ATTRIBUTION = "attribution";
    public static final String META_DESCRIPTION = "description";

    private final File file;
    private SQLiteDatabase db;
    private SQLiteStatement stTile;
    private SQLiteStatement stMeta;

    public TileStore(File file) {
        this.file = file;
    }

    public File file() {
        return file;
    }

    /** 打开（不存在则创建）并保证表结构就位 */
    public TileStore open() {
        db = SQLiteDatabase.openOrCreateDatabase(file, null);
        db.execSQL(TileSchema.PRAGMA_SYNC);
        for (String sql : TileSchema.ddl()) {
            db.execSQL(sql);
        }
        stTile = db.compileStatement(TileSchema.UPSERT_TILE);
        stMeta = db.compileStatement(TileSchema.UPSERT_META);
        return this;
    }

    /**
     * 只读打开，供渲染时反复取图用。
     *
     * 与 {@link #open()} 的区别：不建表、不编译写语句、不设 PRAGMA。只读库上跑
     * DDL 会直接抛异常；而且渲染走的是每帧几十次查询的热路径，多余的准备工作
     * 全部省掉。
     */
    public TileStore openRead() {
        db = SQLiteDatabase.openDatabase(file.getAbsolutePath(), null,
                SQLiteDatabase.OPEN_READONLY);
        return this;
    }

    /* ---------------- 写 ---------------- */

    /** 单张写入（自带事务）。零星补写用；批量请走 beginBatch/putTileInBatch/endBatch */
    public void putTile(int z, int x, int y, byte[] data) {
        beginBatch();
        putTileInBatch(z, x, y, data);
        endBatch(true);
    }

    public void beginBatch() {
        db.beginTransaction();
    }

    /** 事务内写入。入参 y 是 XYZ 方案，落库时自动翻成 TMS。 */
    public void putTileInBatch(int z, int x, int y, byte[] data) {
        stTile.clearBindings();
        stTile.bindLong(1, z);
        stTile.bindLong(2, x);
        stTile.bindLong(3, TileMath.yToTms(y, z));
        stTile.bindBlob(4, data);
        stTile.execute();
    }

    public void endBatch(boolean ok) {
        if (ok) db.setTransactionSuccessful();
        db.endTransaction();
    }

    public void putMeta(String key, String value) {
        stMeta.clearBindings();
        stMeta.bindString(1, key);
        stMeta.bindString(2, value == null ? "" : value);
        stMeta.execute();
    }

    /* ---------------- 读 ---------------- */

    /** 入参 y 是 XYZ 方案 */
    public byte[] getTile(int z, int x, int y) {
        try (Cursor c = db.rawQuery(TileSchema.GET_TILE, args(z, x, y))) {
            return c.moveToFirst() ? c.getBlob(0) : null;
        }
    }

    /** 入参 y 是 XYZ 方案 */
    public boolean hasTile(int z, int x, int y) {
        try (Cursor c = db.rawQuery(TileSchema.HAS_TILE, args(z, x, y))) {
            return c.moveToFirst();
        }
    }

    private static String[] args(int z, int x, int y) {
        return new String[]{String.valueOf(z), String.valueOf(x),
                String.valueOf(TileMath.yToTms(y, z))};
    }

    public int tileCount() {
        try (Cursor c = db.rawQuery(TileSchema.COUNT_TILES, null)) {
            return c.moveToFirst() ? c.getInt(0) : 0;
        }
    }

    public long byteSize() {
        try (Cursor c = db.rawQuery(TileSchema.SUM_BYTES, null)) {
            return c.moveToFirst() ? c.getLong(0) : 0L;
        }
    }

    public Map<String, String> readMeta() {
        Map<String, String> m = new LinkedHashMap<>();
        try (Cursor c = db.rawQuery(TileSchema.META_ALL, null)) {
            while (c.moveToNext()) m.put(c.getString(0), c.getString(1));
        }
        return m;
    }

    public String meta(String key) {
        try (Cursor c = db.rawQuery(TileSchema.META_ONE, new String[]{key})) {
            return c.moveToFirst() ? c.getString(0) : null;
        }
    }

    @Override
    public void close() {
        try {
            if (stTile != null) stTile.close();
        } catch (Exception ignored) {
        }
        try {
            if (stMeta != null) stMeta.close();
        } catch (Exception ignored) {
        }
        stTile = null;
        stMeta = null;
        try {
            if (db != null && db.isOpen()) db.close();
        } catch (Exception ignored) {
        }
        db = null;
    }

    /* ---------------- 只读检查（给列表页用） ---------------- */

    /**
     * 只读打开一个 mbtiles 文件并汇总，不改动它。
     * 用 READONLY：坏包不会被"顺便修好"，能如实报出来。
     */
    public static PackInfo inspect(File f) {
        PackInfo info = new PackInfo();
        info.file = f;
        info.name = f.getName().replace(".mbtiles", "");
        info.diskBytes = f.length();
        if (!f.isFile() || f.length() == 0) {
            info.error = "文件不存在或为空";
            return info;
        }
        SQLiteDatabase d = null;
        try {
            d = SQLiteDatabase.openDatabase(f.getAbsolutePath(), null,
                    SQLiteDatabase.OPEN_READONLY);
            try (Cursor c = d.rawQuery(TileSchema.LIST_TABLES, null)) {
                boolean hasTiles = false, hasMeta = false;
                while (c.moveToNext()) {
                    String n = c.getString(0);
                    if ("tiles".equals(n)) hasTiles = true;
                    if ("metadata".equals(n)) hasMeta = true;
                }
                if (!hasTiles) {
                    info.error = "缺少 tiles 表";
                    return info;
                }
                if (!hasMeta) {
                    info.error = "缺少 metadata 表";
                    return info;
                }
            }
            try (Cursor c = d.rawQuery("SELECT COUNT(*), SUM(LENGTH(tile_data)) FROM tiles", null)) {
                if (c.moveToFirst()) {
                    info.tiles = c.getInt(0);
                    info.tileBytes = c.getLong(1);
                }
            }
            try (Cursor c = d.rawQuery(TileSchema.META_ALL, null)) {
                while (c.moveToNext()) {
                    String k = c.getString(0), v = c.getString(1);
                    if (META_MINZOOM.equals(k)) info.minZoom = parseInt(v, 0);
                    else if (META_MAXZOOM.equals(k)) info.maxZoom = parseInt(v, 0);
                    else if (META_BOUNDS.equals(k)) info.bounds = v;
                    else if (META_NAME.equals(k)) info.title = v;
                    else if (META_ATTRIBUTION.equals(k)) info.attribution = v;
                    else if (META_FORMAT.equals(k)) info.format = TileFormat.normalize(v);
                }
            }
            info.ok = info.tiles > 0;
            if (!info.ok) info.error = "包内没有瓦片";
        } catch (Exception e) {
            info.error = "无法解析：" + e.getClass().getSimpleName();
        } finally {
            try {
                if (d != null) d.close();
            } catch (Exception ignored) {
            }
        }
        return info;
    }

    private static int parseInt(String s, int def) {
        try {
            return Integer.parseInt(s.trim());
        } catch (Exception e) {
            return def;
        }
    }

    /** 一个包的摘要 */
    public static final class PackInfo {
        public File file;
        public String name = "";
        public String title = "";
        public String bounds = "";
        public String attribution = "";
        public String error = "";
        /** png（栅格）或 pbf（矢量）。老包没有这个字段，默认栅格 */
        public String format = TileFormat.PNG;
        public int tiles;
        public int minZoom;
        public int maxZoom;
        public long tileBytes;
        public long diskBytes;
        public boolean ok;
    }
}
