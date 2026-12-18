package com.survival.fieldkit;

/**
 * 定位采样策略（纯逻辑，不依赖 Android 框架）。
 *
 * 独立成类的原因：这是整个低功耗设计的决策核心，抽出来就能用纯 JDK 跑单元测试，
 * 不必为了验证几条阈值去开模拟器。
 *
 * 设计要点：
 * 1. 省电的主要杠杆是「定位间隔」（minTime）——它直接决定 GPS 芯片的占空比，
 *    间隔越大，芯片休眠越久。距离阈值（minDistance）只是额外过滤。
 * 2. 因此各档位的 minDistance 都设得很小（甚至为 0），靠 minTime 保证静止时仍有
 *    「心跳」回调。否则设备静止后不再产生位置更新，服务就永远发现不了用户又开始走动，
 *    会卡在省电档里再也出不来——这是自适应采样最常见的坑。
 * 3. 档位切换带驻留期（DWELL_MS），避免 GPS 抖动导致定位会话被反复重建；
 *    但「从静止恢复」例外，必须立即响应，否则用户走出几十米才被记录。
 */
public final class TrackPolicy {

    /** 刚启动，还没拿到可信速度：短间隔快速定位 */
    public static final String WAIT = "wait";
    /** 静止：最省电，每分钟一次心跳 */
    public static final String STILL = "still";
    /** 徒步：默认档 */
    public static final String WALK = "walk";
    /** 快速移动（骑行 / 车载）：提高采样密度 */
    public static final String FAST = "fast";

    /** 速度达到该值视为快速移动，m/s */
    public static final double FAST_SPEED = 7.0;
    /** 速度达到该值视为移动中，m/s */
    public static final double MOVE_SPEED = 0.8;
    /** 连续静止多久后进入省电档，毫秒 */
    public static final long STILL_AFTER_MS = 90_000L;
    /** 档位切换最小驻留时间，毫秒 */
    public static final long DWELL_MS = 45_000L;
    /** 位移小于该值视为静止，米 */
    public static final double STILL_RADIUS_M = 25.0;

    private TrackPolicy() {
    }

    /** 定位更新间隔（毫秒），决定 GPS 占空比，是省电的主杠杆 */
    public static long minTime(String profile) {
        if (STILL.equals(profile)) return 60_000L;
        if (WAIT.equals(profile)) return 3_000L;
        if (FAST.equals(profile)) return 8_000L;
        return 20_000L;
    }

    /** 最小位移阈值（米）。刻意设小，保证静止时仍有回调来发现移动 */
    public static float minDistance(String profile) {
        if (STILL.equals(profile)) return 0f;
        if (WAIT.equals(profile)) return 0f;
        return 5f;
    }

    /**
     * 决定下一步用哪个档位。
     *
     * @param speed         当前速度 m/s，不可用时传 0
     * @param stillMs       已连续静止的时长 ms
     * @param sinceSwitchMs 距上次切换档位的时长 ms（首次传 Long.MAX_VALUE）
     * @param cur           当前档位，可为 null
     */
    public static String decide(double speed, long stillMs, long sinceSwitchMs, String cur) {
        if (speed < 0) speed = 0;

        // 从静止恢复：立即响应，不等驻留期
        if (STILL.equals(cur)) {
            if (speed >= MOVE_SPEED) return speed >= FAST_SPEED ? FAST : WALK;
            return STILL;
        }

        // 其余切换要过驻留期，避免抖动频繁重建定位会话
        if (cur != null && sinceSwitchMs < DWELL_MS) return cur;

        if (stillMs >= STILL_AFTER_MS) return STILL;
        if (speed >= FAST_SPEED) return FAST;
        return WALK;
    }

    /**
     * 是否把这次定位记为轨迹点。
     *
     * 静止档要求明显位移才记，否则每分钟一个心跳点会在原地堆出一长串重复坐标，
     * 既让轨迹文件膨胀，也会让「轨迹点数」这个指标失去意义。
     */
    public static boolean shouldAddPoint(String profile, double distFromLast, long dtMs) {
        if (STILL.equals(profile)) return distFromLast >= STILL_RADIUS_M;
        if (FAST.equals(profile)) return distFromLast >= 20.0 || dtMs >= 30_000L;
        return distFromLast >= 12.0 || (dtMs >= 45_000L && distFromLast >= 4.0);
    }

    /** 档位的中文说明，用于通知栏与网页层显示 */
    public static String label(String profile) {
        if (STILL.equals(profile)) return "省电 · 静止";
        if (WAIT.equals(profile)) return "定位中";
        if (FAST.equals(profile)) return "高精度 · 移动";
        return "标准 · 徒步";
    }
}
