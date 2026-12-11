import argparse
import os
import re
import shutil
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_mod
import package
import vpk

ADDON = "auto_sync_builds_test"
PAK = "pak89_dir.vpk"
OUT = os.path.join(package.DIST, "test")
BACKUP = os.path.join(OUT, "backup")
DEFAULT_DEADLOCK = "D:/Steam/steamapps/common/Deadlock"
RELEASE_MARK = "panorama/scripts/asb/asb_main.vjs_c"
TEST_MARK = "panorama/scripts/asbt/asbt_main.vjs_c"
LAYOUT = "panorama/layout/citadel_ui_build_selector.xml"
RELEASE_LABEL = 'text="메타 빌드"'
TEST_LABEL = 'text="메타 빌드 (테스트)"'
WORKTREE = "."
COMPILED_EXT = {".xml": ".vxml_c", ".css": ".vcss_c", ".js": ".vjs_c"}
BOOT = """
var ASBT_BOOT = function () {
    try { ASB.Init(); } catch (e) { $.Msg("[ASBT] release tab failed to start: " + e); }
    ASBT.Init();
};
"""


def rename(text):
    text = re.sub(r"\bAsb(?!TabMyBuilds\b|TabPublicBuilds\b)", "AsbT", text)
    text = re.sub(r"\bASB(?![0-9A-Za-z])", "ASBT", text)
    return re.sub(r"\basb(?=[_/])", "asbt", text)


def git(*args):
    return subprocess.run(["git", *args], cwd=package.ROOT, capture_output=True, check=True).stdout


def check_ref(ref):
    if ref.startswith("-"):
        raise SystemExit(f"잘못된 git ref: {ref}")
    return ref


def latest_tag():
    tags = git("tag", "--list", "v*", "--sort=-version:refname").decode().split()
    if not tags:
        raise SystemExit("v* 릴리스 태그가 없습니다. git fetch --tags 후 다시 실행하세요.")
    return check_ref(tags[0])


def source_files(ref):
    if ref == WORKTREE:
        out = {}
        for root, _dirs, names in os.walk(os.path.join(package.SRC, "panorama")):
            for n in names:
                full = os.path.join(root, n)
                out[os.path.relpath(full, package.SRC).replace("\\", "/")] = package.read(full)
        return out
    names = git("ls-tree", "-r", "--name-only", ref, "mod/src/panorama").decode().split()
    return {n[len("mod/src/"):]: git("show", f"{ref}:{n}") for n in names}


def text(blob):
    return package.lf(blob).decode("utf-8")


def block(lines, panel_id):
    start = next((i for i, l in enumerate(lines) if f'id="{panel_id}"' in l), None)
    if start is None:
        raise SystemExit(f"레이아웃에서 {panel_id} 를 찾지 못했습니다.")
    indent = lines[start][:len(lines[start]) - len(lines[start].lstrip())]
    end = next((i for i in range(start + 1, len(lines)) if lines[i] == indent + "</Panel>"), None)
    if end is None:
        raise SystemExit(f"레이아웃에서 {panel_id} 의 끝을 찾지 못했습니다.")
    return start, end + 1


def insert_before(lines, marker, new):
    at = next((i for i, l in enumerate(lines) if marker in l), None)
    if at is None:
        raise SystemExit(f"레이아웃에서 {marker} 를 찾지 못했습니다.")
    lines[at:at] = new


def merge_layout(release, current):
    rel = release.split("\n")
    lines = rename(current).split("\n")

    s, e = block(lines, "AsbTTabCommunity")
    tab = lines[s:e]
    if sum(RELEASE_LABEL in l for l in tab) != 1:
        raise SystemExit(f"테스트 탭 이름({RELEASE_LABEL})을 찾지 못했습니다.")
    lines[s:e] = [l.replace(RELEASE_LABEL, TEST_LABEL) for l in tab]

    for kind in ("styles", "scripts"):
        own = [l for l in rel if f"file://{{resources}}/{kind}/asb/" in l]
        if not own:
            raise SystemExit(f"릴리스 레이아웃에 {kind}/asb include 가 없습니다.")
        insert_before(lines, f"file://{{resources}}/{kind}/asbt/", own)
    for release_id, test_id in (("AsbTabCommunity", "AsbTTabCommunity"), ("AsbCommunity", "AsbTCommunity")):
        s, e = block(rel, release_id)
        insert_before(lines, f'id="{test_id}"', rel[s:e])

    out = "\n".join(lines)
    if out.count('onload="ASBT.Init()"') != 1:
        raise SystemExit('레이아웃의 onload="ASB.Init()" 를 하나만 찾아야 합니다.')
    return out.replace('onload="ASBT.Init()"', 'onload="ASBT_BOOT()"')


