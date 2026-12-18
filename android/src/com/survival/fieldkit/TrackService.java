package com.survival.fieldkit;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.util.Log;

import java.io.BufferedReader;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStreamReader;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * 后台轨迹服务。
 *
 * 为什么必须是一个前台服务：
 * 安卓从 8.0 起限制后台应用的定位频率，屏幕一锁，Activity 里的 watchPosition 就会被降频甚至掐断。
 * 只有带 location 类型的 foreground service 才能在锁屏后继续拿到 GPS，代价是必须常驻一条通知。
 * 这条通知正好用来在锁屏上显示坐标——这就是「锁屏看坐标」的实现方式。
 *
 * 轨迹点是唯一真相：写在本服务的文件里，网页层通过桥按需拉取，
 * 这样即使 WebView 被系统回收，轨迹也不会丢。
 */
public class TrackService extends Service implements LocationListener {

    private static final String TAG = "FieldKitTrack";
    static final String ACTION_START = "com.survival.fieldkit.track.START";
    static final String ACTION_STOP = "com.survival.fieldkit.track.STOP";
    static final String EXTRA_RECORD = "record";

    private static final String CHANNEL_ID = "fieldkit_track";
    private static final int NOTIF_ID = 4211;
    private static final String FILE = "track.dat";
    private static final String PREF = "fieldkit_track";

    /** 同进程内的单例，供 MainActivity 的桥同步读取 */
    private static TrackService live;

    private final List<double[]> pts = new ArrayList<>();
    private final Object lock = new Object();

    private LocationManager lm;
    private boolean recording = true;
    private boolean started = false;
    private long session = 0L;
    private double dist = 0.0;
    private double maxAlt = Double.NaN;

    private Location lastFix;
    private long lastFixT = 0L;
    private long lastAddT = 0L;
    private long lastSaveT = 0L;
    private long lastNotifT = 0L;
    private String lastNotifText = "";

    /* 低功耗采样状态：档位由 TrackPolicy 决定，见该类的注释 */
    private String profile = TrackPolicy.WAIT;
    private long profileSince = 0L;
    private long stillMs = 0L;
    private long lastEvalT = 0L;

    public static TrackService get() {
        return live;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        live = this;
        createChannel();
        loadHeader();
        loadPoints();
        lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopTracking();
            return START_NOT_STICKY;
        }

        if (intent != null) {
            recording = intent.getBooleanExtra(EXTRA_RECORD, true);
        }

        // 必须在 5 秒内进入前台，否则系统会抛 ANR 级别的异常
        startForegroundCompat(buildNotification());

        if (!started) {
            started = true;
            if (session == 0L) {
                session = System.currentTimeMillis();
                saveHeader();
            }
            startLocation();
        }

