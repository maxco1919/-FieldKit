package com.survival.fieldkit;

import android.content.Context;
import android.graphics.Bitmap;
import android.util.Base64;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.FloatBuffer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtSession;

/**
 * 离线植物识别（试用版）。
 *
 * 使用 ONNX Runtime 1.18 + quarrying-plant-id 的 QDQ INT8 模型（4066 类）。
 * 模型和标签放在 assets/models/plant/，首次识别时复制到应用私有目录再加载。
 * 推理全部在本机完成，不联网；调用方保证只在工作线程调用 identify()。
 */
final class AiPlantRunner implements AutoCloseable {

    private static final String TAG = "FieldKitAI";
    private static final String MODEL_ASSET = "models/plant/model.onnx";
    private static final String LABELS_ASSET = "models/plant/labels.json";
    private static final String MANIFEST_ASSET = "models/plant/manifest.json";
    private static final int SIZE = 224;
    private static final float[] MEAN = {0.485f, 0.456f, 0.406f};
    private static final float[] STD = {0.229f, 0.224f, 0.225f};

    private final Context ctx;

    private OrtEnvironment env;
    private OrtSession session;
    private String inputName;
    private String[] zhRaw;
    private String[] latin;
    private String[] family;
    private String[] genus;
    private String[] species;
    private String modelVersion = "2";
    private String modelId = "plant-4066-qdq-int8-cal-v2";
    private float temperature = 1.0f;
    private float lowConf = 0.5f;

    AiPlantRunner(Context context) {
        this.ctx = context.getApplicationContext();
    }

    String statusJson() {
        try {
            JSONObject root = new JSONObject();
            JSONObject plant = new JSONObject();
            plant.put("ready", true);
            plant.put("loaded", session != null);
            plant.put("classes", 4066);
            plant.put("model", modelId);
            root.put("plant", plant);
            root.put("mineral", new JSONObject().put("ready", false));
            return root.toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    synchronized void ensureReady() throws Exception {
        if (session != null) return;

        loadManifest();
        File dir = new File(ctx.getFilesDir(), "ai/plant/v" + modelVersion);
        if (!dir.exists() && !dir.mkdirs()) throw new Exception("无法创建模型目录");
        File modelFile = new File(dir, "model.onnx");
        File labelsFile = new File(dir, "labels.json");
        copyAssetIfNeeded(MODEL_ASSET, modelFile);
        copyAssetIfNeeded(LABELS_ASSET, labelsFile);
        loadLabels(labelsFile);

        env = OrtEnvironment.getEnvironment();
        try {
            env.setTelemetry(false);
        } catch (Throwable t) {
            Log.w(TAG, "关闭 ORT telemetry 失败", t);
        }
        OrtSession.SessionOptions opts = new OrtSession.SessionOptions();
        opts.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT);
        int threads = Math.max(1, Math.min(4, Runtime.getRuntime().availableProcessors()));
        opts.setIntraOpNumThreads(threads);
        opts.setInterOpNumThreads(1);
        session = env.createSession(modelFile.getAbsolutePath(), opts);
        inputName = session.getInputNames().iterator().next();
    }

    /**
     * 输入一张已解码（方向已校正）的图片，返回结果 JSON。
     */
    JSONObject identify(Bitmap source, String requestId, String mode) throws Exception {
        ensureReady();
        long t0 = System.currentTimeMillis();
        float[] data = preprocess(source);
        long t1 = System.currentTimeMillis();
        float[] probs;
        try (OnnxTensor tensor = OnnxTensor.createTensor(env, FloatBuffer.wrap(data),
                new long[]{1, 3, SIZE, SIZE});
             OrtSession.Result result = session.run(Collections.singletonMap(inputName, tensor))) {
            Object value = result.get(0).getValue();
            float[] logits = toVector(value);
            probs = softmax(logits, temperature);
        }
        long t2 = System.currentTimeMillis();
        int[] topIdx = topK(probs, 5);

        JSONObject root = new JSONObject();
        root.put("requestId", requestId);
        root.put("mode", mode);
        root.put("ok", true);
        root.put("model", modelId);
        root.put("modelFormat", "ONNX QDQ INT8 / ORT 1.18");
        root.put("classes", probs.length);
        root.put("latencyMs", t2 - t1);
        root.put("totalMs", t2 - t0);
        root.put("belowThreshold", probs[topIdx[0]] < lowConf);
        root.put("uncertain", probs[topIdx[0]] < lowConf || (probs[topIdx[0]] - probs[topIdx[1]]) < 0.15f);
        root.put("temperature", temperature);

        JSONArray top = new JSONArray();
        for (int idx : topIdx) {
            JSONObject item = new JSONObject();
            item.put("id", idx);
            item.put("score", Math.round(probs[idx] * 10000d) / 10000d);
            item.put("zh", zhRaw[idx]);
            item.put("species", species[idx]);
            item.put("genus", genus[idx]);
            item.put("family", family[idx]);
            item.put("latin", latin[idx]);
            top.put(item);
        }
        root.put("top", top);
        root.put("preview", makePreview(source));
        return root;
    }

    /* ---------------- 预处理 ---------------- */

    private static float[] preprocess(Bitmap source) {
        int w = source.getWidth();
        int h = source.getHeight();
        float scale = SIZE / (float) Math.min(w, h);
        int nw = Math.max(SIZE, Math.round(w * scale));
        int nh = Math.max(SIZE, Math.round(h * scale));

        Bitmap resized = Bitmap.createScaledBitmap(source, nw, nh, true);
        int left = (nw - SIZE) / 2;
        int top = (nh - SIZE) / 2;
        Bitmap crop = Bitmap.createBitmap(resized, left, top, SIZE, SIZE);

        int[] pixels = new int[SIZE * SIZE];
        crop.getPixels(pixels, 0, SIZE, 0, 0, SIZE, SIZE);
        if (resized != source && resized != crop) resized.recycle();
        if (crop != source) crop.recycle();

        int plane = SIZE * SIZE;
        float[] out = new float[3 * plane];
        for (int i = 0; i < plane; i++) {
            int p = pixels[i];
            float r = ((p >> 16) & 0xff) / 255f;
            float g = ((p >> 8) & 0xff) / 255f;
            float b = (p & 0xff) / 255f;
            out[i] = (r - MEAN[0]) / STD[0];
            out[plane + i] = (g - MEAN[1]) / STD[1];
            out[2 * plane + i] = (b - MEAN[2]) / STD[2];
        }
        return out;
    }

    private static float[] toVector(Object value) {
        if (value instanceof float[][]) return ((float[][]) value)[0];
        if (value instanceof float[]) return (float[]) value;
        if (value instanceof double[][]) {
            double[] row = ((double[][]) value)[0];
            float[] out = new float[row.length];
            for (int i = 0; i < row.length; i++) out[i] = (float) row[i];
            return out;
        }
        throw new IllegalArgumentException("模型输出类型不支持");
    }

    private static float[] softmax(float[] logits, float temp) {
        if (!(temp > 0f)) temp = 1f;
        float max = logits[0] / temp;
        for (float v : logits) {
            float s = v / temp;
            if (s > max) max = s;
        }
        double sum = 0;
        float[] out = new float[logits.length];
        for (int i = 0; i < logits.length; i++) {
            out[i] = (float) Math.exp(logits[i] / temp - max);
            sum += out[i];
        }
        float inv = (float) (1.0 / sum);
        for (int i = 0; i < out.length; i++) out[i] *= inv;
        return out;
    }

    private void loadManifest() {
        try (InputStream in = ctx.getAssets().open(MANIFEST_ASSET)) {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
            JSONObject root = new JSONObject(new String(bos.toByteArray(), StandardCharsets.UTF_8));
            modelVersion = root.optString("version", modelVersion);
            modelId = root.optString("model_id", modelId);
            JSONObject cal = root.optJSONObject("calibration");
            if (cal != null) {
                temperature = (float) cal.optDouble("temperature", 1.0);
                lowConf = (float) cal.optDouble("low_confidence_threshold", 0.5);
            }
        } catch (Exception e) {
            Log.w(TAG, "读取模型 manifest 失败，使用默认参数", e);
        }
    }

    private static int[] topK(float[] probs, int k) {
        int n = Math.min(k, probs.length);
        int[] idx = new int[n];
        boolean[] used = new boolean[probs.length];
        for (int j = 0; j < n; j++) {
            int best = -1;
            float bestV = -1f;
            for (int i = 0; i < probs.length; i++) {
                if (!used[i] && probs[i] > bestV) {
                    bestV = probs[i];
                    best = i;
                }
            }
            idx[j] = best;
            if (best >= 0) used[best] = true;
        }
        return idx;
    }

    /* ---------------- 资源与标签 ---------------- */

    private void copyAssetIfNeeded(String asset, File dest) throws Exception {
        if (dest.exists() && dest.length() > 0) return;
        File parent = dest.getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs()) throw new Exception("无法创建目录");
        try (InputStream in = ctx.getAssets().open(asset);
             FileOutputStream out = new FileOutputStream(dest)) {
            byte[] buf = new byte[64 * 1024];
            int r;
            while ((r = in.read(buf)) > 0) out.write(buf, 0, r);
        }
    }

