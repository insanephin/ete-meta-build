import os
import struct
import zlib

SIG = 0x55AA1234
EMBEDDED = 0x7FFF
ENTRY = struct.Struct("<IHHIIH")


def read_index(path):
    with open(path, "rb") as f:
        sig, ver, tree_size = struct.unpack("<III", f.read(12))
        if sig != SIG:
            raise ValueError(f"not a vpk: {path}")
        header = 28 if ver == 2 else 12
        f.seek(header)
        tree = f.read(tree_size)

    pos = 0

    def cstr():
        nonlocal pos
        end = tree.index(b"\0", pos)
        s = tree[pos:end].decode("utf-8", "replace")
        pos = end + 1
        return s

    entries = {}
    while ext := cstr():
        while d := cstr():
            while name := cstr():
                _crc, pre_len, arc, off, ln, _term = ENTRY.unpack_from(tree, pos)
                pos += ENTRY.size
                pre = tree[pos:pos + pre_len]
                pos += pre_len
                d2 = d.strip()
                full = (f"{d2}/" if d2 else "") + name + (f".{ext}" if ext.strip() else "")
                entries[full] = (arc, off, ln, pre)
    return entries, header + tree_size


def read_file(path, entry, data_start):
    arc, off, ln, pre = entry
    if ln == 0:
        return pre
    if arc == EMBEDDED:
        fn, base = path, data_start
    else:
        fn, base = path.replace("_dir.vpk", f"_{arc:03d}.vpk"), 0
    with open(fn, "rb") as f:
        f.seek(base + off)
        return pre + f.read(ln)


def pack(src_dir, out_path):
    files = {}
    for root, _dirs, names in os.walk(src_dir):
        for n in names:
            full = os.path.join(root, n)
            files[os.path.relpath(full, src_dir).replace("\\", "/")] = full

    tree = {}
    for rel in sorted(files):
        d, _, base = rel.rpartition("/")
        name, dot, ext = base.rpartition(".")
        if not dot:
            name, ext = base, " "
        tree.setdefault(ext, {}).setdefault(d or " ", []).append((name, rel))

    data = bytearray()
    tree_bytes = bytearray()
    for ext in sorted(tree):
        tree_bytes += ext.encode() + b"\0"
        for d in sorted(tree[ext]):
            tree_bytes += d.encode() + b"\0"
            for name, rel in tree[ext][d]:
                with open(files[rel], "rb") as f:
                    blob = f.read()
                tree_bytes += name.encode() + b"\0"
                tree_bytes += ENTRY.pack(zlib.crc32(blob), 0, EMBEDDED, len(data), len(blob), 0xFFFF)
                data += blob
            tree_bytes += b"\0"
        tree_bytes += b"\0"
    tree_bytes += b"\0"

    header = struct.pack("<IIIIIII", SIG, 2, len(tree_bytes), 0, 0, 0, 0)
    with open(out_path, "wb") as f:
        f.write(header + tree_bytes + data)
    return sorted(files)
