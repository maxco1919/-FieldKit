package com.survival.fieldkit;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.media.ExifInterface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.JsResult;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 荒野生存手册 — 原生外壳。
 *
 * 一个 APP 里放两套完全离线的 Web 模块：
 *   1) survival-guide.html —— 末日生存手册全部 21 个板块 / 25 份速查资料（原样保留）
 *   2) index.html          —— 荒野手册 FieldKit：定位、罗盘、返程导航、轨迹、SOS
 * 两页都通过虚拟域名 https://appassets.local 提供（安全上下文），共享同一个
 * window.AndroidBridge（17 个 FieldKit 桥方法 + saveFile）。
 *
 * 外部 http/https 请求一律拦截，保证应用本身完全离线。
 */
public class MainActivity extends Activity {

    private static final String TAG = "SurvivalHandbook";
    private static final String HOST = "appassets.local";
    private static final String START_URL = "https://" + HOST + "/survival-guide.html";

    private static final int REQ_LOCATION = 1001;
    private static final int REQ_CAMERA = 1003;
    private static final int REQ_NOTIF = 1004;
    private static final int REQ_FILE = 1005;
    private static final int REQ_AI_CAMERA = 1006;
    private static final int REQ_AI_PICK = 1007;
    private static final int REQ_AI_CAMERA_PERM = 1008;

    private WebView web;
    private long lastBackPress = 0L;

    private CameraManager camMgr;
    private String torchId;
    private boolean torchOn = false;

    private ValueCallback<Uri[]> pendingFileCallback;

