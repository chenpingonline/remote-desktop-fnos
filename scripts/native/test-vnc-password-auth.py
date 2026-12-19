#!/usr/bin/env python3
"""Real packaged guacd/LibVNCClient against synthetic RFB servers; no NAS/passwords.
Run inside remote-desktop-native:1.6.0, mounting this script read-only.
"""
import base64
import os
import socket
import struct
import subprocess
import threading
import tempfile
import time
import sys


def exact(conn, length):
    data = b''
    while len(data) < length:
        chunk = conn.recv(length - len(data))
        if not chunk:
            raise EOFError()
        data += chunk
    return data


def encode(*parts):
    return (','.join(f'{len(p)}.{p}' for p in parts) + ';').encode()


def read_instruction(conn):
    result = []
    while True:
        length = b''
        while True:
            char = exact(conn, 1)
            if char == b'.':
                break
            length += char
        result.append(exact(conn, int(length)).decode())
        if exact(conn, 1) == b';':
            return result


def connect_engine(timeout):
    if engine_socket is None:
        return socket.create_connection(('127.0.0.1', 14829), timeout)
    conn = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    conn.settimeout(timeout)
    try:
        conn.connect(engine_socket)
        return conn
    except OSError:
        conn.close()
        raise


def check(schemes, expected_scheme, password='synthetic-only', version='003.008', clipboard_encoding=None, levels=None):
    listener = socket.socket()
    listener.bind(('127.0.0.1', 0))
    listener.listen()
    if clipboard_encoding == 'UTF-8':
        outbound, inbound = '中文𠮷😀', '远端🦊'
        codec = 'utf-8'
    elif clipboard_encoding == 'ISO8859-1':
        outbound, inbound = 'café', 'déjà vu'
        codec = 'latin-1'
    selected = []
    failures = []
    finished = threading.Event()
    partial = threading.Event()
    first_sync = threading.Event()
    inputs_received = threading.Event()
    fallback = 'zrle ultra copyrect hextile zlib corre rre raw'
    if levels:
        quality, compression = levels
        lossless = quality is None

    def rfb_server():
        try:
            with listener.accept()[0] as conn:
                conn.settimeout(10)
                conn.sendall(f'RFB {version}\n'.encode())
                assert exact(conn, 12).startswith(b'RFB 003.')
                if version == '003.003':
                    scheme, = schemes
                    conn.sendall(struct.pack('!I', scheme))
                else:
                    conn.sendall(bytes([len(schemes), *schemes]))
                    scheme = exact(conn, 1)[0]
                    selected.append(scheme)
                    assert scheme == expected_scheme, selected
                if scheme == 2:
                    conn.sendall(bytes(range(16)))  # synthetic VNC password challenge
                    exact(conn, 16)
                    assert expected_scheme == 2, 'unexpected password response'
                if scheme == 2 or version != '003.003':
                    conn.sendall(struct.pack('!I', 0))
                exact(conn, 1)  # ClientInit shared flag
                pixel_format = struct.pack('!BBBBHHHBBBxxx', 32, 24, 0, 1, 255, 255, 255, 16, 8, 0)
                name = b'Synthetic VNC regression'
                conn.sendall(struct.pack('!HH', 64, 48) + pixel_format + struct.pack('!I', len(name)) + name)
                requests = 0
                encodings = ()
                while True:
                    opcode = exact(conn, 1)[0]
                    if opcode == 0:
                        exact(conn, 19)
                    elif opcode == 2:
                        count = struct.unpack('!xH', exact(conn, 3))[0]
                        encodings = struct.unpack(f'!{count}i', exact(conn, count * 4))
                    elif opcode == 3:
                        exact(conn, 9)
                        requests += 1
                        raw = struct.pack('!BBHHHHHi', 0, 0, 1, 0, 0, 64, 48, 0) + b'\x30\x60\x90\x00' * (64 * 48)
                        if levels and requests == 1:
                            assert -256 + compression in encodings, encodings
                            assert 16 in encodings and 0 in encodings, encodings
                            if lossless:
                                assert 7 not in encodings and not any(-32 <= n <= -23 for n in encodings), encodings
                                conn.sendall(raw)
                            else:
                                assert encodings[0] == 7 and -32 + quality in encodings, encodings
                                # Tight solid fill, then a Raw fallback for the next frame.
                                conn.sendall(struct.pack('!BBHHHHHi', 0, 0, 1, 0, 0, 64, 48, 7) + b'\x80\x10\x20\x30')
                        elif levels and requests == 2:
                            assert first_sync.wait(5), 'no initial display sync'
                            conn.sendall(raw[:512])
                            partial.set()
                            # Withhold the rest until BOTH inputs arrive. A read-side
                            # write lock makes this impossible regardless of CPU speed.
                            conn.settimeout(3)
                            assert exact(conn, 8) == struct.pack('!BBxxI', 4, 1, 97)
                            assert exact(conn, 6) == struct.pack('!BBHH', 5, 0, 10, 15)
                            conn.sendall(raw[512:])
                        elif levels:
                            inputs_received.set()
                            return
                        else:
                            conn.sendall(raw)
                    elif opcode == 6 and clipboard_encoding:
                        length = struct.unpack('!xxxI', exact(conn, 7))[0]
                        payload = exact(conn, length)
                        assert payload == outbound.encode(codec), (clipboard_encoding, payload)
                        payload = inbound.encode(codec)
                        conn.sendall(struct.pack('!BxxxI', 3, len(payload)) + payload)
                    elif opcode == 4:
                        exact(conn, 7)
                    elif opcode == 5:
                        exact(conn, 5)
                    else:
                        raise AssertionError(f'unexpected RFB opcode {opcode}')
        except (EOFError, ConnectionResetError, BrokenPipeError):
            pass
        except Exception as error:
            failures.append(repr(error))
        finally:
            finished.set()
            listener.close()

    threading.Thread(target=rfb_server, daemon=True).start()
    with connect_engine(10) as conn:
        conn.settimeout(10)
        conn.sendall(encode('select', 'vnc'))
        args = read_instruction(conn)
        assert args[0] == 'args', args
        for parts in [('size', '800', '600', '96'), ('audio',), ('video',), ('image', 'image/png', 'image/jpeg'), ('timezone', 'UTC')]:
            conn.sendall(encode(*parts))
        values = {'hostname': '127.0.0.1', 'port': str(listener.getsockname()[1]), 'password': password}
        if levels:
            values.update({'encodings': fallback if lossless else 'tight ' + fallback,
                           'compress-level': str(compression), 'force-lossless': str(lossless).lower()})
            if not lossless:
                values['quality-level'] = str(quality)
        if clipboard_encoding:
            values['clipboard-encoding'] = clipboard_encoding
        conn.sendall(encode('connect', *(name if name.startswith('VERSION_') else values.get(name, '') for name in args[1:])))
        size_seen = False
        while True:
            parts = read_instruction(conn)
            if parts[0] == 'error':
                assert expected_scheme is None, parts
                break
            assert parts[0] != 'required', 'unexpected credential prompt'
            if parts[0] == 'size' and parts[1:] == ['0', '64', '48']:
                size_seen = True
            if parts[0] == 'sync':
                assert expected_scheme is not None and size_seen, parts
                break
        if levels:
            first_sync.set()
            assert partial.wait(4), failures
            time.sleep(.05)  # let the receiver block inside the incomplete rectangle
            conn.sendall(encode('key', '97', '1') + encode('mouse', '10', '15', '0'))
            assert inputs_received.wait(4), ('input blocked by a partial frame', failures)
            print('RFB encoding and concurrent input passed:', levels)
        if clipboard_encoding:
            conn.sendall(encode('clipboard', '1', 'text/plain')
                         + encode('blob', '1', base64.b64encode(outbound.encode()).decode())
                         + encode('end', '1'))
            stream = None
            received = bytearray()
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline:
                parts = read_instruction(conn)
                assert parts[0] not in ('error', 'disconnect'), (parts, failures)
                if parts[0] == 'sync':
                    conn.sendall(encode('sync', parts[1]))
                elif parts[0] == 'clipboard' and parts[2] == 'text/plain':
                    stream = parts[1]
                elif parts[0] == 'blob' and parts[1] == stream:
                    received.extend(base64.b64decode(parts[2]))
                elif parts[0] == 'end' and parts[1] == stream:
                    assert received.decode() == inbound
                    break
            else:
                raise AssertionError(f'No clipboard reply for {clipboard_encoding}')
            print('RFB clipboard round trip:', clipboard_encoding)
        conn.sendall(encode('disconnect'))
    assert finished.wait(10), 'RFB fixture did not finish'
    assert not failures, failures
    if version != '003.003':
        assert selected == ([] if expected_scheme is None else [expected_scheme]), selected
    print(f'RFB {version} offered={schemes}: ' + ('connection rejected' if expected_scheme is None else f'frame received (scheme {expected_scheme})'))


env = dict(os.environ, LD_LIBRARY_PATH='/out/lib', OPENSSL_MODULES='/out/lib/ossl-modules')
runtime = tempfile.TemporaryDirectory()
engine_socket = os.path.join(runtime.name, 'guacd.sock') if '--unix' in sys.argv[1:] else None
bind_args = ['-b', engine_socket] if engine_socket else ['-b', '127.0.0.1', '-l', '14829']
process = subprocess.Popen(['/out/bin/guacd', '-f', *bind_args], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    for _ in range(100):
        try:
            with connect_engine(.1):
                break
        except OSError:
            time.sleep(.05)
    check([30, 2], 2, version='003.889')
    for levels in [(6, 2), (4, 1), (0, 9), (None, 0)]:
        check([30, 2], 2, version='003.889', levels=levels)
    check([2], 2, clipboard_encoding='UTF-8')
    check([2], 2, clipboard_encoding='ISO8859-1')
    check([30], None)
    check([1], 1, password='')
    check([2, 1], 1, password='')
    check([2], None, password='')
    check([1], 1, password='', version='003.003')
    check([2], None, password='', version='003.003')
finally:
    process.terminate()
    process.wait(timeout=5)
    runtime.cleanup()
