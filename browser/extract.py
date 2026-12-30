#!/usr/bin/env python3
"""Reads what the browser build needs from your own disc image: the boot executable
(build/disc/SCUS_971.99) and Veldin's level program (config/us/overlays/level_00). Both are checked
against pinned SHA-256 values, and both paths are ignored by git.

Usage: python3 browser/extract.py [disc.iso]    (default: the first dumps/*.iso)
"""
import hashlib
import importlib.util
import pathlib
import struct
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
ELF = ROOT / 'build' / 'disc' / 'SCUS_971.99'
ELF_SHA = 'e050581032e4bb3f20341307da5b69b76f1574910519155380ea771e55c3c0c9'
SECTOR = 2048


def read_boot_elf(iso):
    with iso.open('rb') as disc:
        def read(sector, size):
            disc.seek(sector * SECTOR)
            return disc.read(size)

        volume = read(16, SECTOR)
        if volume[:6] != b'\x01CD001':
            sys.exit(f'{iso.name} is not an ISO 9660 image.')
        directory = read(*struct.unpack_from('<I4xI', volume, 158))
        at = 0
        while at < len(directory):
            length = directory[at]
            if length == 0:
                at = (at // SECTOR + 1) * SECTOR
                continue
            name = directory[at + 33:at + 33 + directory[at + 32]]
            if name == b'SCUS_971.99;1':
                return read(*struct.unpack_from('<I4xI', directory, at + 2))
            at += length
    sys.exit(f'{iso.name} has no SCUS_971.99: the USA (NTSC-U) release is needed.')


def main():
    images = [pathlib.Path(sys.argv[1])] if len(sys.argv) > 1 else sorted((ROOT / 'dumps').glob('*.iso'))
    if not images or not images[0].is_file():
        sys.exit('No disc image. Put your USA Ratchet & Clank .iso in dumps/, or name it: python3 browser/extract.py disc.iso')
    iso = images[0]
    elf = read_boot_elf(iso)
    if hashlib.sha256(elf).hexdigest() != ELF_SHA:
        sys.exit(f'{iso.name}: SCUS_971.99 is not the supported release.')
    ELF.parent.mkdir(parents=True, exist_ok=True)
    ELF.write_bytes(elf)

    spec = importlib.util.spec_from_file_location('overlay_extract', ROOT / 'scripts' / 'overlay-extract.py')
    overlays = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(overlays)
    overlays.LEVELS = overlays.LEVELS[:1]
    return overlays.extract_records(iso)


if __name__ == '__main__':
    sys.exit(main())
