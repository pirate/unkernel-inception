#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Serve the site and its read-only boot image, on the host or inside Linux."""
import argparse
import http.server
import json
import os
import re
import stat
import struct
from pathlib import Path


class Handler(http.server.SimpleHTTPRequestHandler):
    # Recursive disk reads reuse connections and worker threads instead of paying
    # for a new TCP connection and Python thread inside every emulation level.
    protocol_version = "HTTP/1.1"

    def end_headers(self):
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        self.send_header('Cross-Origin-Resource-Policy', 'same-origin')
        super().end_headers()

    def do_POST(self):
        if self.path != '/status':
            return self.send_error(404)
        size = int(self.headers.get('Content-Length', '0'))
        if not 0 < size <= 65536:
            return self.send_error(413)
        try:
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, list) or len(data) > 32:
                raise ValueError('invalid status')
            # Atomic replacement lets the parent read this through vm.exec while
            # the nested browser writes it, without ever seeing half a JSON value.
            target = Path('/tmp/unkernel-status.json')
            temp = target.with_suffix('.tmp')
            temp.write_text(json.dumps(data))
            temp.replace(target)
        except (ValueError, OSError):
            return self.send_error(400)
        self.send_response(204)
        self.end_headers()

    def send_head(self):
        route = self.path.split('?', 1)[0]
        if route == '/debian.erofs':
            filename = self.server.image
        else:
            filename = self.translate_path(self.path)
            if os.path.isdir(filename):
                filename = os.path.join(filename, 'index.html')
        try:
            file = open(filename, 'rb')
        except OSError:
            self.send_error(404)
            return None
        info = os.fstat(file.fileno())
        size = info.st_size
        if stat.S_ISBLK(info.st_mode):
            # Serving the mounted base disk avoids a self-containing image: every
            # level reads the exact same EROFS bytes through its parent's disk.
            import fcntl
            size = struct.unpack('Q', fcntl.ioctl(file.fileno(), 0x80081272, bytes(8)))[0]
        start, end = 0, size - 1
        requested = self.headers.get('Range')
        if requested:
            match = re.fullmatch(r'bytes=(\d*)-(\d*)', requested)
            if not match or not any(match.groups()):
                file.close()
                self.send_error(416)
                return None
            a, b = match.groups()
            if a:
                start, end = int(a), min(int(b), end) if b else end
            else:
                start = max(0, size - int(b))
            if start > end or start >= size:
                file.close()
                self.send_response(416)
                self.send_header('Content-Range', f'bytes */{size}')
                self.send_header('Content-Length', '0')
                self.end_headers()
                return None
        self.send_response(206 if requested else 200)
        self.send_header('Content-Type', 'application/octet-stream' if route.endswith('.erofs') else self.guess_type(filename))
        self.send_header('Content-Length', str(end - start + 1))
        self.send_header('Accept-Ranges', 'bytes')
        self.send_header('ETag', f'"{size:x}-{info.st_mtime_ns:x}"')
        self.send_header('Cache-Control', 'no-cache')
        if requested:
            self.send_header('Content-Range', f'bytes {start}-{end}/{size}')
        self.end_headers()
        file.seek(start)
        self.remaining = end - start + 1
        return file

    def copyfile(self, source, outputfile):
        try:
            while self.remaining > 0:
                data = source.read(min(self.remaining, 256 * 1024))
                if not data:
                    break
                outputfile.write(data)
                self.remaining -= len(data)
        except (BrokenPipeError, ConnectionResetError):
            pass


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--directory', default='/opt/unkernel/site')
    parser.add_argument('--image', default='/dev/wda')
    parser.add_argument('--port', type=int, default=8080)
    args = parser.parse_args()
    image = os.path.abspath(args.image)
    os.chdir(args.directory)
    server = http.server.ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    server.image = image
    print(f'http://localhost:{args.port}', flush=True)
    server.serve_forever()