def stage(content_dir, release_ref, data):
    release = source_files(release_ref)
    current = source_files(WORKTREE)
    files = {}
    for rel_path, blob in release.items():
        if rel_path != LAYOUT:
            files[rel_path] = blob
    for rel_path, blob in current.items():
        if rel_path == LAYOUT:
            continue
        body = rename(text(blob))
        if rel_path.endswith("asb/asb_main.js"):
            body += BOOT
        files[rename(rel_path)] = body.encode("utf-8")
    files[LAYOUT] = merge_layout(text(release[LAYOUT]), text(current[LAYOUT])).encode("utf-8")

    baked = package.data_js(data)
    prefix = b"var ASB_BAKED = "
    if not baked.startswith(prefix):
        raise SystemExit("data_js 형식이 예상과 다릅니다.")
    files[package.GENERATED] = baked
    files[rename(package.GENERATED)] = b"var ASBT_BAKED = " + baked[len(prefix):]

    for rel_path, blob in files.items():
        dst = os.path.join(content_dir, *rel_path.split("/"))
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        with open(dst, "wb") as f:
            f.write(blob)
    return sorted(files)


def build(cs2_root, release_ref, out_dir):
    data = package.load_data()
    staged = []
    game_dir = build_mod.compile_addon(cs2_root, ADDON, lambda d: staged.extend(stage(d, release_ref, data)))
    expected = [os.path.splitext(p)[0] + COMPILED_EXT[os.path.splitext(p)[1]] for p in staged]
    with tempfile.TemporaryDirectory(prefix="asb_test_pkg_") as tmp:
        for p in expected:
            src = os.path.join(game_dir, *p.split("/"))
            if not os.path.isfile(src):
                raise SystemExit(f"컴파일 결과가 없습니다: {p}")
            dst = os.path.join(tmp, *p.split("/"))
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copyfile(src, dst)
        os.makedirs(out_dir, exist_ok=True)
        out_vpk = os.path.join(out_dir, PAK)
        vpk.pack(tmp, out_vpk)
    print(f"release {release_ref} + working tree, post_updated {data['post_updated']} -> {out_vpk}")
    return out_vpk


def addons_dir(deadlock):
    d = os.path.join(deadlock, "game", "citadel", "addons")
    if not os.path.isdir(d):
        raise SystemExit(f"addons 폴더가 없습니다: {d}")
    return d


def our_slots(addons):
    out = []
    for n in sorted(os.listdir(addons)):
        if not re.fullmatch(r"pak\d\d_dir\.vpk", n):
            continue
        try:
            entries, _ = vpk.read_index(os.path.join(addons, n))
        except Exception:
            continue
        if RELEASE_MARK in entries:
            out.append((n, TEST_MARK in entries))
    return out


def one_slot(addons):
    slots = our_slots(addons)
    if len(slots) != 1:
        raise SystemExit(f"{addons} 에 메타 빌드 VPK가 정확히 하나 있어야 합니다. 찾은 것: {[n for n, _ in slots] or '없음'}")
    return slots[0]


def install(test_vpk, deadlock):
    addons = addons_dir(deadlock)
    name, is_test = one_slot(addons)
    target = os.path.join(addons, name)
    backup = os.path.join(BACKUP, name)
    if not is_test:
        if os.path.exists(backup):
            raise SystemExit(f"백업이 이미 있습니다({backup}). 확인 후 지우거나 --uninstall 을 실행하세요.")
        os.makedirs(BACKUP, exist_ok=True)
        shutil.copyfile(target, backup)
    elif not os.path.exists(backup):
        raise SystemExit(f"{name} 은(는) 이미 테스트 빌드인데 {BACKUP} 에 백업이 없습니다.")
    shutil.copyfile(test_vpk, target)
    print(f"installed the test build as addons/{name} (release kept in {backup})")
    print("restart Deadlock; afterwards run: python tools/test_variant.py --uninstall")


def uninstall(deadlock):
    addons = addons_dir(deadlock)
    name, is_test = one_slot(addons)
    backup = os.path.join(BACKUP, name)
    if not is_test:
        raise SystemExit(f"addons/{name} 은(는) 이미 정규판입니다.")
    if not os.path.exists(backup):
        raise SystemExit(f"{BACKUP} 에 {name} 백업이 없습니다.")
    shutil.copyfile(backup, os.path.join(addons, name))
    os.remove(backup)
    print(f"restored the release as addons/{name}; restart Deadlock")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tools", default=build_mod.DEFAULT_CS2, help="CS2 install with Workshop Tools")
    ap.add_argument("--release", help="git ref for the release tab (default: latest v* tag, '.' = working tree)")
    ap.add_argument("--out", default=OUT)
    ap.add_argument("--emit", metavar="DIR", help="only write the merged sources to DIR")
    ap.add_argument("--deadlock", default=DEFAULT_DEADLOCK, help="Deadlock install folder")
    ap.add_argument("--install", action="store_true", help="build, then swap the test build in for the installed release")
    ap.add_argument("--uninstall", action="store_true", help="put the installed release back")
    args = ap.parse_args()
    if args.uninstall:
        uninstall(args.deadlock)
        return
    release_ref = check_ref(args.release) if args.release else latest_tag()
    if args.emit:
        for p in stage(args.emit, release_ref, package.load_data()):
            print(p)
        return
    out_vpk = build(args.tools, release_ref, args.out)
    if args.install:
        install(out_vpk, args.deadlock)


if __name__ == "__main__":
    main()
