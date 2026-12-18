#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
荒野生存手册 — 不依赖 Gradle 的 Android 构建脚本。

流程：web/ → android/assets/www → aapt2 compile/link → javac → d8 → 追加 dex/assets
      → zipalign → apksigner 签名 → dist/荒野生存手册.apk

依赖：JDK 17 + Android SDK platform 34 + build-tools 34.0.0。
工具链查找顺序：
  1) 环境变量 JAVA_HOME / ANDROID_SDK_ROOT / ANDROID_HOME / FIELDKIT_TOOLS
  2) 工程同级的 .tools 或 _tools 目录（本仓库开发时放在 default-workspace/_tools）
  3) 系统 PATH 中的 java / javac

Windows 上直接： python build_apk.py
Linux/macOS 上：  python3 build_apk.py
"""
import hashlib
import os
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ANDROID = ROOT / "android"
WEB = ROOT / "web"
MODELS = ROOT / "models"
DIST = ROOT / "dist"
OUT = ANDROID / "build"
WORKSPACE = ROOT.parent
IS_WIN = os.name == "nt"


def log(msg):
    print(msg, flush=True)


def run(cmd, cwd=None):
    log("$ " + (" ".join(str(c) for c in cmd)))
    subprocess.run([str(c) for c in cmd], cwd=str(cwd or ROOT), check=True)


def find_exe(base, rel):
    p = Path(base) / rel
    return p if p.exists() else None


def find_jdk():
    cands = []
    if os.environ.get("JAVA_HOME"):
        cands.append(Path(os.environ["JAVA_HOME"]))
    bases = []
    if os.environ.get("FIELDKIT_TOOLS"):
        bases.append(Path(os.environ["FIELDKIT_TOOLS"]))
    bases += [WORKSPACE / "_tools", ROOT / ".tools", WORKSPACE / ".tools"]
    for b in bases:
        for pat in ("jdk/jdk-*", "jdk-*", "jdk"):
            for p in sorted(b.glob(pat)):
                cands.append(p)
        if b.exists() and b.is_dir():
            for p in sorted(b.rglob("bin" + os.sep + ("javac.exe" if IS_WIN else "javac"))):
                cands.append(p.parent.parent)

    seen = set()
    for c in cands:
        c = c.resolve() if c.exists() else c
        if c in seen:
            continue
        seen.add(c)
        javac = c / "bin" / ("javac.exe" if IS_WIN else "javac")
        if javac.exists():
            return c
    # PATH fallback
    w = shutil.which("javac")
    if w:
        return Path(w).resolve().parent.parent
    sys.exit("找不到 JDK 17（需要 javac）。请设置 JAVA_HOME，或把 JDK 放到 ../_tools/jdk/ 下。")


def find_android_jar():
    cands = []
    for var in ("ANDROID_SDK_ROOT", "ANDROID_HOME"):
        if os.environ.get(var):
            cands += [
                Path(os.environ[var]) / "platforms" / "android-34" / "android.jar",
                Path(os.environ[var]) / "platforms" / "android-34-ext7" / "android.jar",
            ]
    bases = []
    if os.environ.get("FIELDKIT_TOOLS"):
        bases.append(Path(os.environ["FIELDKIT_TOOLS"]))
    bases += [WORKSPACE / "_tools", ROOT / ".tools", WORKSPACE / ".tools"]
    for b in bases:
        cands += [
            b / "platform-34" / "android-34" / "android.jar",
            b / "android-sdk" / "platforms" / "android-34" / "android.jar",
            b / "sdk" / "platforms" / "android-34" / "android.jar",
        ]
        if b.exists():
            cands += list(b.glob("platform-*/**/android.jar"))
            cands += list(b.glob("platforms/android-*/android.jar"))
    for c in cands:
        if c.exists():
            return c.resolve()
    sys.exit("找不到 platform 34 的 android.jar。请设置 ANDROID_SDK_ROOT，或把 SDK 放到 ../_tools/ 下。")


def find_build_tools():
    cands = []
    for var in ("ANDROID_SDK_ROOT", "ANDROID_HOME"):
        if os.environ.get(var):
            cands.append(Path(os.environ[var]) / "build-tools" / "34.0.0")
    bases = []
    if os.environ.get("FIELDKIT_TOOLS"):
        bases.append(Path(os.environ["FIELDKIT_TOOLS"]))
    bases += [WORKSPACE / "_tools", ROOT / ".tools", WORKSPACE / ".tools"]
    for b in bases:
        cands += [b / "build-tools-34" / "android-14", b / "android-sdk" / "build-tools" / "34.0.0"]
        if b.exists():
            for p in sorted(b.rglob("aapt2.exe" if IS_WIN else "aapt2")):
                cands.append(p.parent)

    seen = set()
    for c in cands:
        c = c.resolve() if c.exists() else c
        if c in seen:
            continue
        seen.add(c)
        aapt2 = c / ("aapt2.exe" if IS_WIN else "aapt2")
        if aapt2.exists():
            return c
    sys.exit("找不到 build-tools 34.0.0（aapt2/d8/zipalign/apksigner）。请设置 ANDROID_SDK_ROOT，或放到 ../_tools/ 下。")


def sync_assets():
    www = ANDROID / "assets" / "www"
    if www.exists():
        shutil.rmtree(www)
    www.mkdir(parents=True)
    files = sorted(WEB.iterdir())
    for f in files:
        if f.is_file():
            shutil.copy2(f, www / f.name)
    log(f"== 同步网页资源：{len([f for f in files if f.is_file()])} 个文件 -> android/assets/www")
    models_dst = ANDROID / "assets" / "models"
    if models_dst.exists():
        shutil.rmtree(models_dst)
    if MODELS.exists():
        shutil.copytree(MODELS, models_dst)
        model_files = [p for p in models_dst.rglob("*") if p.is_file()]
        log(f"== 同步模型资源：{len(model_files)} 个文件，{sum(p.stat().st_size for p in model_files)} bytes -> android/assets/models")


def find_ort_aar():
    cands = []
    env = os.environ.get("FIELDKIT_ORT_AAR")
    if env:
        cands.append(Path(env))
    for base in (ANDROID / "libs", WORKSPACE / "_tools" / "ort", ROOT / ".tools" / "ort"):
        if base.exists():
            cands.extend(sorted(base.glob("onnxruntime-android-*.aar")))
    for c in cands:
        if c.exists():
            return c.resolve()
    sys.exit("找不到 onnxruntime-android 的 AAR。请设置 FIELDKIT_ORT_AAR，或把 AAR 放到 ../_tools/ort/ 或 android/libs/ 下。")


def main():
    if not (ANDROID / "version.txt").exists():
        sys.exit("缺少 android/version.txt")
    ver_lines = [x.strip() for x in (ANDROID / "version.txt").read_text(encoding="utf-8").splitlines() if x.strip()]
    version_code, version_name = ver_lines[0], ver_lines[1]

    jdk = find_jdk()
    android_jar = find_android_jar()
    bt = find_build_tools()
    java = jdk / "bin" / ("java.exe" if IS_WIN else "java")
    javac = jdk / "bin" / ("javac.exe" if IS_WIN else "javac")
    keytool = jdk / "bin" / ("keytool.exe" if IS_WIN else "keytool")
    aapt2 = bt / ("aapt2.exe" if IS_WIN else "aapt2")
    d8_jar = bt / "lib" / "d8.jar"
    apksigner_jar = bt / "lib" / "apksigner.jar"
    zipalign = bt / ("zipalign.exe" if IS_WIN else "zipalign")
    for f in (java, javac, keytool, aapt2, d8_jar, apksigner_jar, zipalign):
        if not f.exists():
            sys.exit("工具缺失: " + str(f))

    log("== 环境 ==")
    log(f"  JDK        : {jdk}")
    log(f"  android.jar: {android_jar}")
    log(f"  build-tools: {bt}")
    log(f"  版本       : {version_name} (versionCode={version_code})")

    sync_assets()

    if OUT.exists():
        shutil.rmtree(OUT)
    for d in ("gen", "classes", "dex"):
        (OUT / d).mkdir(parents=True)

    # ---- ONNX Runtime AAR：解出 classes.jar（编译 + dex）和 arm 原生库 ----
    ort_abis = ("arm64-v8a", "armeabi-v7a")
    ort_aar = find_ort_aar()
    ort_dir = OUT / "ort"
    ort_dir.mkdir(parents=True)
    ort_jni_dir = ort_dir / "jni"
    with zipfile.ZipFile(ort_aar) as z:
        z.extract("classes.jar", ort_dir)
        for n in z.namelist():
            if any(n.startswith("jni/" + abi + "/") for abi in ort_abis) and n.endswith(".so"):
                z.extract(n, ort_dir)
    ort_classes_jar = ort_dir / "classes.jar"
    ort_classes_dir = OUT / "ort_classes"
    ort_classes_dir.mkdir(parents=True)
    with zipfile.ZipFile(ort_classes_jar) as z:
        z.extractall(ort_classes_dir)
    ort_sos = []
    for abi in ort_abis:
        abi_sos = sorted((ort_dir / "jni" / abi).glob("*.so"))
        if not abi_sos:
            sys.exit("ORT AAR 中没有找到 " + abi + " 的 .so 原生库")
        for so in abi_sos:
            ort_sos.append((abi, so))
    log(f"== ORT AAR：{ort_aar.name}，classes.jar {ort_classes_jar.stat().st_size} bytes，原生 .so {sum(p.stat().st_size for _, p in ort_sos)} bytes")

    log("== 1/6 编译资源 (aapt2) ==")
    run([aapt2, "compile", "--dir", ANDROID / "res", "-o", OUT / "res.zip"], cwd=ANDROID)
    run([
        aapt2, "link",
        "-o", OUT / "app-unsigned.apk",
        "-I", android_jar,
        "--manifest", ANDROID / "AndroidManifest.xml",
        "-R", OUT / "res.zip",
        "--java", OUT / "gen",
        "--min-sdk-version", "24",
        "--target-sdk-version", "34",
        "--version-code", version_code,
        "--version-name", version_name,
        "--auto-add-overlay",
    ], cwd=ANDROID)

    log("== 2/6 编译 Java ==")
    sources = sorted(list((ANDROID / "src").rglob("*.java")) + list((OUT / "gen").rglob("*.java")))
    (OUT / "sources.txt").write_text("\n".join(str(p).replace("\\", "/") for p in sources), encoding="utf-8")
    run([
        javac, "-source", "11", "-target", "11", "-encoding", "UTF-8",
        "-nowarn", "-Xlint:-options",
        "-classpath", str(android_jar) + os.pathsep + str(ort_classes_jar),
        "-d", OUT / "classes",
        "@" + str(OUT / "sources.txt"),
    ], cwd=ANDROID)

    log("== 3/6 生成 dex (d8) ==")
    classes = sorted(list((OUT / "classes").rglob("*.class")) + list(ort_classes_dir.rglob("*.class")))
    (OUT / "classes.txt").write_text("\n".join(str(p).replace("\\", "/") for p in classes), encoding="utf-8")
    run([
        java, "-cp", d8_jar, "com.android.tools.r8.D8",
        "--release", "--min-api", "24", "--lib", android_jar,
        "--output", OUT / "dex", "@" + str(OUT / "classes.txt"),
    ], cwd=ANDROID)

    log("== 4/6 写入 dex 与 assets ==")
    apk = OUT / "app-unsigned.apk"
    dex_files = sorted((OUT / "dex").glob("*.dex"))
    asset_count = 0
    with zipfile.ZipFile(apk, "a", zipfile.ZIP_DEFLATED) as z:
        for d in dex_files:
            z.write(d, d.name)
        for root, _, files in os.walk(ANDROID / "assets"):
            for f in sorted(files):
                full = Path(root) / f
                arc = full.relative_to(ANDROID).as_posix()
                z.write(full, arc)
                asset_count += 1
        for abi, so in ort_sos:
            z.write(so, "lib/" + abi + "/" + so.name)
    log(f"  dex: {sum(d.stat().st_size for d in dex_files)} bytes, assets: {asset_count} 个文件")

    log("== 5/6 对齐 ==")
    run([zipalign, "-f", "-p", "4", apk, OUT / "app-aligned.apk"], cwd=ANDROID)

    log("== 6/6 签名 ==")
    ks = ANDROID / "debug.keystore"
    if not ks.exists():
        run([
            keytool, "-genkeypair", "-v",
            "-keystore", ks, "-alias", "fieldkit",
            "-storepass", "android", "-keypass", "android",
            "-keyalg", "RSA", "-keysize", "2048", "-validity", "10950",
            "-dname", "CN=FieldKit, OU=Personal, O=FieldKit, L=Beijing, C=CN",
        ], cwd=ANDROID)
    DIST.mkdir(exist_ok=True)
    apk_name = "荒野生存手册.apk"
    out_apk = DIST / apk_name
    run([
        java, "-jar", apksigner_jar, "sign",
        "--ks", ks, "--ks-pass", "pass:android", "--key-pass", "pass:android",
        "--v1-signing-enabled", "true", "--v2-signing-enabled", "true",
        "--out", out_apk,
        OUT / "app-aligned.apk",
    ], cwd=ANDROID)

    log("== 校验 ==")
    run([java, "-jar", apksigner_jar, "verify", "--print-certs", out_apk])
    run([aapt2, "dump", "badging", out_apk])
    log("  SHA-256: " + hashlib.sha256(out_apk.read_bytes()).hexdigest())
    log("完成: " + str(out_apk))


if __name__ == "__main__":
    main()
