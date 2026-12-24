#!/usr/bin/env python3
"""Build legal test fixtures from the homebrew bundled in pspautotests.

Produces small ISO9660 images whose DISC_ID we control, plus an optional
large image with an incompressible-looking filler file, so that ISO loading
and texture replacement can be tested without any commercial game.
"""
import argparse
import struct
import zlib
from pathlib import Path

SECTOR = 2048


def both16(v):
    return struct.pack("<H", v) + struct.pack(">H", v)


def both32(v):
    return struct.pack("<I", v) + struct.pack(">I", v)


def make_sfo(entries):
    """entries: {key: str | int}. Keys must be written in sorted order."""
    keys, data, index = b"", b"", b""
    for key in sorted(entries):
        value = entries[key]
        if isinstance(value, int):
            fmt, raw = 0x0404, struct.pack("<I", value)
            max_len = 4
        else:
            fmt, raw = 0x0204, value.encode() + b"\0"
            max_len = (len(raw) + 3) & ~3
        index += struct.pack("<HHIII", len(keys), fmt, len(raw), max_len, len(data))
        keys += key.encode() + b"\0"
        data += raw.ljust(max_len, b"\0")
    keys = keys.ljust((len(keys) + 3) & ~3, b"\0")
    key_off = 20 + len(index)
    return struct.pack("<4sIIII", b"\0PSF", 0x0101, key_off, key_off + len(keys), len(entries)) + index + keys + data


def dir_record(name, extent, size, is_dir):
    length = 33 + len(name) + (1 - len(name) % 2)
    rec = bytes([length, 0]) + both32(extent) + both32(size) + bytes([126, 1, 1, 0, 0, 0, 0])
    rec += bytes([2 if is_dir else 0, 0, 0]) + both16(1) + bytes([len(name)]) + name
    return rec.ljust(length, b"\0")


def write_iso(path, tree, filler_bytes=0):
    """tree: nested dict of name -> bytes | dict. filler goes to /FILLER.DAT."""
    dirs = []  # (node, parent index, name)

    def collect(node, parent, name):
        index = len(dirs)
        dirs.append((node, parent, name))
        for child, value in sorted(node.items()):
            if isinstance(value, dict):
                collect(value, index, child)

    tree = dict(tree)
    if filler_bytes:
        tree["FILLER.DAT"] = None
    collect(tree, 0, "")
    order = {id(node): i for i, (node, _, _) in enumerate(dirs)}
    # 16 system sectors, PVD, terminator, L path table, M path table, then dirs.
    dir_extent = [20 + i for i in range(len(dirs))]
    cursor = 20 + len(dirs)
    files = {}
    for i, (node, _, _) in enumerate(dirs):
        for name, value in sorted(node.items()):
            if isinstance(value, dict):
                continue
            size = filler_bytes if value is None else len(value)
            files[(i, name)] = (cursor, size, value)
            cursor += (size + SECTOR - 1) // SECTOR
    total = cursor

    tables = {}
    for endian in "<>":
        table = b""
        for i, (_, parent, name) in enumerate(dirs):
            raw = name.encode() or b"\0"
            table += bytes([len(raw), 0]) + struct.pack(endian + "IH", dir_extent[i], parent + 1) + raw + (b"\0" if len(raw) % 2 else b"")
        tables[endian] = table

    pvd = b"\x01CD001\x01\0" + b" " * 32 + b"PSPWEBHDTEST".ljust(32) + bytes(8) + both32(total) + bytes(32)
    pvd += both16(1) + both16(1) + both16(SECTOR) + both32(len(tables["<"]))
    pvd += struct.pack("<II", 18, 0) + struct.pack(">II", 19, 0)
    pvd += dir_record(b"\0", dir_extent[0], SECTOR, True)
    pvd = pvd.ljust(881, b" ") + b"\x01"

    with open(path, "wb") as out:
        def put(sector, data):
            out.seek(sector * SECTOR)
            out.write(data)
        put(16, pvd.ljust(SECTOR, b"\0"))
        put(17, b"\xffCD001\x01".ljust(SECTOR, b"\0"))
        put(18, tables["<"])
        put(19, tables[">"])
        for i, (node, parent, _) in enumerate(dirs):
            data = dir_record(b"\0", dir_extent[i], SECTOR, True) + dir_record(b"\1", dir_extent[parent], SECTOR, True)
            for name, value in sorted(node.items()):
                if isinstance(value, dict):
                    data += dir_record(name.encode(), dir_extent[order[id(value)]], SECTOR, True)
                else:
                    extent, size, _ = files[(i, name)]
                    data += dir_record(name.encode(), extent, size, False)
            assert len(data) <= SECTOR
            put(dir_extent[i], data.ljust(SECTOR, b"\0"))
        for extent, size, value in files.values():
            if value is not None:
                put(extent, value)
            else:
                # Non-zero 1 MiB pattern: defeats sparse files, stays quick to write.
                block = bytes((n * 31 + 7) & 255 for n in range(4096)) * 256
                out.seek(extent * SECTOR)
                left = size
                while left > 0:
                    out.write(block[:min(left, len(block))])
                    left -= len(block)
        out.truncate(total * SECTOR)


def write_cso(iso, out):
    raw = Path(iso).read_bytes()
    index, blocks, position = [], [], 24 + 4 * (len(raw) // SECTOR + 1)
    for offset in range(0, len(raw), SECTOR):
        packer = zlib.compressobj(9, zlib.DEFLATED, -15)
        block = raw[offset:offset + SECTOR]
        packed = packer.compress(block) + packer.flush()
        stored = len(packed) >= SECTOR
        index.append(position | (0x80000000 if stored else 0))
        blocks.append(block if stored else packed)
        position += len(blocks[-1])
    index.append(position)
    header = struct.pack("<4sIQIBBH", b"CISO", 24, len(raw), SECTOR, 1, 0, 0)
    Path(out).write_bytes(header + struct.pack(f"<{len(index)}I", *index) + b"".join(blocks))


def pbp_section(data, index):
    offsets = struct.unpack_from("<8I", data, 8)
    end = offsets[index + 1] if index < 7 else len(data)
    return data[offsets[index]:end]


def build(source, out, disc_id, title, filler=0):
    raw = Path(source).read_bytes()
    program = pbp_section(raw, 6) if raw[:4] == b"\0PBP" else raw
    sfo = make_sfo({
        "BOOTABLE": 1, "CATEGORY": "UG", "DISC_ID": disc_id, "DISC_NUMBER": 1, "DISC_TOTAL": 1,
        "DISC_VERSION": "1.00", "PARENTAL_LEVEL": 1, "PSP_SYSTEM_VER": "1.00", "REGION": 0x8000, "TITLE": title,
    })
    write_iso(out, {
        "PSP_GAME": {"PARAM.SFO": sfo, "SYSDIR": {"EBOOT.BIN": program}},
        "UMD_DATA.BIN": f"{disc_id[:4]}-{disc_id[4:]}|0000000000000001|0001|G".encode().ljust(48),
    }, filler)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source")
    parser.add_argument("out")
    parser.add_argument("--id", default="TEST00001")
    parser.add_argument("--title", default="Web HD fixture")
    parser.add_argument("--filler-mb", type=int, default=0)
    parser.add_argument("--cso", help="also write a CSO copy here")
    a = parser.parse_args()
    build(a.source, a.out, a.id, a.title, a.filler_mb * 1024 * 1024)
    if a.cso:
        write_cso(a.out, a.cso)
