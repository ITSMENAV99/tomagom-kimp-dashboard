"""토마곰 로고(web/favicon.svg)를 외부 라이브러리 없이 .ico 로 그린다.

사용: python make_icon.py <출력.ico>
"""
import math
import struct
import sys
import zlib

BROWN = (160, 103, 63, 255)
TOMATO = (255, 99, 71, 255)
GREEN = (63, 163, 77, 255)
DARK = (58, 36, 32, 255)


def circle(cx, cy, r):
    return lambda x, y: (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def ellipse(cx, cy, rx, ry, rot=0.0):
    c, s = math.cos(rot), math.sin(rot)

    def f(x, y):
        dx, dy = x - cx, y - cy
        u, v = dx * c + dy * s, -dx * s + dy * c
        return (u / rx) ** 2 + (v / ry) ** 2 <= 1
    return f


def rect(x0, y0, x1, y1):
    return lambda x, y: x0 <= x <= x1 and y0 <= y <= y1


# 32×32 좌표계, 뒤에 있는 것부터
LAYERS = [
    (circle(7, 10, 4.6), BROWN), (circle(25, 10, 4.6), BROWN),
    (circle(6.5, 9.5, 1.9), TOMATO), (circle(25.5, 9.5, 1.9), TOMATO),
    (circle(16, 19, 11), TOMATO),
    (circle(12, 18, 1.7), DARK), (circle(20, 18, 1.7), DARK),
    (ellipse(16, 22.2, 2.3, 1.6), DARK),
    (ellipse(13.3, 9.3, 2.9, 1.15, 0.28), GREEN), (ellipse(18.7, 9.3, 2.9, 1.15, -0.28), GREEN),
    (rect(15.1, 5.4, 16.1, 9.6), GREEN), (ellipse(16.7, 4.6, 1.35, 0.75, -0.6), GREEN),
]


def render(size, ss=4):
    px = bytearray()
    scale = 32.0 / size
    for j in range(size):
        px.append(0)                      # PNG 필터 0
        for i in range(size):
            acc = [0, 0, 0, 0]
            for sj in range(ss):
                for si in range(ss):
                    x = (i + (si + 0.5) / ss) * scale
                    y = (j + (sj + 0.5) / ss) * scale
                    col = None
                    for test, c in LAYERS:
                        if test(x, y):
                            col = c
                    if col:
                        for k in range(3):
                            acc[k] += col[k]
                        acc[3] += 255
            n = ss * ss
            a = acc[3] / n
            if a:
                px += bytes((round(acc[0] * 255 / acc[3]), round(acc[1] * 255 / acc[3]),
                             round(acc[2] * 255 / acc[3]), round(a)))
            else:
                px += b"\0\0\0\0"
    return bytes(px)


def png(size):
    raw = render(size, 4 if size <= 64 else 3)

    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


def main(out):
    sizes = [16, 24, 32, 48, 64, 128, 256]
    imgs = [png(s) for s in sizes]
    head = struct.pack("<HHH", 0, 1, len(sizes))
    off = 6 + 16 * len(sizes)
    ents, body = b"", b""
    for s, d in zip(sizes, imgs):
        ents += struct.pack("<BBBBHHII", s % 256, s % 256, 0, 0, 1, 32, len(d), off + len(body))
        body += d
    with open(out, "wb") as f:
        f.write(head + ents + body)
    with open(out.rsplit(".", 1)[0] + "_256.png", "wb") as f:
        f.write(imgs[-1])
    print("ok", out)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "icon.ico")
