"""Fetch the exact Debian sources for the private VNC client build."""
import hashlib
from pathlib import Path
import urllib.request

root = Path(__file__).resolve().parent / "native"
base = "https://deb.debian.org/debian/pool/main/libv/libvncserver/libvncserver_0.9.14+dfsg"
for suffix, name, digest in [
    (".orig.tar.xz", "vnc.orig.tar.xz", "917b1b2cdb7853fd2c5f016a5a2468f74f94970d00e5995397cfba5f4564424d"),
    ("-1+deb12u2.debian.tar.xz", "vnc.debian.tar.xz", "ca60b388eb440585581985edc3e6b8487404345c292d41099b32fb277a3eea1e"),
]:
    target = root / name
    if target.exists() and hashlib.sha256(target.read_bytes()).hexdigest() == digest:
        continue
    with urllib.request.urlopen(base + suffix, timeout=60) as response:
        data = response.read()
    if hashlib.sha256(data).hexdigest() != digest:
        raise SystemExit(f"Unexpected {name} hash")
    target.write_bytes(data)
