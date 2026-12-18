package com.survival.fieldkit;

/**
 * TrackPolicy 的纯 JDK 单元测试（不需要 Android SDK 与模拟器）。
 *
 * 运行：
 *   javac -d /tmp/tpt android/src/com/fieldkit/app/TrackPolicy.java android/test/TrackPolicyTest.java
 *   java -cp /tmp/tpt com.survival.fieldkit.TrackPolicyTest
 */
public final class TrackPolicyTest {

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

    private static void eq(String name, Object expected, Object actual) {
        check(name, expected.equals(actual), "期望 " + expected + "，实际 " + actual);
    }

    public static void main(String[] args) {
        System.out.println("== 省电杠杆：定位间隔 ==");
        long tStill = TrackPolicy.minTime(TrackPolicy.STILL);
        long tWalk = TrackPolicy.minTime(TrackPolicy.WALK);
        long tFast = TrackPolicy.minTime(TrackPolicy.FAST);
        check("静止间隔 > 徒步间隔", tStill > tWalk, tStill + "ms vs " + tWalk + "ms");
        check("徒步间隔 > 快速间隔", tWalk > tFast, tWalk + "ms vs " + tFast + "ms");
        check("静止档相比原来每秒采样省电 60 倍", tStill == 60_000L, tStill + "ms");

        System.out.println("== 关键陷阱：静止档必须保留心跳回调 ==");
        eq("静止档 minDistance 为 0（否则卡死出不来）",
                (Object) 0f, (Object) TrackPolicy.minDistance(TrackPolicy.STILL));
        eq("定位中 minDistance 为 0", (Object) 0f, (Object) TrackPolicy.minDistance(TrackPolicy.WAIT));

        System.out.println("== 档位决策 ==");
        eq("刚启动无速度 → 徒步", TrackPolicy.WALK,
                TrackPolicy.decide(0, 0, Long.MAX_VALUE, null));
        eq("静止 90 秒 → 省电", TrackPolicy.STILL,
                TrackPolicy.decide(0, 90_000L, 100_000L, TrackPolicy.WALK));
        eq("静止 89 秒 → 还不进省电", TrackPolicy.WALK,
                TrackPolicy.decide(0, 89_000L, 100_000L, TrackPolicy.WALK));
        eq("速度 8 m/s → 快速", TrackPolicy.FAST,
                TrackPolicy.decide(8.0, 0, 100_000L, TrackPolicy.WALK));
        eq("速度 6.9 m/s → 徒步", TrackPolicy.WALK,
                TrackPolicy.decide(6.9, 0, 100_000L, TrackPolicy.WALK));

        System.out.println("== 滞回：驻留期内不切换 ==");
        eq("驻留期内（10s）保持当前档位", TrackPolicy.WALK,
                TrackPolicy.decide(0, 120_000L, 10_000L, TrackPolicy.WALK));
        eq("驻留期满（45s）才允许切到省电", TrackPolicy.STILL,
                TrackPolicy.decide(0, 120_000L, 45_000L, TrackPolicy.WALK));

        System.out.println("== 从静止恢复必须立即响应 ==");
        eq("省电档检测到 1 m/s → 立刻回徒步（不等驻留）", TrackPolicy.WALK,
                TrackPolicy.decide(1.0, 0, 1_000L, TrackPolicy.STILL));
        eq("省电档检测到 9 m/s → 立刻进快速", TrackPolicy.FAST,
                TrackPolicy.decide(9.0, 0, 1_000L, TrackPolicy.STILL));
        eq("省电档仍静止 → 保持省电", TrackPolicy.STILL,
                TrackPolicy.decide(0, 200_000L, 60_000L, TrackPolicy.STILL));

        System.out.println("== 记点条件 ==");
        check("省电档 20m 位移不记点", !TrackPolicy.shouldAddPoint(TrackPolicy.STILL, 20.0, 60_000L),
                "20m < 25m");
        check("省电档 30m 位移记点", TrackPolicy.shouldAddPoint(TrackPolicy.STILL, 30.0, 60_000L), "30m ≥ 25m");
        check("省电档仅时间流逝不记点（防重复点堆积）",
                !TrackPolicy.shouldAddPoint(TrackPolicy.STILL, 2.0, 600_000L), "位移 2m");
        check("徒步 13m 记点", TrackPolicy.shouldAddPoint(TrackPolicy.WALK, 13.0, 20_000L), "13m ≥ 12m");
        check("徒步 5m 不记点", !TrackPolicy.shouldAddPoint(TrackPolicy.WALK, 5.0, 20_000L), "5m < 12m");
        check("徒步 90 秒 + 5m 记点（兜底心跳）",
                TrackPolicy.shouldAddPoint(TrackPolicy.WALK, 5.0, 90_000L), "超时且位移达标");
        check("快速档 25m 记点", TrackPolicy.shouldAddPoint(TrackPolicy.FAST, 25.0, 8_000L), "25m ≥ 20m");

        System.out.println("== 档位文案 ==");
        eq("省电文案", "省电 · 静止", TrackPolicy.label(TrackPolicy.STILL));
        eq("徒步文案", "标准 · 徒步", TrackPolicy.label(TrackPolicy.WALK));

        System.out.println();
        System.out.println("通过 " + pass + " 项，失败 " + fail + " 项");
        if (fail > 0) System.exit(1);
    }
}
