"""exe 빌드 + 배포용 zip 만들기. 저장소 어디서 실행해도 됨.

    python -m pip install pyinstaller      # 처음 한 번
    python tools/release.py                # exe 빌드 → zip
    python tools/release.py --no-build     # build/dist 에 이미 있는 exe 로 zip 만 다시

결과: dist/토마곰김프대시보드_v{버전}.zip
  토마곰 김프 대시보드/
    토마곰김프대시보드.exe
    설치가이드.txt                 ← pkg/guide.txt
    소스코드(파이썬 실행용)/       ← app/, build/ 일부, pkg/*.bat (받는 사람이 직접 빌드·실행할 때)

버전을 올릴 때는 app/tomagom.py 의 VERSION, build/version_info.txt (두 곳), pkg/guide.txt 머리말을 같이 바꿀 것.
"""
import argparse
import os
import re
import shutil
import subprocess
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NAME = "토마곰김프대시보드"
FOLDER = "토마곰 김프 대시보드"
SRC = "소스코드(파이썬 실행용)"


def j(*p):
    return os.path.join(ROOT, *p)


def version():
    s = open(j("app", "tomagom.py"), encoding="utf-8").read()
    ver = re.search(r'^VERSION = "([^"]+)"', s, re.M).group(1)
    vi = open(j("build", "version_info.txt"), encoding="utf-8").read()
    if f"'{ver}'" not in vi and f"'{ver}.0'" not in vi:
        sys.exit(f"build/version_info.txt 의 버전이 {ver} 와 다릅니다. 먼저 맞춰 주세요.")
    return ver


def build():
    cmd = [sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean", "--onefile", "--console",
           "--name", NAME, "--icon", j("build", "icon.ico"), "--version-file", j("build", "version_info.txt"),
           "--add-data", j("app", "web") + os.pathsep + "web", "--paths", j("app"),
           "--distpath", j("build", "dist"), "--workpath", j("build", "work"), "--specpath", j("build", "work"),
           j("app", "tomagom.py")]
    subprocess.run(cmd, check=True)


def package(ver, out_dir):
    exe = j("build", "dist", NAME + ".exe")
    if not os.path.exists(exe):
        sys.exit("build/dist 에 exe 가 없습니다. --no-build 없이 실행하세요.")
    # 실행해 본 dist 폴더(data/ 에 설정·키가 있을 수 있음)를 건드리지 않도록 따로 모아서 압축
    stage = os.path.join(out_dir, "_stage")
    if os.path.isdir(stage):
        shutil.rmtree(stage)
    top = os.path.join(stage, FOLDER)
    src = os.path.join(top, SRC)
    os.makedirs(os.path.join(src, "build"))
    shutil.copy2(exe, top)
    g = open(j("pkg", "guide.txt"), "rb").read()
    with open(os.path.join(top, "설치가이드.txt"), "wb") as f:   # 메모장이 한글을 바로 읽도록 BOM 붙임
        f.write(g if g.startswith(b"\xef\xbb\xbf") else b"\xef\xbb\xbf" + g)
    for f in ("build_exe.bat", "run_python.bat"):
        shutil.copy2(j("pkg", f), src)
    shutil.copytree(j("app"), os.path.join(src, "app"), ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
    for f in ("icon.ico", "make_icon.py", "version_info.txt"):
        shutil.copy2(j("build", f), os.path.join(src, "build"))

    zpath = os.path.join(out_dir, f"{NAME}_v{ver}.zip")
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as z:
        for base, _, files in os.walk(stage):
            for f in sorted(files):
                full = os.path.join(base, f)
                z.write(full, os.path.relpath(full, stage).replace(os.sep, "/"))
    shutil.rmtree(stage)
    return zpath


def main():
    ap = argparse.ArgumentParser(description="토마곰 김프 대시보드 exe 빌드·zip")
    ap.add_argument("--no-build", action="store_true", help="빌드 없이 build/dist 의 exe 로 zip 만")
    ap.add_argument("--out", default=j("dist"), help="zip 을 둘 폴더 (기본: dist)")
    a = ap.parse_args()
    ver = version()
    if not a.no_build:
        build()
    os.makedirs(a.out, exist_ok=True)
    z = package(ver, a.out)
    print(f"완료: {z}  ({os.path.getsize(z):,} bytes)")


if __name__ == "__main__":
    main()
