import argparse
import hashlib
import json
import os
import re
import shutil
import struct
import sys
import tempfile
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import vpk

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "mod", "src")
COMPILED = os.path.join(ROOT, "mod", "compiled")
SOURCES = os.path.join(COMPILED, "sources.json")
DATA = os.path.join(ROOT, "data", "builds.json")
DIST = os.path.join(ROOT, "dist")
GENERATED = "panorama/scripts/asb/asb_data.js"
DATA_PATH = "panorama/scripts/asb/asb_data.vjs_c"
MAIN_SRC = "panorama/scripts/asb/asb_main.js"
MAIN_COMPILED = "panorama/scripts/asb/asb_main.vjs_c"
PAK = "pak90_dir.vpk"
ZIP = "ete-meta-build.zip"
OFFLINE_ZIP = "ete-meta-build-offline.zip"
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def data_js(data, offline=False):
    if data is None:
        return b"var ASB_BAKED = null;\n"
    literal = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    literal = literal.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
    js = f"var ASB_BAKED = {literal};\n"
    if offline:
        js += "var ASB_OFFLINE = true;\n"
    return js.encode("utf-8")


def locate_data_block(resource):
    _size, _hdr, _ver, block_off, block_count = struct.unpack_from("<IHHII", resource, 0)
    entry = 8 + block_off + (block_count - 1) * 12
    kind = resource[entry:entry + 4]
    rel, size = struct.unpack_from("<II", resource, entry + 4)
    start = entry + 4 + rel
    if kind != b"DATA" or start + size != len(resource):
        raise ValueError("unexpected resource layout")
    return entry, start


def data_block(resource):
    return resource[locate_data_block(resource)[1]:]


def replace_data_block(resource, new_data):
    entry, start = locate_data_block(resource)
    out = bytearray(resource[:start] + new_data)
    struct.pack_into("<I", out, 0, len(out))
    struct.pack_into("<I", out, entry + 8, len(new_data))
    return bytes(out)


def lf(blob):
    return blob.replace(b"\r\n", b"\n")


def read(path):
    with open(path, "rb") as f:
        return f.read()


def source_hashes():
    out = {}
    for root, _dirs, names in os.walk(os.path.join(SRC, "panorama")):
        for n in names:
            full = os.path.join(root, n)
            rel = os.path.relpath(full, SRC).replace("\\", "/")
            out[rel] = hashlib.sha256(lf(read(full))).hexdigest()
    return dict(sorted(out.items()))


def write_sources():
    with open(SOURCES, "w", encoding="utf-8", newline="\n") as f:
        json.dump(source_hashes(), f, indent=1)
        f.write("\n")


def check_compiled():
    try:
        with open(SOURCES, encoding="utf-8") as f:
            recorded = json.load(f)
    except FileNotFoundError:
        raise SystemExit("mod/compiled/sources.json 이 없습니다. 로컬에서 tools/build_mod.py 를 실행해 커밋하세요.")
    current = source_hashes()
    stale = sorted(k for k in recorded.keys() | current.keys() if recorded.get(k) != current.get(k))
    if stale:
        raise SystemExit("mod/compiled 가 mod/src 와 다릅니다 (로컬에서 tools/build_mod.py 실행 후 커밋):\n  "
                         + "\n  ".join(stale))
    if lf(read(os.path.join(SRC, MAIN_SRC))) not in lf(read(os.path.join(COMPILED, MAIN_COMPILED))):
        raise SystemExit(f"{MAIN_COMPILED} 안의 소스가 {MAIN_SRC} 와 다릅니다.")


def load_data():
    with open(DATA, encoding="utf-8") as f:
        data = json.load(f)
    heroes = data.get("heroes")
    if data.get("schema") != 2 or not isinstance(heroes, list) or not heroes:
        raise SystemExit("data/builds.json 형식이 schema 2 가 아닙니다.")
    if not isinstance(data.get("post_updated"), str) or not DATE.match(data["post_updated"]):
        raise SystemExit(f"data/builds.json post_updated 가 YYYY-MM-DD 가 아닙니다: {data.get('post_updated')!r}")
    for h in heroes:
        if not h.get("hero") or not isinstance(h.get("name_ko"), str) or not h["name_ko"] or not isinstance(h.get("builds"), list):
            raise SystemExit(f"data/builds.json 영웅 항목이 잘못되었습니다: {h.get('hero')!r}")
        if h.get("note") is not None and not isinstance(h["note"], str):
            raise SystemExit(f"data/builds.json 노트가 문자열이 아닙니다: {h['hero']!r}")
        for b in h["builds"]:
            if type(b.get("id")) is not int or not isinstance(b.get("name"), str):
                raise SystemExit(f"data/builds.json 빌드 항목이 잘못되었습니다: {h['hero']} {b!r}")
    return data


def build_vpk(js, out_vpk):
    os.makedirs(os.path.dirname(out_vpk), exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="asb_pkg_") as tmp:
        shutil.copytree(os.path.join(COMPILED, "panorama"), os.path.join(tmp, "panorama"))
        target = os.path.join(tmp, *DATA_PATH.split("/"))
        blob = replace_data_block(read(target), js)
        with open(target, "wb") as f:
            f.write(blob)
        vpk.pack(tmp, out_vpk)

    ents, ds = vpk.read_index(out_vpk)
    if data_block(vpk.read_file(out_vpk, ents[DATA_PATH], ds)) != js:
        raise SystemExit(f"패키징한 VPK의 데이터가 예상과 다릅니다: {out_vpk}")
    return out_vpk


def package(out_dir):
    check_compiled()
    data = load_data()
    os.makedirs(out_dir, exist_ok=True)
    online = build_vpk(data_js(None), os.path.join(out_dir, PAK))
    offline = build_vpk(data_js(data, offline=True), os.path.join(out_dir, "offline", PAK))
    for out_vpk, name in ((online, ZIP), (offline, OFFLINE_ZIP)):
        with zipfile.ZipFile(os.path.join(out_dir, name), "w", zipfile.ZIP_DEFLATED) as z:
            z.write(out_vpk, PAK)

    updated = data["post_updated"]
    n_heroes = len(data["heroes"])
    n_builds = sum(len(h["builds"]) for h in data["heroes"])
    with open(os.path.join(out_dir, "notes.md"), "w", encoding="utf-8", newline="\n") as f:
        f.write(f"Deadlock 종료 후 zip 안의 `{PAK}`를 `Deadlock/game/citadel/addons/`에 넣으세요. 둘 중 하나만 설치합니다.\n\n"
                f"- `{ZIP}` (일반): 빌드 브라우저를 열 때 GitHub Pages(insanephin.github.io)에서 최신 빌드 목록을 불러옵니다. "
                "빌드 목록이 바뀌어도 모드를 다시 받을 필요가 없습니다.\n"
                f"- `{OFFLINE_ZIP}` (오프라인): 빌드 목록이 모드에 들어 있고 인터넷에 접속하지 않습니다. "
                f"메타 빌드 갱신일 {updated}, 영웅 {n_heroes}명, 빌드 {n_builds}개.\n")
    print(f"post_updated {updated}: {n_heroes} heroes, {n_builds} builds -> {ZIP}, {OFFLINE_ZIP} in {out_dir}")
    return online, offline


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=DIST)
    ap.add_argument("--check", action="store_true", help="only check that mod/compiled matches mod/src")
    args = ap.parse_args()
    if args.check:
        check_compiled()
        print("mod/compiled is up to date")
    else:
        package(args.out)


if __name__ == "__main__":
    main()
