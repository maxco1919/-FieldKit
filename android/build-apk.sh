#!/usr/bin/env bash
# 荒野手册 FieldKit — 不依赖 Gradle 的 Android 构建脚本
#
# 依赖：JDK 17 + Android SDK（build-tools;34.0.0、platforms;android-34）
# 工具链位置可通过环境变量指定，默认取仓库上两级的 .tools/：
#   FIELDKIT_TOOLS   工具链根目录（内含 jdk-17.0.2/ 与 sdk/）
#   ANDROID_SDK_ROOT 或 ANDROID_HOME  单独指定 SDK
#   JAVA_HOME        单独指定 JDK
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

# 工具链查找顺序：FIELDKIT_TOOLS > 统一目录 D:/Workbuddy/.tools > 旧工作区 .tools
DEFAULT_TOOLS=""
for cand in \
  "$SCRIPT_DIR/../../../.tools" \
  "$SCRIPT_DIR/../../.tools"; do
  if [ -d "$cand" ]; then
    DEFAULT_TOOLS="$(cd "$cand" && pwd)"
    break
  fi
done
TOOLS="${FIELDKIT_TOOLS:-$DEFAULT_TOOLS}"
if [ -z "$TOOLS" ] || [ ! -d "$TOOLS" ]; then
  echo "找不到 Android 工具链，请设置 FIELDKIT_TOOLS 指向统一工具链目录（如 D:/Workbuddy/.tools）。"
  exit 1
fi
# 兼容两种布局：统一目录（jdk/jdk-17.0.2 + android-sdk）与旧布局（jdk-17.0.2 + sdk）
if [ -d "$TOOLS/android-sdk" ]; then SDK_DEFAULT="$TOOLS/android-sdk"; else SDK_DEFAULT="$TOOLS/sdk"; fi
if [ -d "$TOOLS/jdk/jdk-17.0.2" ]; then JDK_DEFAULT="$TOOLS/jdk/jdk-17.0.2"; else JDK_DEFAULT="$TOOLS/jdk-17.0.2"; fi
SDK="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-$SDK_DEFAULT}}"
[ -n "${JAVA_HOME:-}" ] || export JAVA_HOME="$JDK_DEFAULT"

# Windows 下的工具带后缀，其他平台不带
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*|Windows_NT) EXE=".exe"; BAT=".bat" ;;
  *) EXE=""; BAT="" ;;
esac

BT="$SDK/build-tools/34.0.0"
ANDROID_JAR="$SDK/platforms/android-34/android.jar"
JAVA="$JAVA_HOME/bin/java$EXE"
JAVAC="$JAVA_HOME/bin/javac$EXE"
KEYTOOL="$JAVA_HOME/bin/keytool$EXE"
AAPT2="$BT/aapt2$EXE"
D8="$BT/d8$BAT"
ZIPALIGN="$BT/zipalign$EXE"
APKSIGNER="$BT/apksigner$BAT"

PY=""
for c in python3 python; do
  if command -v "$c" > /dev/null 2>&1; then PY="$c"; break; fi
done

OUT="build"
KS="debug.keystore"
APK_NAME="荒野手册.apk"

# 版本号的唯一真相：version.txt 第一行 versionCode，第二行 versionName
if [ ! -f version.txt ]; then
  echo "  缺少 version.txt（第一行 versionCode，第二行 versionName）"
  exit 1
fi
VERSION_CODE="$(sed -n '1p' version.txt | tr -d '[:space:]')"
VERSION_NAME="$(sed -n '2p' version.txt | tr -d '[:space:]')"
if [ -z "$VERSION_CODE" ] || [ -z "$VERSION_NAME" ]; then
  echo "  version.txt 格式不对"
  exit 1
fi

echo "== 环境检查 =="
missing=""
for f in "$JAVA" "$JAVAC" "$AAPT2" "$ANDROID_JAR"; do
  [ -e "$f" ] || missing="$missing\n    $f"