        return START_STICKY;
    }

    private void startForegroundCompat(Notification n) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        } else {
            startForeground(NOTIF_ID, n);
        }
    }

    private void startLocation() {
        if (lm == null) return;
        profile = TrackPolicy.WAIT;
        profileSince = System.currentTimeMillis();
        requestUpdates();
        try {
            Location l = lm.getLastKnownLocation(LocationManager.GPS_PROVIDER);
            if (l == null) l = lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER);
            if (l != null) onLocationChanged(l);
        } catch (SecurityException e) {
            Log.w(TAG, "没有定位权限", e);
            notifyText("未获得定位权限，无法记录");
        } catch (Exception e) {
            Log.w(TAG, "读取上次位置失败", e);
        }
    }

    /**
     * 按当前档位重新注册定位请求。间隔（minTime）直接决定 GPS 芯片占空比，
     * 是省电的主要杠杆；距离阈值刻意设小，保证静止时仍有心跳回调。
     */
    private void requestUpdates() {
        if (lm == null) return;
        try {
            lm.removeUpdates(this);
            long mt = TrackPolicy.minTime(profile);
            float md = TrackPolicy.minDistance(profile);
            if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, mt, md, this);
            }
            if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                // 基站定位本身省电，但静止时也无需频繁唤醒
                lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER,
                        Math.max(mt, 15_000L), Math.max(md, 10f), this);
            }
        } catch (SecurityException e) {
            Log.w(TAG, "没有定位权限", e);
            notifyText("未获得定位权限，无法记录");
        } catch (Exception e) {
            Log.w(TAG, "注册定位失败", e);
        }
    }

    private void switchProfile(String next, long now) {
        if (next.equals(profile)) return;
        Log.i(TAG, "采样档位 " + profile + " -> " + next
                + "（间隔 " + TrackPolicy.minTime(next) + "ms）");
        profile = next;
        profileSince = now;
        requestUpdates();
        updateNotification(lastFix, lastFix != null && lastFix.hasAccuracy() ? lastFix.getAccuracy() : 999, now);
    }

    private void stopTracking() {
        try {
            if (lm != null) lm.removeUpdates(this);
        } catch (Exception ignored) {
        }
        started = false;
        savePoints();
        saveHeader();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
        live = null;
        stopSelf();
    }

    /* ---------------- 定位回调 ---------------- */

    @Override
    public void onLocationChanged(Location loc) {
        if (loc == null) return;

        double acc = loc.hasAccuracy() ? loc.getAccuracy() : 999.0;
        long now = loc.getTime() > 0 ? loc.getTime() : System.currentTimeMillis();

        // 太差的点只用来更新通知，既不进轨迹也不参与档位判断
        boolean usable = acc <= 100.0;

        if (usable) {
            boolean first = (lastFix == null);
            double d = first ? 0.0 : lastFix.distanceTo(loc);
            // 间隔基于「上次定位时间」，不是「上次记点时间」——否则静止久了 dt 会虚高，
            // 让瞬移过滤和速度推算全部失真
            long dt = (first || lastFixT == 0) ? 0L : Math.max(1L, now - lastFixT);

            double speed = loc.hasSpeed() ? loc.getSpeed() : (dt > 0 ? d * 1000.0 / dt : 0.0);

            // 连续静止时长：位移小且速度慢才算，慢走不该被当成静止
            if (!first && d < TrackPolicy.STILL_RADIUS_M && speed < TrackPolicy.MOVE_SPEED) {
                stillMs += dt;
            } else {
                stillMs = 0;
            }

            evaluateProfile(speed, now);

            boolean add = first || TrackPolicy.shouldAddPoint(profile, d, dt);
            // 排除瞬移。只在间隔足够长时才算速度上限，否则 GPS 抖动会被误判成瞬移
            if (add && !first && dt >= 3_000L && d * 1000.0 / dt > 30.0) {
                add = false;
            }

            if (add) {
                if (!first) dist += d;
                double alt = loc.hasAltitude() ? loc.getAltitude() : Double.NaN;
                if (!Double.isNaN(alt) && (Double.isNaN(maxAlt) || alt > maxAlt)) maxAlt = alt;

                synchronized (lock) {
                    pts.add(new double[]{loc.getLatitude(), loc.getLongitude(), alt, (double) now});
                    if (pts.size() > 4000) pts.remove(0);
                }
                lastAddT = now;
                maybeSave();
            }

            lastFix = loc;
            lastFixT = now;
        }

        updateNotification(loc, acc, now);
    }

    /** 评估采样档位。节流到 15 秒一次，避免频繁重建定位会话本身成为耗电源 */
    private void evaluateProfile(double speed, long now) {
        if (now - lastEvalT < 15_000L) return;
        lastEvalT = now;

        // 刚启动：拿到首个可用定位后立即定档，不必等驻留期
        if (TrackPolicy.WAIT.equals(profile)) {
            switchProfile(speed >= TrackPolicy.FAST_SPEED ? TrackPolicy.FAST : TrackPolicy.WALK, now);
            return;
        }
        String next = TrackPolicy.decide(speed, stillMs, now - profileSince, profile);
        if (!next.equals(profile)) switchProfile(next, now);
    }

    @Override
    public void onStatusChanged(String provider, int status, Bundle extras) {
    }

    @Override
    public void onProviderEnabled(String provider) {
        notifyText("定位已开启，正在等待信号");
    }

    @Override
    public void onProviderDisabled(String provider) {
        notifyText("定位已被关闭，请打开系统定位");
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        try {
            if (lm != null) lm.removeUpdates(this);
        } catch (Exception ignored) {
        }
        savePoints();
        saveHeader();
        if (live == this) live = null;
        super.onDestroy();
    }

    /* ---------------- 通知（锁屏也能看到坐标） ---------------- */

    private void createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID, "轨迹记录与坐标", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("后台记录轨迹时在通知栏和锁屏显示实时坐标");
        ch.setShowBadge(false);
        ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        ch.enableVibration(false);
        ch.setSound(null, null);
        nm.createNotificationChannel(ch);
    }

    private PendingIntent openIntent() {
        Intent i = new Intent(this, MainActivity.class);
        i.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
        int f = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                : PendingIntent.FLAG_UPDATE_CURRENT;
        return PendingIntent.getActivity(this, 0, i, f);
    }

    private PendingIntent stopIntent() {
        Intent i = new Intent(this, TrackService.class);
        i.setAction(ACTION_STOP);
        int f = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                : PendingIntent.FLAG_UPDATE_CURRENT;
        return PendingIntent.getService(this, 1, i, f);
    }

    private Notification buildNotification() {
        String text = lastNotifText.isEmpty() ? "正在等待 GPS 信号…" : lastNotifText;

        Notification.Builder b = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);

        b.setSmallIcon(R.drawable.ic_stat)
                .setContentTitle(recording ? "正在记录轨迹" : "锁屏显示坐标")
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(true)
                .setWhen(System.currentTimeMillis())
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setCategory(Notification.CATEGORY_SERVICE)
                .setContentIntent(openIntent())
                .addAction(new Notification.Action.Builder(
                        android.R.drawable.ic_menu_close_clear_cancel, "停止", stopIntent()).build());

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            b.setPriority(Notification.PRIORITY_LOW);
        }
        return b.build();
    }

    private void notifyText(String text) {
        lastNotifText = text;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.notify(NOTIF_ID, buildNotification());
    }

    private void updateNotification(Location loc, double acc, long now) {
        // 2 秒一次就够，避免通知栏刷得过频
        if (now - lastNotifT < 2000L) return;
        lastNotifT = now;

        String coord = fmtCoord(loc.getLatitude(), loc.getLongitude());
        StringBuilder sb = new StringBuilder(coord);
        if (acc > 30) sb.append("  ±").append(Math.round(acc)).append("m");
        if (recording) {
            int n;
            synchronized (lock) {
                n = pts.size();
            }
            sb.append("  ·  ").append(n).append(" 点  ").append(fmtDist(dist));
        }
        // 采样档位：让用户在锁屏上就能看出当前是否处于省电状态
        sb.append("  ·  ").append(TrackPolicy.label(profile));

        lastNotifText = sb.toString();
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.notify(NOTIF_ID, buildNotification());
    }

    private static String fmtDist(double m) {
        if (m < 1000) return Math.round(m) + " m";
        return String.format(Locale.US, "%.2f km", m / 1000.0);
    }

    /** 度分格式，和网页层显示保持一致 */
    static String fmtCoord(double lat, double lon) {
        return fmtOne(lat, 'N', 'S') + " " + fmtOne(lon, 'E', 'W');
    }

    private static String fmtOne(double v, char pos, char neg) {
        double a = Math.abs(v);
        int deg = (int) Math.floor(a);
        double min = (a - deg) * 60.0;
        return String.format(Locale.US, "%c%d°%05.2f′", v >= 0 ? pos : neg, deg, min);
    }

    /* ---------------- 数据持久化 ---------------- */
    /* 读写成静态方法：服务没在跑的时候桥也要能把上次的轨迹读出来，
       否则用户重开 App 会以为轨迹丢了。 */

    private void maybeSave() {
        long now = System.currentTimeMillis();
        if (now - lastSaveT < 10000L) return;
        lastSaveT = now;
        savePoints();
        saveHeader();
    }

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREF, Context.MODE_PRIVATE);
    }

    private void loadHeader() {
        SharedPreferences p = prefs(this);
        session = p.getLong("session", 0L);
        dist = p.getFloat("dist", 0f);
        float ma = p.getFloat("maxAlt", Float.NaN);
        maxAlt = Double.isNaN(ma) ? Double.NaN : ma;
    }

    private void saveHeader() {
        prefs(this).edit()
                .putLong("session", session)
                .putFloat("dist", (float) dist)
                .putFloat("maxAlt", Double.isNaN(maxAlt) ? Float.NaN : (float) maxAlt)
                .apply();
    }

    static List<double[]> readPoints(Context c) {
        List<double[]> out = new ArrayList<>();
        try (FileInputStream fis = c.openFileInput(FILE);
             BufferedReader r = new BufferedReader(new InputStreamReader(fis, "UTF-8"))) {
            String line;
            while ((line = r.readLine()) != null) {
                String[] p = line.split(",");
                if (p.length < 4) continue;
                double alt = p[2].isEmpty() ? Double.NaN : Double.parseDouble(p[2]);
                out.add(new double[]{
                        Double.parseDouble(p[0]),
                        Double.parseDouble(p[1]),
                        alt,
                        Double.parseDouble(p[3])
                });
            }
        } catch (Exception e) {
            // 首次运行没有文件，正常
        }
        return out;
    }

    static void writePoints(Context c, List<double[]> list) {
        StringBuilder sb = new StringBuilder();
        for (double[] p : list) {
            sb.append(String.format(Locale.US, "%.6f", p[0])).append(',')
              .append(String.format(Locale.US, "%.6f", p[1])).append(',')
              .append(Double.isNaN(p[2]) ? "" : String.format(Locale.US, "%.1f", p[2])).append(',')
              .append((long) p[3]).append('\n');
        }
        try (FileOutputStream fos = c.openFileOutput(FILE, Context.MODE_PRIVATE)) {
            fos.write(sb.toString().getBytes("UTF-8"));
        } catch (Exception e) {
            Log.w(TAG, "保存轨迹失败", e);
        }
        peekCache = null;
    }

    private void loadPoints() {
        List<double[]> disk = readPoints(this);
        synchronized (lock) {
            pts.clear();
            pts.addAll(disk);
        }
    }

    private void savePoints() {
        List<double[]> copy;
        synchronized (lock) {
            copy = new ArrayList<>(pts);
        }
        writePoints(this, copy);
    }

    /* ---------------- 服务没在跑时的只读视图 ---------------- */

    private static List<double[]> peekCache;
    private static long peekT = 0L;

    static List<double[]> peekPoints(Context c) {
        long now = System.currentTimeMillis();
        if (peekCache == null || now - peekT > 3000L) {
            peekCache = readPoints(c);
            peekT = now;
        }
        return peekCache;
    }

    public static String peekStateJson(Context c) {
        List<double[]> list = peekPoints(c);
        SharedPreferences p = prefs(c);
        float ma = p.getFloat("maxAlt", Float.NaN);
        return "{" +
                "\"tracking\":false,\"service\":false,\"recording\":false," +
                "\"profile\":\"off\",\"profileLabel\":\"未在记录\"," +
                "\"session\":" + p.getLong("session", 0L) + "," +
                "\"count\":" + list.size() + "," +
                "\"dist\":" + String.format(Locale.US, "%.1f", (double) p.getFloat("dist", 0f)) + "," +
                "\"maxAlt\":" + (Float.isNaN(ma) ? "null" : String.format(Locale.US, "%.1f", (double) ma)) + "," +
                "\"lat\":null,\"lon\":null,\"alt\":null,\"acc\":null,\"t\":0}";
    }

    public static String peekSinceJson(Context c, int from) {
        return pointsJson(peekPoints(c), from);
    }

    public static void clearStatic(Context c) {
        writePoints(c, new ArrayList<double[]>());
        prefs(c).edit()
                .putLong("session", System.currentTimeMillis())
                .putFloat("dist", 0f)
                .putFloat("maxAlt", Float.NaN)
                .apply();
        peekCache = null;
    }

    /* ---------------- 给网页层读的接口 ---------------- */

    public String stateJson() {
        double lat = Double.NaN, lon = Double.NaN, alt = Double.NaN, acc = Double.NaN;
        long t = 0L;
        if (lastFix != null) {
            lat = lastFix.getLatitude();
            lon = lastFix.getLongitude();
            alt = lastFix.hasAltitude() ? lastFix.getAltitude() : Double.NaN;
            acc = lastFix.hasAccuracy() ? lastFix.getAccuracy() : Double.NaN;
            t = lastFix.getTime();
        }
        int n;
        synchronized (lock) {
            n = pts.size();
        }
        return "{" +
                "\"tracking\":" + (started && recording) + "," +
                "\"service\":" + started + "," +
                "\"recording\":" + recording + "," +
                "\"profile\":\"" + profile + "\"," +
                "\"profileLabel\":\"" + TrackPolicy.label(profile) + "\"," +
                "\"session\":" + session + "," +
                "\"count\":" + n + "," +
                "\"dist\":" + String.format(Locale.US, "%.1f", dist) + "," +
                "\"maxAlt\":" + (Double.isNaN(maxAlt) ? "null" : String.format(Locale.US, "%.1f", maxAlt)) + "," +
                "\"lat\":" + numOrNull(lat) + "," +
                "\"lon\":" + numOrNull(lon) + "," +
                "\"alt\":" + numOrNull(alt) + "," +
                "\"acc\":" + numOrNull(acc) + "," +
                "\"t\":" + t +
                "}";
    }

    private static String numOrNull(double v) {
        return Double.isNaN(v) ? "null" : String.format(Locale.US, "%.6f", v);
    }

    /** 返回第 from 个点之后的所有点，[[lat,lon,alt,t],...] */
    static String pointsJson(List<double[]> list, int from) {
        StringBuilder sb = new StringBuilder("[");
        int start = Math.max(0, from);
        for (int i = start; i < list.size(); i++) {
            double[] p = list.get(i);
            if (sb.length() > 1) sb.append(',');
            sb.append('[')
              .append(String.format(Locale.US, "%.6f", p[0])).append(',')
              .append(String.format(Locale.US, "%.6f", p[1])).append(',')
              .append(Double.isNaN(p[2]) ? "null" : String.format(Locale.US, "%.1f", p[2])).append(',')
              .append((long) p[3]).append(']');
        }
        return sb.append(']').toString();
    }

    public String jsonSince(int from) {
        List<double[]> copy;
        synchronized (lock) {
            copy = new ArrayList<>(pts);
        }
        return pointsJson(copy, from);
    }

    public void clearAll() {
        synchronized (lock) {
            pts.clear();
        }
        dist = 0.0;
        maxAlt = Double.NaN;
        lastFix = null;
        lastFixT = 0L;
        stillMs = 0L;
        lastEvalT = 0L;
        session = System.currentTimeMillis();
        savePoints();
        saveHeader();
        notifyText("轨迹已清空");
    }

    /** 网页层改「只显示坐标 / 记录轨迹」的开关 */
    public void setRecording(boolean rec) {
        recording = rec;
        notifyText(rec ? "已切换到轨迹记录" : "只显示坐标，不记录轨迹");
    }
}
