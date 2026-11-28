package com.fieldkit.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.MediaStore;
import android.util.Log;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.io.InputStream;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * 荒野手册 FieldKit — 原生外壳。
 *
 * 页面资源放在 assets/www 下，但不用 file:// 加载：
 * 而是拦截虚拟域名 https://appassets.local/*，把 assets 里的文件当成本地 https 资源返回。
 * 这样页面处于「安全上下文」，navigator.geolocation 与设备方向传感器才能正常工作。
 */
public class MainActivity extends Activity {

    private static final String TAG = "FieldKit";
    private static final String HOST = "appassets.local";
    private static final String START_URL = "https://" + HOST + "/index.html";

    private static final int REQ_LOCATION = 1001;
    private static final int REQ_CAMERA = 1003;
    private static final int REQ_NOTIF = 1004;

    private WebView web;
    private long lastBackPress = 0L;

    private CameraManager camMgr;
    private String torchId;
    private boolean torchOn = false;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFF0A0E0C);

        web = new WebView(this);
        web.setBackgroundColor(0xFF0A0E0C);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        root.addView(web, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setGeolocationEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setTextZoom(100);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            s.setSafeBrowsingEnabled(false);
        }
        s.setUserAgentString(s.getUserAgentString() + " FieldKitApp/2.0");

        web.addJavascriptInterface(new Bridge(), "AndroidBridge");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (u != null && HOST.equals(u.getHost())) {
                    String p = u.getPath();
                    // /tile/{pack}/{z}/{x}/{y}.png —— 从 MBTiles 里取，不走 assets
                    if (p != null && p.startsWith("/tile/")) {
                        return serveTile(p);
                    }
                    return serveAsset(p);
                }
                return null;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    Log.e(TAG, "主文档加载失败: " + error.getDescription());
                    Toast.makeText(MainActivity.this, "页面加载失败，请重装应用", Toast.LENGTH_LONG).show();
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                // 自检：核心脚本没跑起来时给出提示，避免"白屏不知道为什么"
                view.evaluateJavascript(
                        "(function(){var c=document.getElementById('clock');" +
                        "return !!c && c.textContent.indexOf(':')>0;})()",
                        value -> {
                            if (!"true".equals(value)) {
                                Log.e(TAG, "页面自检未通过: " + value);
                            }
                        });
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onGeolocationPermissionsShowPrompt(String origin,
                                                           GeolocationPermissions.Callback callback) {
                // 本地应用内的页面，直接授权
                callback.invoke(origin, true, false);
            }
        });

        requestLocationPermission();
        requestNotificationPermission();
        TileDownloader.get().init(getApplicationContext());
        // 瓦片服务要跟下载器指向同一个目录，否则下完立刻就用不了
        TileServer.init(TileDownloader.get().dir());
        web.loadUrl(START_URL);
    }

    /**
     * /tile/{pack}/{z}/{x}/{y}.png
     *
     * <p>跑在 WebView 的 IO 线程，读 SQLite 不占 UI 线程。找不到瓦片就回 404——
     * 前端把 404 和「还在加载」分开处理：404 说明这块区域没下过，可以干脆不画，
     * 而不是一直等一个永远不来的响应。
     */
    private WebResourceResponse serveTile(String path) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "max-age=86400");
        headers.put("Access-Control-Allow-Origin", "*");

        String[] seg = path.split("/");
        // ["", "tile", pack, z, x, "y.png"]
        if (seg.length != 6) return tileNotFound(headers);

        String pack = seg[2];
        String ys = seg[5];
        int dot = ys.indexOf('.');
        if (dot > 0) ys = ys.substring(0, dot);

        int z, x, y;
        try {
            z = Integer.parseInt(seg[3]);
            x = Integer.parseInt(seg[4]);
            y = Integer.parseInt(ys);
        } catch (NumberFormatException e) {
            return tileNotFound(headers);
        }

        byte[] data;
        try {
            data = TileServer.tile(pack, z, x, y);
        } catch (Throwable t) {
            Log.w(TAG, "读瓦片失败 " + pack + "/" + z + "/" + x + "/" + y + ": " + t);
            return tileNotFound(headers);
        }
        if (data == null || data.length == 0) return tileNotFound(headers);

        // 按包自带的 metadata 决定 MIME：矢量必须是 x-protobuf
        String mime = TileServer.mimeOf(pack);
        WebResourceResponse r = new WebResourceResponse(mime, null,
                new java.io.ByteArrayInputStream(data));
        r.setResponseHeaders(headers);
        // 明确告诉 WebView 长度，省掉一次 chunked 判定的开销
        r.setStatusCodeAndReasonPhrase(200, "OK");
        return r;
    }

    private static WebResourceResponse tileNotFound(Map<String, String> headers) {
        WebResourceResponse r = new WebResourceResponse("text/plain", "utf-8", 404, "Not Found",
                headers, null);
        return r;
    }

    /** 把 assets/www 下的文件映射成虚拟域名下的资源 */
    private WebResourceResponse serveAsset(String path) {
        if (path == null || path.isEmpty() || "/".equals(path)) {
            path = "/index.html";
        }
        String assetPath = "www" + path;

        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        headers.put("Access-Control-Allow-Origin", "*");

        try {
            InputStream is = getAssets().open(assetPath);
            String mime = mimeOf(assetPath);
            // 文本资源按 utf-8 解，二进制资源（png 等）必须传 null，否则可能解码失败
            boolean textual = mime.startsWith("text/")
                    || mime.contains("json")
                    || mime.contains("javascript")
                    || mime.contains("svg");
            WebResourceResponse r = new WebResourceResponse(mime, textual ? "utf-8" : null, is);
            r.setResponseHeaders(headers);
            return r;
        } catch (Exception e) {
            Log.w(TAG, "缺少资源: " + assetPath);
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found",
                    headers, null);
        }
    }

    private static String mimeOf(String p) {
        if (p.endsWith(".html") || p.endsWith(".htm")) return "text/html";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".js")) return "application/javascript";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".webmanifest")) return "application/manifest+json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".webp")) return "image/webp";
        return "application/octet-stream";
    }

    /* ---------------- 权限 ---------------- */

    private void requestLocationPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)
                    != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{
                        Manifest.permission.ACCESS_FINE_LOCATION,
                        Manifest.permission.ACCESS_COARSE_LOCATION
                }, REQ_LOCATION);
            }
        }
    }

    private void requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIF);
            }
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;

        if (requestCode == REQ_LOCATION) {
            if (!granted) {
                Toast.makeText(this, "未授予定位权限，坐标与返程导航将不可用", Toast.LENGTH_LONG).show();
            }
        } else if (requestCode == REQ_CAMERA) {
            if (granted && web != null) {
                web.evaluateJavascript("window.__torchPermGranted&&window.__torchPermGranted()", null);
            } else if (!granted) {
                Toast.makeText(this, "未授予相机权限，无法点亮闪光灯", Toast.LENGTH_SHORT).show();
            }
        } else if (requestCode == REQ_NOTIF) {
            if (!granted) {
                Toast.makeText(this, "未开启通知权限，锁屏将看不到坐标", Toast.LENGTH_LONG).show();
            }
        }
    }

    /* ---------------- 闪光灯 ---------------- */

    private CameraManager cam() {
        if (camMgr == null) {
            camMgr = (CameraManager) getSystemService(Context.CAMERA_SERVICE);
        }
        return camMgr;
    }

    /** 找带闪光灯的摄像头 id，找不到返回 null */
    private String findTorch() {
        if (torchId != null) return torchId;
        CameraManager cm = cam();
        if (cm == null) return null;
        try {
            for (String id : cm.getCameraIdList()) {
                Boolean flash = cm.getCameraCharacteristics(id)
                        .get(CameraCharacteristics.FLASH_INFO_AVAILABLE);
                if (flash != null && flash
                        && cm.getCameraCharacteristics(id)
                        .get(CameraCharacteristics.LENS_FACING) == CameraCharacteristics.LENS_FACING_BACK) {
                    torchId = id;
                    return id;
                }
            }
            // 没有后置就在所有摄像头里再找一个
            for (String id : cm.getCameraIdList()) {
                Boolean flash = cm.getCameraCharacteristics(id)
                        .get(CameraCharacteristics.FLASH_INFO_AVAILABLE);
                if (flash != null && flash) {
                    torchId = id;
                    return id;
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "查询闪光灯失败", e);
        }
        return null;
    }

    private void setTorch(boolean on) {
        String id = findTorch();
        if (id == null) return;
        try {
            cam().setTorchMode(id, on);
            torchOn = on;
        } catch (Exception e) {
            Log.w(TAG, "闪光灯操作失败", e);
        }
    }

    /* ---------------- 导出 GPX ---------------- */

    /**
     * WebView 里 a[download] + blob 是不会触发下载的（没有 DownloadListener 就静默失败），
     * 所以导出必须走原生：API 29+ 直接写进公共「下载」目录，更老的版本写应用专属目录。
     */
    private String saveGpx(String name, String content) {
        byte[] data;
        try {
            data = content.getBytes("UTF-8");
        } catch (Exception e) {
            return "编码失败";
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            Uri uri = null;
            try {
                ContentValues v = new ContentValues();
                v.put(MediaStore.Downloads.DISPLAY_NAME, name);
                v.put(MediaStore.Downloads.MIME_TYPE, "application/gpx+xml");
                v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                v.put(MediaStore.Downloads.IS_PENDING, 1);

                uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (uri == null) return "无法创建文件";

                try (OutputStream os = getContentResolver().openOutputStream(uri)) {
                    if (os == null) return "无法写入文件";
                    os.write(data);
                }
                v.clear();
                v.put(MediaStore.Downloads.IS_PENDING, 0);
                getContentResolver().update(uri, v, null, null);
                return "已保存到「下载」文件夹：" + name;
            } catch (Exception e) {
                Log.w(TAG, "导出失败", e);
                return "导出失败：" + e.getClass().getSimpleName();
            }
        }

        try {
            java.io.File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (dir == null) dir = getFilesDir();
            java.io.File f = new java.io.File(dir, name);
            try (java.io.FileOutputStream fos = new java.io.FileOutputStream(f)) {
                fos.write(data);
            }
            return "已保存到：" + f.getAbsolutePath();
        } catch (Exception e) {
            return "导出失败：" + e.getClass().getSimpleName();
        }
    }

    /* ---------------- 打开地图 ---------------- */

    private void launch(Intent i) {
        runOnUiThread(() -> {
            try {
                startActivity(i);
            } catch (ActivityNotFoundException e) {
                Toast.makeText(this, "没有可打开地图的应用", Toast.LENGTH_SHORT).show();
            } catch (Exception e) {
                Log.w(TAG, "打开地图失败", e);
            }
        });
    }

    /**
     * 依次尝试：高德 App 深链 → 系统 geo: → 高德网页。
     * 不依赖高德 SDK 和 Key，装了高德就用高德，没装就交给系统或浏览器。
     */
    private String openMap(double lat, double lon, String name) {
        String enc = Uri.encode(name == null ? "目标点" : name);
        String coord = String.format(java.util.Locale.US, "%.6f,%.6f", lat, lon);

        Intent amap = new Intent(Intent.ACTION_VIEW, Uri.parse(
                "androidamap://viewMap?sourceApplication=FieldKit&poiname=" + enc +
                        "&lat=" + lat + "&lon=" + lon + "&dev=0"));
        amap.setPackage("com.autonavi.minimap");
        if (amap.resolveActivity(getPackageManager()) != null) {
            amap.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            launch(amap);
            return "amap";
        }

        Intent geo = new Intent(Intent.ACTION_VIEW, Uri.parse(
                "geo:" + coord + "?q=" + coord + "(" + enc + ")"));
        if (geo.resolveActivity(getPackageManager()) != null) {
            launch(geo);
            return "geo";
        }

        Intent web = new Intent(Intent.ACTION_VIEW, Uri.parse(
                "https://uri.amap.com/marker?position=" + lon + "," + lat +
                        "&name=" + enc + "&src=fieldkit&coordinate=gaode&callnative=1"));
        launch(web);
        return "web";
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            if (web != null && web.canGoBack()) {
                web.goBack();
                return true;
            }
            long now = System.currentTimeMillis();
            if (now - lastBackPress < 2000) {
                finish();
                return true;
            }
            lastBackPress = now;
            Toast.makeText(this, "再按一次退出（后台记录会继续）", Toast.LENGTH_SHORT).show();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (web != null) web.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) {
            web.onResume();
            // 回到前台时让网页补上锁屏期间原生服务记下的轨迹
            web.evaluateJavascript("window.__nativeResume&&window.__nativeResume()", null);
        }
    }

    @Override
    protected void onDestroy() {
        if (torchOn) setTorch(false);
        if (web != null) {
            web.removeJavascriptInterface("AndroidBridge");
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    /** 暴露给网页的原生能力 */
    private class Bridge {

        @JavascriptInterface
        public void vibrate(int ms) {
            try {
                Vibrator v = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
                if (v == null || !v.hasVibrator()) return;
                int dur = Math.max(10, Math.min(ms, 2000));
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    v.vibrate(VibrationEffect.createOneShot(dur, VibrationEffect.DEFAULT_AMPLITUDE));
                } else {
                    v.vibrate(dur);
                }
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public void toast(String msg) {
            runOnUiThread(() -> Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show());
        }

        @JavascriptInterface
        public String platform() {
            return "android";
        }

        @JavascriptInterface
        public String version() {
            return "2.0";
        }

        /* ---- 闪光灯 ---- */

        @JavascriptInterface
        public boolean hasFlash() {
            return findTorch() != null;
        }

        @JavascriptInterface
        public String torchOn() {
            if (findTorch() == null) return "noflash";
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                    && checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                runOnUiThread(() -> requestPermissions(
                        new String[]{Manifest.permission.CAMERA}, REQ_CAMERA));
                return "perm";
            }
            try {
                cam().setTorchMode(torchId, true);
                torchOn = true;
                return "ok";
            } catch (Exception e) {
                Log.w(TAG, "点亮闪光灯失败", e);
                return "err:" + e.getClass().getSimpleName();
            }
        }

        @JavascriptInterface
        public void torchOff() {
            if (!torchOn) return;
            setTorch(false);
        }

        @JavascriptInterface
        public boolean torchState() {
            return torchOn;
        }

        /* ---- 屏幕常亮 ---- */

        @JavascriptInterface
        public void keepScreenOn(final boolean on) {
            runOnUiThread(() -> {
                if (on) {
                    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                } else {
                    getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
            });
        }

        /* ---- 后台轨迹 ---- */

        @JavascriptInterface
        public String beginTrack(boolean record) {
            try {
                Intent i = new Intent(MainActivity.this, TrackService.class);
                i.setAction(TrackService.ACTION_START);
                i.putExtra(TrackService.EXTRA_RECORD, record);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    startForegroundService(i);
                } else {
                    startService(i);
                }
                return "ok";
            } catch (Exception e) {
                Log.w(TAG, "启动轨迹服务失败", e);
                return "err:" + e.getClass().getSimpleName();
            }
        }

        @JavascriptInterface
        public void endTrack() {
            try {
                Intent i = new Intent(MainActivity.this, TrackService.class);
                i.setAction(TrackService.ACTION_STOP);
                startService(i);
            } catch (Exception e) {
                Log.w(TAG, "停止轨迹服务失败", e);
            }
        }

        @JavascriptInterface
        public String trackState() {
            TrackService s = TrackService.get();
            // 服务没在跑也要能读到上次落盘的轨迹，否则用户会以为数据丢了
            return s != null ? s.stateJson() : TrackService.peekStateJson(MainActivity.this);
        }

        @JavascriptInterface
        public String trackSince(int from) {
            TrackService s = TrackService.get();
            return s != null ? s.jsonSince(from) : TrackService.peekSinceJson(MainActivity.this, from);
        }

        @JavascriptInterface
        public void clearTrack() {
            TrackService s = TrackService.get();
            if (s != null) s.clearAll();
            else TrackService.clearStatic(MainActivity.this);
        }

        @JavascriptInterface
        public void setRecording(boolean rec) {
            TrackService s = TrackService.get();
            if (s != null) s.setRecording(rec);
        }

        /* ---- 导出与地图 ---- */

        @JavascriptInterface
        public String exportGpx(String content, String name) {
            return saveGpx(name, content);
        }

        @JavascriptInterface
        public String openMap(double lat, double lon, String name) {
            // 必须显式指定外部类，否则会递归调用自己
            return MainActivity.this.openMap(lat, lon, name);
        }

        /* ---- 离线瓦片包（MBTiles） ---- */

        /**
         * 预估一笔下载：给定中心点、半径、级别区间，返回 bbox、张数、体积、耗时。
         * 网页端不重复实现瓦片数学——只认这里返回的数字，两边不会漂移。
         */
        @JavascriptInterface
        public String tilePlan(double lat, double lon, double radiusKm, int zMin, int zMax,
                               String format) {
            if (zMin < 0) zMin = 0;
            if (zMax > 20) zMax = 20;
            if (zMax < zMin) { int t = zMin; zMin = zMax; zMax = t; }

            double[] b = TileMath.bboxAround(lat, lon, radiusKm);
            int[][] segs = TileMath.segments(b[0], b[1], b[2], b[3], zMin, zMax);
            int tiles = TileMath.countSegments(segs);

            StringBuilder lv = new StringBuilder("[");
            for (int i = 0; i < segs.length; i++) {
                if (i > 0) lv.append(',');
                int[] s = segs[i];
                int n = (s[2] - s[1] + 1) * (s[4] - s[3] + 1);
                lv.append("{\"z\":").append(s[0]).append(",\"n\":").append(n).append('}');
            }
            lv.append(']');

            return "{\"ok\":true"
                    + ",\"south\":" + fmt(b[0]) + ",\"west\":" + fmt(b[1])
                    + ",\"north\":" + fmt(b[2]) + ",\"east\":" + fmt(b[3])
                    + ",\"tiles\":" + tiles
                    + ",\"bytes\":" + TileMath.estimateBytes(tiles, TileFormat.avgBytes(format))
                    + ",\"format\":\"" + TileFormat.normalize(format) + "\""
                    + ",\"seconds\":" + TileMath.estimateSeconds(tiles, 3)
                    + ",\"limit\":" + TileMath.MAX_TILES
                    + ",\"over\":" + (tiles > TileMath.MAX_TILES)
                    + ",\"levels\":" + lv + "}";
        }

        @JavascriptInterface
        public String tileStart(double lat, double lon, double radiusKm,
                                int zMin, int zMax, String title, String urlTemplate,
                                String format) {
            double[] b = TileMath.bboxAround(lat, lon, radiusKm);
            return TileDownloader.get().start(title, b[0], b[1], b[2], b[3],
                    zMin, zMax, urlTemplate, format);
        }

        @JavascriptInterface
        public String tileState() {
            return TileDownloader.get().stateJson();
        }

        @JavascriptInterface
        public void tileCancel() {
            TileDownloader.get().cancel();
        }

        @JavascriptInterface
        public String tilePacks() {
            return TileDownloader.get().packsJson();
        }

        @JavascriptInterface
        public String tileDelete(String name) {
            // 先放掉句柄，否则文件正被 SQLite 占着，删不掉或删了还在读旧数据
            TileServer.drop(name);
            return TileDownloader.get().deletePack(name);
        }

        @JavascriptInterface
        public boolean tileProbe(String name, int z, int x, int y) {
            return TileDownloader.get().probe(name, z, x, y);
        }

        /**
         * 拼一张瓦片的 URL。
         *
         * 路径规则只写在原生这一处，网页层不重复实现——将来改了拦截路径，
         * 不用同步改两处。附带效果是测试里可以把它换成 data URL，
         * 不必真的起一个 WebView 就能验证渲染。
         */
        @JavascriptInterface
        public String tileUrl(String pack, int z, int x, int y) {
            if (!TileServer.validName(pack)) return "";
            if (z < 0 || z > 22) return "";
            int n = 1 << z;
            if (x < 0 || x >= n || y < 0 || y >= n) return "";
            return "https://" + HOST + "/tile/" + pack + "/" + z + "/" + x + "/" + y + ".png";
        }

        /** 瓦片包目录与占用，给界面显示「包存在哪、占了多大」 */
        @JavascriptInterface
        public String tileInfo() {
            TileDownloader d = TileDownloader.get();
            long used = d.usedBytes();
            return "{\"dir\":\"" + esc(d.dir().getAbsolutePath()) + "\""
                    + ",\"used\":" + used
                    + ",\"usedText\":\"" + TileMath.humanBytes(used) + "\"}";
        }
    }

    private static String fmt(double v) {
        return String.format(java.util.Locale.US, "%.6f", v);
    }

    private static String esc(String s) {
        if (s == null) return "";
        return s.replace("\\", "\\\\").replace("\"", "\\\"");
    }
}