done
[ -n "$PY" ] || missing="$missing\n    python（用于写入 dex 与 assets）"
if [ -n "$missing" ]; then
  echo -e "  缺少以下依赖：$missing"
  echo "  请设置 FIELDKIT_TOOLS 或 ANDROID_SDK_ROOT / JAVA_HOME 指向正确位置。"
  exit 1
fi
echo "  JDK  : $JAVA_HOME"
echo "  SDK  : $SDK"

echo "== 0/6 同步网页资源 =="
rm -rf assets/www
mkdir -p assets/www
cp ../index.html ../styles.css ../app.js ../data.js ../icon.svg ../manifest.webmanifest assets/www/
echo "  $(ls assets/www | wc -l) 个文件"

echo "== 1/6 清理 =="
rm -rf "$OUT"
mkdir -p "$OUT/gen" "$OUT/classes" "$OUT/dex"

echo "== 2/6 编译资源 (aapt2) =="
"$AAPT2" compile --dir res -o "$OUT/res.zip"
"$AAPT2" link \
  -o "$OUT/app-unsigned.apk" \
  -I "$ANDROID_JAR" \
  --manifest AndroidManifest.xml \
  -R "$OUT/res.zip" \
  --java "$OUT/gen" \
  --min-sdk-version 24 \
  --target-sdk-version 34 \
  --version-code "$VERSION_CODE" \
  --version-name "$VERSION_NAME" \
  --auto-add-overlay

echo "== 3/6 编译 Java =="
find src "$OUT/gen" -name "*.java" > "$OUT/sources.txt"
"$JAVAC" \
  -source 11 -target 11 -encoding UTF-8 -nowarn -Xlint:-options \
  -classpath "$ANDROID_JAR" \
  -d "$OUT/classes" \
  @"$OUT/sources.txt"

echo "== 4/6 生成 dex (d8) =="
find "$OUT/classes" -name "*.class" > "$OUT/classes.txt"
"$D8" --release --min-api 24 --lib "$ANDROID_JAR" \
  --output "$OUT/dex" @"$OUT/classes.txt"

echo "== 5/6 写入 dex 与 assets，并对齐 =="
"$PY" - "$OUT" <<'PY'
import sys, zipfile, os
out = sys.argv[1]
apk = os.path.join(out, "app-unsigned.apk")
dex = os.path.join(out, "dex", "classes.dex")
count = 0
with zipfile.ZipFile(apk, "a", zipfile.ZIP_DEFLATED) as z:
    z.write(dex, "classes.dex")
    # aapt2 link 不会打包 assets/，必须手动写入
    for root, _, files in os.walk("assets"):
        for f in files:
            full = os.path.join(root, f)
            arc = full.replace(os.sep, "/")
            z.write(full, arc)
            count += 1
print("  dex:", os.path.getsize(dex), "bytes, assets:", count, "个文件")
PY
"$ZIPALIGN" -f -p 4 "$OUT/app-unsigned.apk" "$OUT/app-aligned.apk"

echo "== 6/6 签名 =="
# 仓库不包含签名密钥。首次构建自动生成一个本地调试证书；
# 换机器后生成的证书不同，覆盖安装前需先卸载旧版。
if [ ! -f "$KS" ]; then
  "$KEYTOOL" -genkeypair -v \
    -keystore "$KS" -alias fieldkit \
    -storepass android -keypass android \
    -keyalg RSA -keysize 2048 -validity 10950 \
    -dname "CN=FieldKit, OU=Personal, O=FieldKit, L=Beijing, C=CN" > /dev/null 2>&1
  echo "  已生成本地签名证书 debug.keystore（仅本机，不入库）"
fi

mkdir -p ../dist
"$APKSIGNER" sign \
  --ks "$KS" --ks-pass pass:android --key-pass pass:android \
  --v1-signing-enabled true --v2-signing-enabled true \
  --out "../dist/$APK_NAME" \
  "$OUT/app-aligned.apk"

echo "== 校验 =="
"$APKSIGNER" verify --print-certs "../dist/$APK_NAME" | head -4
"$AAPT2" dump badging "../dist/$APK_NAME" | head -6

ls -lh "../dist/$APK_NAME"
echo "完成"
