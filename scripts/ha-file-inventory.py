#!/usr/bin/env python3
"""Trusted local HA source manifest collector. No peer-supplied paths, shell,
network, application lifecycle or authority decisions. Initial support is
regular, single-linked files/directories without xattrs/ACL/special modes.
The native coordinator must hold a consistent source snapshot/barrier,
validate root layout and reserve space for the private manifest spool.
"""
import re
import hashlib
import json
import os
import stat
import signal
import sys
import time
import uuid

CHUNK = 256 * 1024
MAX_SAFE = 2**53 - 1
FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC

class Blocked(Exception):
    pass

def require(condition):
    if not condition:
        raise Blocked()

def canonical(path):
    require(path.startswith("/") and path != "/" and os.path.normpath(path) == path)
    require(len(path.encode("utf-8")) <= 4096 and not any(ord(c) < 32 or ord(c) == 127 or c == "\\" for c in path))
    return path

def open_dir(path):
    fd = os.open("/", FLAGS)
    try:
        for component in canonical(path).split("/")[1:]:
            next_fd = os.open(component, FLAGS, dir_fd=fd)
            os.close(fd)
            fd = next_fd
        return fd
    except BaseException:
        os.close(fd)
        raise

def mount_id(fd):
    with open(f"/proc/self/fdinfo/{fd}", encoding="ascii") as info:
        for line in info:
            if line.startswith("mnt_id:"):
                return line.split()[1]
    raise Blocked()

def identity(fd):
    s = os.fstat(fd)
    return (f"dev-{os.major(s.st_dev)}:{os.minor(s.st_dev)}", str(s.st_ino), mount_id(fd))

def fingerprint(s):
    return (s.st_dev, s.st_ino, s.st_mode, s.st_nlink, s.st_uid, s.st_gid,
            s.st_size, s.st_mtime_ns, s.st_ctime_ns)

def recheck_path(path, fd):
    fresh = open_dir(path)
    try:
        require(identity(fresh) == identity(fd))
    finally:
        os.close(fresh)

def safe_name(name):
    raw = name.encode("utf-8")
    require(0 < len(raw) <= 255 and name not in (".", "..") and
            not any(ord(c) < 32 or ord(c) == 127 or c in ("/", "\\") for c in name))
    return raw

def no_blocking_xattrs(fd):
    # Sandbox taint markers are not user data; every other xattr/ACL
    # blocks rather than being silently dropped on the standby.
    return all(name.startswith("user.hatch_tainted") for name in os.listxattr(fd))

def metadata(fd, relative, initial):
    require(no_blocking_xattrs(fd))
    mode = stat.S_IMODE(initial.st_mode)
    require(mode <= 0o7777 and not (stat.S_ISREG(initial.st_mode) and mode & 0o6000) and 0 <= initial.st_uid <= 0xfffffffe and 0 <= initial.st_gid <= 0xfffffffe)
    require(-(2**63) <= initial.st_mtime_ns < 2**63)
    return dict(path=relative, mode=mode, uid=initial.st_uid, gid=initial.st_gid,
                mtimeNs=str(initial.st_mtime_ns))