    private void loadLabels(File labelsFile) throws Exception {
        String text;
        try (BufferedReader br = new BufferedReader(new InputStreamReader(
                new FileInputStream(labelsFile), StandardCharsets.UTF_8))) {
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) sb.append(line).append('\n');
            text = sb.toString();
        }
        JSONObject root = new JSONObject(text);
        JSONObject sp = root.getJSONObject("species_taxons");
        int n = sp.length();
        zhRaw = new String[n];
        latin = new String[n];
        family = new String[n];
        genus = new String[n];
        species = new String[n];
        for (int i = 0; i < n; i++) {
            JSONObject o = sp.optJSONObject(String.valueOf(i));
            if (o == null) {
                zhRaw[i] = "";
                latin[i] = "";
                family[i] = "";
                genus[i] = "";
                species[i] = "";
                continue;
            }
            String zh = o.optString("chinese_name", "");
            zhRaw[i] = zh;
            latin[i] = o.optString("latin_name", "");
            String[] parts = zh.split("_", 3);
            family[i] = parts.length > 0 ? parts[0] : "";
            genus[i] = parts.length > 1 ? parts[1] : "";
            species[i] = parts.length > 2 ? parts[2] : (parts.length > 0 ? parts[parts.length - 1] : "");
        }
    }

    private static String makePreview(Bitmap source) {
        try {
            int w = source.getWidth();
            int h = source.getHeight();
            float scale = 240f / Math.max(w, h);
            int nw = Math.max(1, Math.round(w * scale));
            int nh = Math.max(1, Math.round(h * scale));
            Bitmap small = Bitmap.createScaledBitmap(source, nw, nh, true);
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            small.compress(Bitmap.CompressFormat.JPEG, 70, bos);
            if (small != source) small.recycle();
            byte[] bytes = bos.toByteArray();
            if (bytes.length > 60000) return "";
            return "data:image/jpeg;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP);
        } catch (Throwable t) {
            return "";
        }
    }

    @Override
    public synchronized void close() {
        if (session != null) {
            try {
                session.close();
            } catch (Exception e) {
                Log.w(TAG, "关闭 ORT session 失败", e);
            }
            session = null;
        }
    }
}
