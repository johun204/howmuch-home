"""얼마집 앱 아이콘 생성 (로고 시안 2: 다크네이비 아파트 + 상승그래프·핀).

원본: images/logo-source.png (1254x1254, 다크네이비 배경의 앱 아이콘)
결과: images/ 아래 PWA/파비콘 아이콘 일괄 생성.

    python3 generate_icons.py

- any 아이콘: 로고를 그대로 채워 네이비(#031d43) 배경의 정사각형으로 만든다.
- maskable 아이콘: OS 마스크에 잘리지 않도록 로고를 80%로 줄여 중앙에 둔다.
- 파비콘(16/32): 32px에서도 형태가 보이도록 단순화한 글리프(흰 건물 + 스카이 상승 화살표)를
  8배 슈퍼샘플링으로 그려 내려준다.
"""
import os

from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
IMG_DIR = os.path.join(HERE, "images")
SOURCE = os.path.join(IMG_DIR, "logo-source.png")

NAVY = (3, 29, 68)          # 로고 원본 배경
NAVY_DEEP = (11, 31, 63)    # maskable 여백
SKY = (56, 189, 248)

# any 아이콘 (배경 = 로고 자체 네이비)
ANY_SIZES = {
    "icon-192.png": 192,
    "icon-512.png": 512,
    "icon-180.png": 180,
    "apple-touch-icon.png": 180,
    "icon-192x192.png": 192,          # 이전 이름 호환
    "icon-512x512.png": 512,
    "android-chrome-192x192.png": 192,
    "android-chrome-512x512.png": 512,
}


def full_bleed(size=1024):
    """로고를 네이비 정사각형에 꽉 차게 앉힌다(모서리 흰 여백은 네이비로)."""
    src = Image.open(SOURCE).convert("RGB").resize((size, size), Image.LANCZOS)
    canvas = Image.new("RGB", (size, size), NAVY)
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=int(size * 0.22), fill=255)
    canvas.paste(src, (0, 0), mask)
    return canvas


def maskable(base, size=512, scale=0.8):
    """중앙 80% 안전영역에 로고를 두고 나머지는 같은 네이비로 채운다."""
    canvas = Image.new("RGB", (size, size), NAVY_DEEP)
    inner = base.resize((int(size * scale),) * 2, Image.LANCZOS)
    offset = (size - inner.width) // 2
    canvas.paste(inner, (offset, offset))
    return canvas


def simple_favicon(px):
    """16/32px용 단순 글리프: 네이비 라운드 사각형 + 흰 건물 + 스카이 상승 화살표."""
    scale = 12                       # 12배로 그린 뒤 줄여 안티에일리어싱
    s = px * scale
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    def p(v):
        return v * s / 32.0

    d.rounded_rectangle([0, 0, s - 1, s - 1], radius=p(7), fill=NAVY + (255,))

    # 건물(흰색) + 창문(네이비)
    d.rectangle([p(11.5), p(8.5), p(21), p(24.5)], fill=(255, 255, 255, 255))
    for row in range(3):
        y = p(11.5 + row * 4)
        d.rectangle([p(13.6), y, p(16.2), y + p(2)], fill=NAVY + (255,))
        d.rectangle([p(17.4), y, p(19.4), y + p(2)], fill=NAVY + (255,))
    d.rectangle([p(15.2), p(20.5), p(17.6), p(24.5)], fill=NAVY + (255,))

    # 상승 그래프(스카이) + 화살촉
    pts = [(p(6), p(23)), (p(11.5), p(18.5)), (p(16), p(21.5)), (p(23), p(12.5))]
    d.line(pts, fill=SKY + (255,), width=max(1, int(p(2.4))), joint="curve")
    d.polygon([(p(24.6), p(8.6)), (p(26.2), p(15.4)), (p(19.4), p(11.6))], fill=SKY + (255,))

    return img.resize((px, px), Image.LANCZOS)


def main():
    base = full_bleed(1024)
    for name, size in ANY_SIZES.items():
        base.resize((size, size), Image.LANCZOS).save(os.path.join(IMG_DIR, name))
        print(f"saved {name} ({size}x{size})")

    maskable(base).save(os.path.join(IMG_DIR, "icon-maskable-512.png"))
    print("saved icon-maskable-512.png (512x512)")

    for size in (32, 16):
        name = f"icon-{size}.png" if size == 32 else "favicon-16x16.png"
        simple_favicon(size).save(os.path.join(IMG_DIR, name))
        print(f"saved {name} ({size}x{size})")

    # 이전 이름 호환용 파비콘
    simple_favicon(32).save(os.path.join(IMG_DIR, "favicon-32x32.png"))
    print("saved favicon-32x32.png (32x32)")


if __name__ == "__main__":
    main()