class Collector:
    def __init__(self, output, mount, max_entries, max_spool, rate, max_children, reserve_bytes):
        self.output = output
        self.mount = mount
        self.max_entries = max_entries
        self.max_spool = max_spool
        self.rate = rate
        self.max_children = max_children
        self.entries = 0
        self.spool = 0
        self.bytes = 0
        self.next_read = 0.0
        self.reserve_bytes = reserve_bytes
        self.last_check_at = 0.0
        self.last_check_size = 0
        self.check_capacity()

    def check_capacity(self):
        now = time.monotonic()
        fs = os.fstatvfs(self.output.fileno())
        require(fs.f_bavail * fs.f_frsize >= self.reserve_bytes)
        self.last_check_at = now
        self.last_check_size = self.spool

    def emit(self, entry):
        raw = json.dumps(entry, ensure_ascii=False, separators=(",", ":")).encode("utf-8") + b"\n"
        require(self.entries < self.max_entries and self.spool + len(raw) <= self.max_spool)
        if self.spool - self.last_check_size >= 4 * 1024 * 1024 or time.monotonic() - self.last_check_at >= 5:
            self.check_capacity()
        self.output.write(raw)
        self.entries += 1
        self.spool += len(raw)

    def hash_file(self, fd, length):
        require(0 <= length <= MAX_SAFE and self.bytes + length <= MAX_SAFE)
        h = hashlib.sha256()
        remaining = length
        while remaining:
            delay = self.next_read - time.monotonic()
            if delay > 0:
                time.sleep(delay)
            chunk = os.read(fd, min(CHUNK, remaining))
            require(bool(chunk))
            self.next_read = time.monotonic() + len(chunk) / self.rate
            h.update(chunk)
            remaining -= len(chunk)
        require(os.read(fd, 1) == b"")
        self.bytes += length
        return h.hexdigest()

    def walk(self, fd, relative, depth):
        require(depth <= 64 and len(relative.encode("utf-8")) <= 4096 and mount_id(fd) == self.mount)
        before = os.fstat(fd)
        meta = metadata(fd, relative, before)
        require(stat.S_ISDIR(before.st_mode))
        self.emit(dict(meta, kind="directory"))
        names = []
        with os.scandir(fd) as entries:
            for entry in entries:
                require(len(names) < self.max_children)
                names.append((safe_name(entry.name), entry.name))
        names.sort()
        for _, name in names:
            # .session-secret at a copied root is node-local identity, never copied.
            # .Shared/.Network at the files root are views onto other
            # data, recreated by Homeio on each node; never replicated.
            # .ha-new-*/.ha-pre-* at a copied folder's root are reserved
            # kept-aside trees from a switch; never copied back.
            if not relative and (name in (".Shared", ".Network", ".session-secret") or
                    re.fullmatch(r"\.ha-(?:new|pre)-[0-9a-f]{12}(?:-\d+)?", name)):
                continue
            child_path = relative + "/" + name if relative else name
            self.visit(fd, name, child_path, depth + 1)
        require(fingerprint(os.fstat(fd)) == fingerprint(before))
        require(no_blocking_xattrs(fd))

    def visit(self, parent, name, relative, depth):
        require(depth <= 64 and len(relative.encode("utf-8")) <= 4096)
        # O_PATH first: a race cannot trick the collector into opening a device
        # or following a symlink. Reopen the exact validated regular inode.
        anchor = os.open(name, os.O_PATH | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=parent)
        try:
            initial = os.fstat(anchor)
            require(stat.S_ISREG(initial.st_mode) or stat.S_ISDIR(initial.st_mode))
            require(mount_id(anchor) == self.mount)
            flags = os.O_RDONLY | os.O_NONBLOCK | os.O_CLOEXEC
            if stat.S_ISDIR(initial.st_mode):
                flags |= os.O_DIRECTORY
            fd = os.open(f"/proc/self/fd/{anchor}", flags)
            try:
                require(fingerprint(os.fstat(fd)) == fingerprint(initial) and mount_id(fd) == self.mount)
                if stat.S_ISDIR(initial.st_mode):
                    self.walk(fd, relative, depth)
                else:
                    require(initial.st_nlink == 1)
                    meta = metadata(fd, relative, initial)
                    sha = self.hash_file(fd, initial.st_size)
                    require(fingerprint(os.fstat(fd)) == fingerprint(initial) and no_blocking_xattrs(fd))
                    self.emit(dict(meta, kind="file", bytes=initial.st_size, sha256=sha))
                at_path = os.stat(name, dir_fd=parent, follow_symlinks=False)
                require(fingerprint(at_path) == fingerprint(initial))
            finally:
                os.close(fd)
        finally:
            os.close(anchor)

def collect(source, output, expected, expected_output, max_entries, max_spool, rate, max_children, reserve_bytes):
    source, output = canonical(source), canonical(output)
    require(source != output and not source.startswith(output + "/") and not output.startswith(source + "/"))
    require(1 <= max_entries <= 10_000_000 and 1024 <= max_spool <= 256 * 1024 * 1024)
    require(64 * 1024 <= rate <= 128 * 1024 * 1024 and 1 <= max_children <= 100_000)
    require(0 <= reserve_bytes <= MAX_SAFE)
    source_fd = open_dir(source)
    try:
        output_fd = open_dir(output)
        try:
            require(identity(source_fd) == expected and identity(output_fd) == expected_output)
            require(identity(source_fd)[:2] != identity(output_fd)[:2])
            dst = os.fstat(output_fd)
            require(dst.st_uid == os.getuid() and (stat.S_IMODE(dst.st_mode) & 0o077) == 0)
            final = "manifest.ndjson"
            try:
                os.stat(final, dir_fd=output_fd, follow_symlinks=False)
            except FileNotFoundError:
                pass
            else:
                raise Blocked()
            temp = ".manifest-" + uuid.uuid4().hex + ".part"
            spool_fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC,
                               0o600, dir_fd=output_fd)
            try:
                with os.fdopen(spool_fd, "wb") as manifest:
                    collector = Collector(manifest, expected[2], max_entries, max_spool, rate, max_children, reserve_bytes)
                    collector.walk(source_fd, "", 0)
                    collector.check_capacity()
                    manifest.flush()
                    os.fsync(manifest.fileno())
                recheck_path(source, source_fd)
                recheck_path(output, output_fd)
                os.link(temp, final, src_dir_fd=output_fd, dst_dir_fd=output_fd, follow_symlinks=False)
                os.unlink(temp, dir_fd=output_fd)
                os.fsync(output_fd)
                recheck_path(output, output_fd)
            finally:
                try:
                    os.unlink(temp, dir_fd=output_fd)
                except FileNotFoundError:
                    pass
        finally:
            os.close(output_fd)
    finally:
        os.close(source_fd)

def main():
    require(len(sys.argv) == 14)
    source, output, device, inode, mount = sys.argv[1:6]
    expected_output = tuple(sys.argv[6:9])
    limits = tuple(int(value) for value in sys.argv[9:])
    collect(source, output, (device, inode, mount), expected_output, *limits)

def interrupted(_signum, _frame):
    raise InterruptedError()

if __name__ == "__main__":
    signal.signal(signal.SIGTERM, interrupted)
    try:
        main()
    except Exception:
        # Never leak filenames, contents, credentials or raw tracebacks.
        sys.stderr.write("HA source inventory blocked\n")
        sys.exit(1)
