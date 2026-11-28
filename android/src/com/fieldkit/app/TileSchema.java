package com.fieldkit.app;

/**
 * MBTiles 的全部 SQL 语句。
 *
 * 单独抽出来、不 import 任何 Android 类，是为了让这些语句能在电脑上用真正的
 * SQLite 跑一遍（见 tools/verify-schema.py）——没有真机时，这是唯一能证明
 * 「列名没打错、参数顺序没搞反、TMS 翻转写对了」的办法。
 *
 * 规范出处：https://github.com/mapbox/mbtiles-spec/blob/master/1.3/spec.md
 */
public final class TileSchema {

    private TileSchema() {
    }

    /** 写入时降低 fsync 频率。NORMAL = 崩溃最多丢最后一个事务，不会损坏文件。 */
    public static final String PRAGMA_SYNC = "PRAGMA synchronous=NORMAL";

    public static final String CREATE_METADATA =
            "CREATE TABLE IF NOT EXISTS metadata (name TEXT, value TEXT)";

    public static final String CREATE_METADATA_INDEX =
            "CREATE UNIQUE INDEX IF NOT EXISTS name ON metadata (name)";

    public static final String CREATE_TILES =
            "CREATE TABLE IF NOT EXISTS tiles ("
                    + "zoom_level INTEGER, tile_column INTEGER, "
                    + "tile_row INTEGER, tile_data BLOB)";

    public static final String CREATE_TILES_INDEX =
            "CREATE UNIQUE INDEX IF NOT EXISTS tile_index "
                    + "ON tiles (zoom_level, tile_column, tile_row)";

    /** 参数：1=zoom_level 2=tile_column 3=tile_row(TMS) 4=tile_data */
    public static final String UPSERT_TILE =
            "INSERT OR REPLACE INTO tiles "
                    + "(zoom_level, tile_column, tile_row, tile_data) VALUES (?, ?, ?, ?)";

    /** 参数：1=name 2=value */
    public static final String UPSERT_META =
            "INSERT OR REPLACE INTO metadata (name, value) VALUES (?, ?)";

    /** 参数：1=zoom_level 2=tile_column 3=tile_row(TMS) */
    public static final String HAS_TILE =
            "SELECT 1 FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=? LIMIT 1";

    public static final String GET_TILE =
            "SELECT tile_data FROM tiles "
                    + "WHERE zoom_level=? AND tile_column=? AND tile_row=?";

    public static final String COUNT_TILES = "SELECT COUNT(*) FROM tiles";

    public static final String SUM_BYTES = "SELECT SUM(LENGTH(tile_data)) FROM tiles";

    public static final String META_ALL = "SELECT name, value FROM metadata";

    /** 参数：1=name */
    public static final String META_ONE = "SELECT value FROM metadata WHERE name=?";

    public static final String LIST_TABLES =
            "SELECT name FROM sqlite_master WHERE type='table'";

    /** 建表用到的全部 DDL，按顺序执行 */
    public static String[] ddl() {
        return new String[]{
                CREATE_METADATA,
                CREATE_METADATA_INDEX,
                CREATE_TILES,
                CREATE_TILES_INDEX
        };
    }
}