    private ExecutorService aiExecutor;
    private AiPlantRunner aiRunner;
    private volatile boolean aiBusy = false;
    private String pendingAiMode;
    private String pendingAiRequestId;
    private Uri pendingCameraUri;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFF0F1115);

        web = new WebView(this);
        web.setBackgroundColor(0xFF0F1115);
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
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            s.setSafeBrowsingEnabled(false);
        }
        s.setUserAgentString(s.getUserAgentString() + " SurvivalHandbook/1.0");

        web.addJavascriptInterface(new Bridge(), "AndroidBridge");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (u == null) return null;
                String scheme = u.getScheme();
                String host = u.getHost();

                // 本地虚拟域名：把 assets/www 下的文件当成本地 https 资源返回
                if ("https".equals(scheme) && HOST.equals(host)) {
                    return serveAsset(u.getPath());
                }

                // 其它 http/https 一律拦截：这个 APP 不需要联网，也不允许偷偷联网
                if ("http".equals(scheme) || "https".equals(scheme)) {
                    Log.w(TAG, "已拦截外部请求: " + u);
                    return blockedResponse();
                }
                return null;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (u == null) return false;
                String host = u.getHost();
                String scheme = u.getScheme();
                if (("https".equals(scheme) || "http".equals(scheme)) && HOST.equals(host)) {
                    return false;
                }
                // 应用内不跳转外部页面；需要打开地图时由 openMap() 交给系统 Intent
                Log.w(TAG, "已拦截页面跳转: " + u);
                return true;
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
                Log.i(TAG, "页面加载完成: " + url);
            }
        });

        web.setWebChromeClient(new WebChromeClient() {

            @Override
            public void onGeolocationPermissionsShowPrompt(String origin,
                                                           GeolocationPermissions.Callback callback) {
                // 本地应用内的页面，直接授权
                callback.invoke(origin, true, false);
            }

            /** survival-guide 大量使用 alert()，WebView 默认不显示，这里补上原生对话框 */
            @Override
            public boolean onJsAlert(WebView view, String url, String message, final JsResult result) {
                if (isFinishing()) {
                    result.cancel();
                    return true;
                }
                new AlertDialog.Builder(MainActivity.this)
                        .setTitle("提示")
                        .setMessage(message)
                        .setPositiveButton(android.R.string.ok, (dialog, which) -> result.confirm())
                        .setOnCancelListener(dialog -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, final JsResult result) {
                if (isFinishing()) {
                    result.cancel();
                    return true;
                }
                new AlertDialog.Builder(MainActivity.this)
                        .setTitle("确认")
                        .setMessage(message)
                        .setPositiveButton(android.R.string.ok, (dialog, which) -> result.confirm())
                        .setNegativeButton(android.R.string.cancel, (dialog, which) -> result.cancel())
                        .setOnCancelListener(dialog -> result.cancel())
                        .show();
                return true;
            }

            /** 备份导入、绘图导入、音乐导入都依赖 <input type="file"> */
            @Override
            public boolean onShowFileChooser(WebView webView,
                                             ValueCallback<Uri[]> filePathCallback,
                                             FileChooserParams fileChooserParams) {
                if (pendingFileCallback != null) {
                    pendingFileCallback.onReceiveValue(null);
                }
                pendingFileCallback = filePathCallback;

                Intent intent;
                try {
                    intent = fileChooserParams.createIntent();
                    if (intent == null) throw new IllegalStateException("null intent");
                } catch (Exception e) {
                    intent = new Intent(Intent.ACTION_GET_CONTENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("*/*");
                }
                if (fileChooserParams.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                }

                try {
                    startActivityForResult(Intent.createChooser(intent, "选择文件"), REQ_FILE);
                } catch (Exception e) {
                    Log.w(TAG, "打开文件选择器失败", e);
                    if (pendingFileCallback != null) pendingFileCallback.onReceiveValue(null);
                    pendingFileCallback = null;
                    Toast.makeText(MainActivity.this, "没有可用的文件选择器", Toast.LENGTH_SHORT).show();
                    return false;
                }
                return true;
            }

            @Override
            public boolean onConsoleMessage(ConsoleMessage cm) {
                Log.d(TAG, cm.message() + " @" + cm.sourceId() + ":" + cm.lineNumber());
                return true;
            }
        });

        requestLocationPermission();
        requestNotificationPermission();
        aiExecutor = Executors.newSingleThreadExecutor();
        web.loadUrl(START_URL);
    }

    /** 把 assets/www 下的文件映射成虚拟域名下的资源 */
    private WebResourceResponse serveAsset(String path) {
        if (path == null || path.isEmpty() || "/".equals(path)) {
            path = "/survival-guide.html";
        }
        String assetPath = "www" + path;

        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        headers.put("Access-Control-Allow-Origin", "*");

        try {
            InputStream is = getAssets().open(assetPath);
            String mime = mimeOf(assetPath);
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

    private WebResourceResponse blockedResponse() {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        return new WebResourceResponse("text/plain", "utf-8", 403, "Offline",
                headers, new ByteArrayInputStream(new byte[0]));
    }

    private static String mimeOf(String p) {
        if (p.endsWith(".html") || p.endsWith(".htm")) return "text/html";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "application/javascript";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".webmanifest")) return "application/manifest+json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".mp3")) return "audio/mpeg";
        if (p.endsWith(".woff2")) return "font/woff2";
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
        } else if (requestCode == REQ_AI_CAMERA_PERM) {
            if (granted) {
                startAiCameraIntent();
            } else {
                String mode = pendingAiMode;
                String req = pendingAiRequestId;
                resetAiPending();
                sendAiError(req, mode, "未授予相机权限，无法拍照识别");
            }
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE) {
            if (pendingFileCallback != null) {
                Uri[] results = null;
                if (resultCode == Activity.RESULT_OK) {
                    if (data != null && data.getClipData() != null) {
                        ClipData clip = data.getClipData();
                        results = new Uri[clip.getItemCount()];
                        for (int i = 0; i < clip.getItemCount(); i++) {
                            results[i] = clip.getItemAt(i).getUri();
                        }
                    } else if (data != null && data.getData() != null) {
                        results = new Uri[]{data.getData()};
                    } else {
                        results = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
                    }
                }
                pendingFileCallback.onReceiveValue(results);
                pendingFileCallback = null;
            }
            return;
        }
        if (requestCode == REQ_AI_CAMERA) {
            handleAiCameraResult(resultCode, data);
            return;
        }
        if (requestCode == REQ_AI_PICK) {
            handleAiPickResult(resultCode, data);
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    /* ---------------- 离线识物（植物识别试用） ---------------- */

    private void resetAiPending() {
        pendingAiMode = null;
        pendingAiRequestId = null;
    }

    private void beginAiCamera(final String mode, final String requestId) {
        if (!"plant".equals(mode)) {
            sendAiError(requestId, mode, "未知的识别类型");
            return;
        }
        if (aiBusy) {
            sendAiError(requestId, mode, "上一张图片还在本地识别中，请稍候");
            return;
        }
        pendingAiMode = mode;
        pendingAiRequestId = requestId;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                && checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_AI_CAMERA_PERM);
            return;
        }
        startAiCameraIntent();
    }

    private void startAiCameraIntent() {
        try {
            Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Images.Media.DISPLAY_NAME,
                        "fieldkit_ai_" + System.currentTimeMillis() + ".jpg");
                values.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
                values.put(MediaStore.Images.Media.RELATIVE_PATH,
                        Environment.DIRECTORY_PICTURES + "/FieldKit");
                Uri out = getContentResolver().insert(
                        MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                pendingCameraUri = out;
                if (out != null) intent.putExtra(MediaStore.EXTRA_OUTPUT, out);
            }
            startActivityForResult(intent, REQ_AI_CAMERA);
        } catch (Exception e) {
            Log.w(TAG, "打开相机失败", e);
            cleanupCameraUri(pendingCameraUri);
            pendingCameraUri = null;
            String mode = pendingAiMode;
            String req = pendingAiRequestId;
            resetAiPending();
            sendAiError(req, mode, "无法打开相机：" + e.getClass().getSimpleName());
        }
    }

    private void beginAiPick(final String mode, final String requestId) {
        if (!"plant".equals(mode)) {
            sendAiError(requestId, mode, "未知的识别类型");
            return;
        }
        if (aiBusy) {
            sendAiError(requestId, mode, "上一张图片还在本地识别中，请稍候");
            return;
        }
        pendingAiMode = mode;
        pendingAiRequestId = requestId;
        try {
            Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("image/*");
            startActivityForResult(Intent.createChooser(intent, "选择图片"), REQ_AI_PICK);
        } catch (Exception e) {
            Log.w(TAG, "打开相册失败", e);
            resetAiPending();
            sendAiError(requestId, mode, "无法打开图片选择器");
        }
    }

    private void handleAiCameraResult(int resultCode, Intent data) {
        String mode = pendingAiMode;
        String req = pendingAiRequestId;
        Uri out = pendingCameraUri;
        pendingCameraUri = null;
        resetAiPending();
        if (resultCode != Activity.RESULT_OK) {
            cleanupCameraUri(out);
            sendAiError(req, mode, "已取消拍照");
            return;
        }
        if (out != null) {
            startAiInferenceUri(out, mode, req, true);
        } else if (data != null && data.getExtras() != null
                && data.getExtras().get("data") instanceof Bitmap) {
            Bitmap bmp = (Bitmap) data.getExtras().get("data");
            startAiInferenceBitmap(bmp, mode, req);
        } else {
            sendAiError(req, mode, "没有拿到照片数据");
        }
    }

    private void handleAiPickResult(int resultCode, Intent data) {
        String mode = pendingAiMode;
        String req = pendingAiRequestId;
        resetAiPending();
        if (resultCode != Activity.RESULT_OK || data == null || data.getData() == null) {
            sendAiError(req, mode, "没有选择图片");
            return;
        }
        startAiInferenceUri(data.getData(), mode, req, false);
    }

    private void cleanupCameraUri(Uri uri) {
        if (uri == null) return;
        try {
            getContentResolver().delete(uri, null, null);
        } catch (Exception ignored) {
        }
    }

    private void startAiInferenceUri(final Uri uri, final String mode,
                                     final String requestId, final boolean deleteAfter) {
        if (aiBusy) {
            sendAiError(requestId, mode, "上一张图片还在本地识别中，请稍候");
            if (deleteAfter) cleanupCameraUri(uri);
            return;
        }
        aiBusy = true;
        aiExecutor.execute(() -> {
            Bitmap bmp = null;
            JSONObject out;
            try {
                bmp = decodeAiBitmap(uri);
                out = runAiModel(bmp, mode, requestId);
            } catch (Throwable t) {
                Log.w(TAG, "识图失败", t);
                out = aiErrorJson(requestId, mode, "识别失败：" + shortError(t));
            } finally {
                if (bmp != null) bmp.recycle();
                if (deleteAfter) cleanupCameraUri(uri);
                aiBusy = false;
            }
            deliverAiResult(out);
        });
    }

    private void startAiInferenceBitmap(final Bitmap bitmap, final String mode, final String requestId) {
        if (aiBusy) {
            sendAiError(requestId, mode, "上一张图片还在本地识别中，请稍候");
            return;
        }
        aiBusy = true;
        aiExecutor.execute(() -> {
            JSONObject out;
            try {
                out = runAiModel(bitmap, mode, requestId);
            } catch (Throwable t) {
                Log.w(TAG, "识图失败", t);
                out = aiErrorJson(requestId, mode, "识别失败：" + shortError(t));
            } finally {
                if (bitmap != null) bitmap.recycle();
                aiBusy = false;
            }
            deliverAiResult(out);
        });
    }

    private JSONObject runAiModel(Bitmap bmp, String mode, String requestId) throws Exception {
        if (aiRunner == null) aiRunner = new AiPlantRunner(this);
        return aiRunner.identify(bmp, requestId, mode);
    }

    private static String shortError(Throwable t) {
        String m = t.getMessage();
        if (m == null || m.isEmpty()) m = t.getClass().getSimpleName();
        return m.length() > 160 ? m.substring(0, 160) : m;
    }

    private Bitmap decodeAiBitmap(Uri uri) throws Exception {
        InputStream is = getContentResolver().openInputStream(uri);
        if (is == null) throw new Exception("无法打开图片");
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeStream(is, null, bounds);
        is.close();
        int maxDim = Math.max(bounds.outWidth, bounds.outHeight);
        if (maxDim <= 0) throw new Exception("图片解码失败");
        int sample = 1;
        while (maxDim / sample > 1280) sample *= 2;

        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inSampleSize = sample;
        opts.inPreferredConfig = Bitmap.Config.ARGB_8888;
        is = getContentResolver().openInputStream(uri);
        Bitmap bmp = BitmapFactory.decodeStream(is, null, opts);
        is.close();
        if (bmp == null) throw new Exception("图片解码失败");

        int orientation = ExifInterface.ORIENTATION_NORMAL;
        try (InputStream exifStream = getContentResolver().openInputStream(uri)) {
            if (exifStream != null) {
                ExifInterface exif = new ExifInterface(exifStream);
                orientation = exif.getAttributeInt(ExifInterface.TAG_ORIENTATION,
                        ExifInterface.ORIENTATION_NORMAL);
            }
        } catch (Exception ignored) {
        }
        Matrix matrix = new Matrix();
        switch (orientation) {
            case ExifInterface.ORIENTATION_ROTATE_90: matrix.postRotate(90); break;
            case ExifInterface.ORIENTATION_ROTATE_180: matrix.postRotate(180); break;
            case ExifInterface.ORIENTATION_ROTATE_270: matrix.postRotate(270); break;
            case ExifInterface.ORIENTATION_FLIP_HORIZONTAL: matrix.postScale(-1, 1); break;
            case ExifInterface.ORIENTATION_FLIP_VERTICAL: matrix.postScale(1, -1); break;
            default: break;
        }
        if (!matrix.isIdentity()) {
            Bitmap rotated = Bitmap.createBitmap(bmp, 0, 0, bmp.getWidth(), bmp.getHeight(), matrix, true);
            if (rotated != bmp) bmp.recycle();
            bmp = rotated;
        }
        return bmp;
    }

    private JSONObject aiErrorJson(String requestId, String mode, String msg) {
        JSONObject o = new JSONObject();
        try {
            o.put("requestId", requestId == null ? "" : requestId);
            o.put("mode", mode == null ? "" : mode);
            o.put("ok", false);
            o.put("error", msg);
        } catch (Exception ignored) {
        }
        return o;
    }

    private void sendAiError(String requestId, String mode, String msg) {
        deliverAiResult(aiErrorJson(requestId, mode, msg));
    }

    private void deliverAiResult(final JSONObject obj) {
        if (obj == null) return;
        final String js = "window.__fkAI&&window.__fkAI.onResult(" + obj.toString() + ");";
        runOnUiThread(() -> {
            if (web != null) web.evaluateJavascript(js, null);
        });
    }

    /* ---------------- 闪光灯 ---------------- */

    private CameraManager cam() {
        if (camMgr == null) {
            camMgr = (CameraManager) getSystemService(Context.CAMERA_SERVICE);
        }
        return camMgr;
    }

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

    /* ---------------- 保存文件到系统「下载」目录 ---------------- */

    private String sanitizeName(String raw) {
        String n = (raw == null || raw.trim().isEmpty()) ? "download.bin" : raw.trim();
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < n.length(); i++) {
            char c = n.charAt(i);
            if (c < ' ' || c == ':' || c == '/' || c == '\\' || c == '*'
                    || c == '?' || c == '"' || c == '<' || c == '>' || c == '|') {
                b.append('_');
            } else {
                b.append(c);
            }
        }
        if (b.length() == 0) b.append("download.bin");
        if (b.length() > 140) b.setLength(140);
        return b.toString();
    }

    /**
     * 统一保存：API 29+ 走 MediaStore 写进公共「下载」目录；
     * 老版本写应用专属的 Downloads 目录（无需存储权限）。
     */
    private String saveBytes(String rawName, String mime, byte[] data) {
        String name = sanitizeName(rawName);
        if (mime == null || mime.trim().isEmpty()) mime = "application/octet-stream";
        if (data == null) return "保存失败：内容为空";

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            Uri uri = null;
            try {
                ContentValues v = new ContentValues();
                v.put(MediaStore.Downloads.DISPLAY_NAME, name);
                v.put(MediaStore.Downloads.MIME_TYPE, mime);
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
                Log.w(TAG, "保存文件失败", e);
                return "保存失败：" + e.getClass().getSimpleName();
            }
        }

        try {
            File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (dir == null) dir = getFilesDir();
            if (dir != null && !dir.exists()) dir.mkdirs();
            File f = new File(dir, name);
            try (FileOutputStream fos = new FileOutputStream(f)) {
                fos.write(data);
            }
            return "已保存到：" + f.getAbsolutePath();
        } catch (Exception e) {
            Log.w(TAG, "保存文件失败", e);
            return "保存失败：" + e.getClass().getSimpleName();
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
     * 入参是已经换算好的 GCJ-02 坐标（网页侧 FieldKit 负责 WGS-84→GCJ-02）。
     */
    private String openMap(double lat, double lon, String name) {
        String enc = Uri.encode(name == null ? "目标点" : name);
        String coord = String.format(Locale.US, "%.6f,%.6f", lat, lon);

        Intent amap = new Intent(Intent.ACTION_VIEW, Uri.parse(
                "androidamap://viewMap?sourceApplication=SurvivalHandbook&poiname=" + enc +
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

    /**
     * 系统返回键：先交给网页层处理页面内的「上一级」
     * （子栏目→板块、小游戏→列表、弹窗→页面、FieldKit 标签→上一个标签…）；
     * 网页返回 page 时再回浏览器上一页，已经无可返回时才走「再按一次退出」。
     */
    private void handleBackKey() {
        if (web == null) {
            finish();
            return;
        }
        web.evaluateJavascript(
                "(function(){try{return (window.__fkBack&&window.__fkBack())||'';}catch(e){return '';}})()",
                value -> {
                    String v = value == null ? "" : value;
                    if (v.length() >= 2 && v.startsWith("\"") && v.endsWith("\"")) {
                        v = v.substring(1, v.length() - 1);
                    }
                    if ("handled".equals(v)) return;
                    if (web == null) return;
                    if (("page".equals(v) || v.isEmpty()) && web.canGoBack()) {
                        web.goBack();
                        return;
                    }
                    long now = System.currentTimeMillis();
                    if (now - lastBackPress < 2000) {
                        finish();
                        return;
                    }
                    lastBackPress = now;
                    Toast.makeText(MainActivity.this,
                            "再按一次退出（后台记录会继续）", Toast.LENGTH_SHORT).show();
                });
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            handleBackKey();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    public void onBackPressed() {
        handleBackKey();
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
            // 回到前台时让 FieldKit 页面补上锁屏期间原生服务记下的轨迹
            web.evaluateJavascript("window.__nativeResume&&window.__nativeResume()", null);
        }
    }

    @Override
    protected void onDestroy() {
        if (torchOn) setTorch(false);
        if (aiExecutor != null) {
            aiExecutor.shutdownNow();
            aiExecutor = null;
        }
        if (aiRunner != null) {
            aiRunner.close();
            aiRunner = null;
        }
        if (pendingFileCallback != null) {
            pendingFileCallback.onReceiveValue(null);
            pendingFileCallback = null;
        }
        if (web != null) {
            web.removeJavascriptInterface("AndroidBridge");
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    /** 暴露给网页的原生能力（FieldKit 的 17 个方法 + saveFile） */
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
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (Exception e) {
                return "1.0";
            }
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
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                    && checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)
                    != PackageManager.PERMISSION_GRANTED) {
                runOnUiThread(() -> requestPermissions(new String[]{
                        Manifest.permission.ACCESS_FINE_LOCATION,
                        Manifest.permission.ACCESS_COARSE_LOCATION
                }, REQ_LOCATION));
                return "perm";
            }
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
            return saveBytes(name, "application/gpx+xml", content.getBytes(StandardCharsets.UTF_8));
        }

        @JavascriptInterface
        public String openMap(double lat, double lon, String name) {
            return MainActivity.this.openMap(lat, lon, name);
        }

        /**
         * survival-guide 的统一备份（JSON）与自由绘画导出（PNG/JPG）走这里。
         * JS 侧把 blob/dataURL 读成 base64 后调用；返回要显示给用户的提示。
         */
        @JavascriptInterface
        public String saveFile(String name, String mime, String base64) {
            try {
                byte[] data = Base64.decode(base64, Base64.DEFAULT);
                return saveBytes(name, mime, data);
            } catch (Exception e) {
                Log.w(TAG, "saveFile 解码失败", e);
                return "保存失败：数据无法解码";
            }
        }

        /* ---- 离线识物（试用） ---- */

        @JavascriptInterface
        public String aiStatus() {
            try {
                JSONObject root = new JSONObject();
                JSONObject plant = new JSONObject();
                plant.put("ready", true);
                plant.put("loaded", aiRunner != null);
                plant.put("classes", 4066);
                plant.put("model", "plant-4066-qdq-int8-cal-v2");
                root.put("plant", plant);
                return root.toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        @JavascriptInterface
        public void aiCapture(final String mode, final String requestId) {
            runOnUiThread(() -> beginAiCamera(mode, requestId));
        }

        @JavascriptInterface
        public void aiPick(final String mode, final String requestId) {
            runOnUiThread(() -> beginAiPick(mode, requestId));
        }
    }
}
