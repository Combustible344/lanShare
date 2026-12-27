#!/usr/bin/env python3
"""Tiny WebSocket-over-TLS probe used by the lans CLI integration test.

Sends a hello frame, waits for the welcome message, then holds the connection
for a few seconds so that /healthz reports one online device.
"""

import argparse
import base64
import hashlib
import json
import os
import socket
import ssl
import struct
import time


def recv_exact(sock, count):
    data = b""
    while len(data) < count:
        chunk = sock.recv(count - len(data))
        if not chunk:
            raise EOFError("connection closed")
        data += chunk
    return data


def send_frame(sock, opcode, payload):
    mask = os.urandom(4)
    length = len(payload)
    header = bytes([0x80 | opcode])
    if length < 126:
        header += bytes([0x80 | length])
    elif length <= 0xFFFF:
        header += bytes([0x80 | 126]) + struct.pack("!H", length)
    else:
        header += bytes([0x80 | 127]) + struct.pack("!Q", length)
    masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
    sock.sendall(header + mask + masked)


def recv_frame(sock):
    first, second = recv_exact(sock, 2)
    opcode = first & 0x0F
    length = second & 0x7F
    if length == 126:
        length = struct.unpack("!H", recv_exact(sock, 2))[0]
    elif length == 127:
        length = struct.unpack("!Q", recv_exact(sock, 8))[0]
    payload = recv_exact(sock, length)
    return opcode, payload


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--hold", type=float, default=8.0)
    parser.add_argument("--name", default="CLI测试机")
    parser.add_argument("--id", default="abcdefabcdefabcdefabcdef")
    parser.add_argument("--session", default="1234567890abcdef12345678")
    args = parser.parse_args()

    raw = socket.create_connection((args.host, args.port), timeout=5)
    context = ssl._create_unverified_context()
    sock = context.wrap_socket(raw, server_hostname=args.host)
    sock.settimeout(5)
    key = base64.b64encode(os.urandom(16)).decode()
    request = (
        f"GET /ws HTTP/1.1\r\n"
        f"Host: {args.host}:{args.port}\r\n"
        f"Origin: https://{args.host}:{args.port}\r\n"
        f"Upgrade: websocket\r\n"
        f"Connection: Upgrade\r\n"
        f"Sec-WebSocket-Key: {key}\r\n"
        f"Sec-WebSocket-Version: 13\r\n\r\n"
    )
    sock.sendall(request.encode())
    response = b""
    while b"\r\n\r\n" not in response:
        chunk = sock.recv(4096)
        if not chunk:
            raise RuntimeError("server closed during handshake")
        response += chunk
    head, rest = response.split(b"\r\n\r\n", 1)
    if b" 101 " not in head.split(b"\r\n")[0]:
        raise RuntimeError("handshake failed: " + head.decode(errors="replace"))
    expected = base64.b64encode(hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest())
    if expected not in head:
        raise RuntimeError("bad Sec-WebSocket-Accept")
    hello = json.dumps(
        {"type": "hello", "id": args.id, "session": args.session, "name": args.name},
        ensure_ascii=False,
    ).encode()
    send_frame(sock, 0x1, hello)
    end = time.time() + args.hold
    welcomed = False
    # Any bytes already read after the HTTP headers would be frame data, which
    # the server does not send before receiving hello.
    _ = rest
    while time.time() < end:
        sock.settimeout(max(0.2, end - time.time()))
        try:
            opcode, payload = recv_frame(sock)
        except socket.timeout:
            break
        except EOFError:
            break
        if opcode == 0x1:
            message = json.loads(payload.decode())
            if message.get("type") == "welcome" and not welcomed:
                welcomed = True
                print("probe ready", flush=True)
            elif message.get("type") == "presence":
                print("probe presence", len(message.get("devices", [])), flush=True)
        elif opcode == 0x9:
            send_frame(sock, 0xA, payload)
        elif opcode == 0x8:
            break
    if not welcomed:
        raise RuntimeError("never received welcome")
    try:
        send_frame(sock, 0x8, b"")
    except OSError:
        pass
    sock.close()


if __name__ == "__main__":
    main()
