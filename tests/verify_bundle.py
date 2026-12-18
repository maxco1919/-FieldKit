#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""打包后完整性校验（不需要 Android SDK）。

1) 证明两个上游模块的源码/数据没有被改写：
   - survival-guide.html 去掉新增的 embed.css/embed.js 两个标签后，
     与原始文件的 SHA-256 完全一致；
   - FieldKit 的 app.js / data.js / styles.css / icon.svg / manifest.webmanifest 逐字节一致；
     FieldKit index.html 去掉两个标签后与原版一致。
2) 若 dist/ 里已有 APK，校验其 assets/www/* 与 web/* 的 SHA-256 完全一致，且包含 classes.dex。
3) 校验关键原生桥方法、21 个导航板块和合体脚本都存在。

用法：python tests/verify_bundle.py
"""
import hashlib
import json
import pathlib
import sys
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
APK = ROOT / "dist" / "荒野生存手册.apk"
EXPECTED = json.loads((ROOT / "tests" / "source-checksums.json").read_text(encoding="utf-8"))
INSERTS = [
    '<link rel="stylesheet" href="embed.css">\n'.encode(),
    '<script src="embed.js"></script>\n'.encode(),
]

failures = []


def fail(msg):
    failures.append(msg)
    print("  ✗ " + msg)


def ok(msg):
    print("  ✓ " + msg)


def sha(b):
    return hashlib.sha256(b).hexdigest()


def strip_inserts(b):
    for ins in INSERTS:
        if b.count(ins) != 1:
            return None, f"expected exactly one {ins!r}"
        b = b.replace(ins, b"", 1)
    return b, None


print("== 上游完整性 ==")
for name, expected in EXPECTED.items():
    b = (WEB / name).read_bytes()
    if name in ("survival-guide.html", "index.html"):
        restored, err = strip_inserts(b)
        if err or restored is None or sha(restored) != expected:
            fail(f"{name} 去掉 embed 标签后与原版不一致 ({err or sha(restored or b)})")
        else:
            ok(f"{name} 去掉 embed 标签后与原版 SHA-256 一致")
    else:
        if sha(b) != expected:
            fail(f"{name} 与原版不一致")
        else:
            ok(f"{name} 与原版逐字节一致")

print("== 合体接线 ==")
surv = (WEB / "survival-guide.html").read_text(encoding="utf-8", errors="replace")
for label, needle in [
    ("21 个原生导航板块仍在", surv.count('class="nav-item') >= 21 and surv.count('data-section="') >= 21),
    ("embed.js 标签在 </head> 之后、最终 </body> 之前", surv.rfind("embed.js") > surv.rfind("</head>") and surv.rfind("embed.js") < surv.rfind("</body>")),
    ("FieldKit 入口和导出钩子在 embed.js 里", "data-fk-open" in (WEB / "embed.js").read_text(encoding="utf-8") and "saveFile" in (WEB / "embed.js").read_text(encoding="utf-8")),
    ("FieldKit 页面同样引入 embed 资源", "embed.js" in (WEB / "index.html").read_text(encoding="utf-8")),
]:
    ok(label) if needle else fail(label)

print("== APK 资源一致性 ==")
if not APK.exists():
    print("  (dist 里还没有 APK，跳过)")
else:
    with zipfile.ZipFile(APK) as z:
        names = set(z.namelist())
        if "classes.dex" not in names:
            fail("APK 缺少 classes.dex")
        else:
            ok("classes.dex 存在 (%d bytes)" % z.getinfo("classes.dex").file_size)
        for f in sorted(WEB.iterdir()):
            if not f.is_file():
                continue
            arc = "assets/www/" + f.name
            if arc not in names:
                fail("APK 缺少 " + arc)
            elif sha(z.read(arc)) != sha(f.read_bytes()):
                fail("APK 内 " + arc + " 与 web 文件不一致")
            else:
                ok("APK 内 " + f.name + " 一致 (%d bytes)" % f.stat().st_size)
        # 简单检查 dex 中确实包含合体后的包名和桥方法名
        dex = z.read("classes.dex") if "classes.dex" in names else b""
        for needle in (b"com/survival/fieldkit/MainActivity", b"saveFile", b"exportGpx", b"com/survival/fieldkit/TrackService"):
            if needle in dex:
                ok("dex 含符号 " + needle.decode())
            else:
                fail("dex 缺少符号 " + needle.decode())

        # ---- 离线识物试用：模型、ORT 原生库与桥方法 ----
        for required, label in [
            ("assets/models/plant/model.onnx", "植物模型 model.onnx"),
            ("assets/models/plant/labels.json", "植物标签 labels.json"),
            ("lib/arm64-v8a/libonnxruntime.so", "ORT arm64 libonnxruntime.so"),
            ("lib/arm64-v8a/libonnxruntime4j_jni.so", "ORT arm64 JNI 库"),
            ("lib/armeabi-v7a/libonnxruntime.so", "ORT armv7 libonnxruntime.so"),
            ("lib/armeabi-v7a/libonnxruntime4j_jni.so", "ORT armv7 JNI 库"),
            ("assets/www/ai.html", "识物页 ai.html"),
            ("assets/www/ai.js", "识物页 ai.js"),
        ]:
            if required in names:
                ok("APK 含 " + label + " (%d bytes)" % z.getinfo(required).file_size)
            else:
                fail("APK 缺少 " + label + " (" + required + ")")
        model_src = ROOT / "models" / "plant" / "model.onnx"
        if model_src.exists() and "assets/models/plant/model.onnx" in names:
            if sha(z.read("assets/models/plant/model.onnx")) == sha(model_src.read_bytes()):
                ok("APK 内 plant model.onnx 与 models/ 源文件一致")
            else:
                fail("APK 内 plant model.onnx 与 models/ 源文件不一致")
        for needle in (b"AiPlantRunner", b"aiCapture", b"aiPick"):
            if needle in dex:
                ok("dex 含符号 " + needle.decode())
            else:
                fail("dex 缺少符号 " + needle.decode())

print()
if failures:
    print("FAILED: %d 项" % len(failures))
    sys.exit(1)
print("全部通过")
