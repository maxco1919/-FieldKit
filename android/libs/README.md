# ONNX Runtime Android（构建依赖，不随仓库分发）

本目录用于放置 `onnxruntime-android-1.18.0.aar`（约 24.4 MB）。AAR 是二进制依赖，
按 `.gitignore` 不提交；`build_apk.py` 会在以下位置查找它：

- 环境变量 `FIELDKIT_ORT_AAR` 指向的文件
- `android/libs/onnxruntime-android-*.aar`（本目录）
- `../_tools/ort/onnxruntime-android-*.aar`

快速获取：

```bash
python tools/fetch_ort_aar.py
```

Maven 坐标：`com.microsoft.onnxruntime:onnxruntime-android:1.18.0`
SHA-256：`c65855589c61b24d8a8cc821ac2f511f63ea2767150a56d94fb7ba2aad145458`

> 试用版打包 `arm64-v8a` 和 `armeabi-v7a` 的 `libonnxruntime.so` 与 `libonnxruntime4j_jni.so`。
> ONNX Runtime 许可证：MIT。
