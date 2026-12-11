import argparse
import json
import os
import shutil
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import package

ADDON = "auto_sync_builds"
DEFAULT_CS2 = "D:/Steam/steamapps/common/Counter-Strike Global Offensive"


def bake(content_dir):
    with open(package.DATA, encoding="utf-8") as f:
        data = json.load(f)
    with open(os.path.join(content_dir, *package.GENERATED.split("/")), "wb") as f:
        f.write(package.data_js(data))


def compile_addon(cs2_root, addon, stage):
    rc = os.path.join(cs2_root, "game", "bin", "win64", "resourcecompiler.exe")
    if not os.path.isfile(rc):
        raise SystemExit(f"resourcecompiler.exe not found: {rc}\nCS2 Workshop Tools를 설치해야 합니다.")
    content_dir = os.path.join(cs2_root, "content", "csgo_addons", addon)
    game_dir = os.path.join(cs2_root, "game", "csgo_addons", addon)

    for d in (content_dir, game_dir):
        shutil.rmtree(os.path.join(d, "panorama"), ignore_errors=True)
    stage(content_dir)
    os.makedirs(game_dir, exist_ok=True)

    cmd = [rc, "-r", "-i", os.path.join(content_dir, "panorama", "*").replace("\\", "/")]
    res = subprocess.run(cmd, capture_output=True, text=True, errors="replace", cwd=os.path.dirname(rc))
    print("\n".join(line for line in res.stdout.splitlines() if "OK:" in line or "fail" in line.lower()))
    if res.returncode != 0:
        print(res.stdout[-4000:], res.stderr[-4000:])
        raise SystemExit(f"resourcecompiler failed ({res.returncode})")
    return game_dir


def compile_sources(cs2_root):
    def stage(content_dir):
        shutil.copytree(os.path.join(package.SRC, "panorama"), os.path.join(content_dir, "panorama"))
        bake(content_dir)
    return compile_addon(cs2_root, ADDON, stage)


def save_compiled(game_dir):
    shutil.rmtree(os.path.join(package.COMPILED, "panorama"), ignore_errors=True)
    for root, _dirs, files in os.walk(os.path.join(game_dir, "panorama")):
        for n in files:
            if n.endswith("_c"):
                src = os.path.join(root, n)
                dst = os.path.join(package.COMPILED, os.path.relpath(src, game_dir))
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                shutil.copyfile(src, dst)
    package.write_sources()
    print("updated mod/compiled (commit it)")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tools", default=DEFAULT_CS2, help="CS2 install with Workshop Tools")
    args = ap.parse_args()

    save_compiled(compile_sources(args.tools))
    package.check_compiled()


if __name__ == "__main__":
    main()
