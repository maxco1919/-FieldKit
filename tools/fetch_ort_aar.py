#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""下载构建识物模块所需的 ONNX Runtime Android AAR。

保存到 android/libs/onnxruntime-android-1.18.0.aar 并校验 SHA-256。
"""
import hashlib
import pathlib
import sys
import urllib.request

URL = ("https://repo1.maven.org/maven2/com/microsoft/onnxruntime/"
       "onnxruntime-android/1.18.0/onnxruntime-android-1.18.0.aar")
SHA256 = "c65855589c61b24d8a8cc821ac2f511f63ea2767150a56d94fb7ba2aad145458"
ROOT = pathlib.Path(__file__).resolve().parent.parent
DEST = ROOT / "android" / "libs" / "onnxruntime-android-1.18.0.aar"


def main():
    DEST.parent.mkdir(parents=True, exist_ok=True)
    if DEST.exists() and hashlib.sha256(DEST.read_bytes()).hexdigest() == SHA256:
        print("已存在且校验通过:", DEST)
        return
    print("下载:", URL)
    req = urllib.request.Request(URL, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=300) as r, open(DEST, "wb") as f:
        while True:
            b = r.read(1 << 20)
            if not b:
                break
            f.write(b)
    got = hashlib.sha256(DEST.read_bytes()).hexdigest()
    if got != SHA256:
        DEST.unlink(missing_ok=True)
        sys.exit("SHA-256 不匹配: " + got)
    print("完成:", DEST, DEST.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
