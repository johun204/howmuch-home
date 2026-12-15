"""얼마집 링크 미리보기(Open Graph) 이미지 생성 — 1200x630.

결과: images/og-image.png (카카오톡·SNS 링크 공유 시 쓰이는 썸네일)

    python3 generate_og.py

- 배경: 다크네이비(#0f172a → #1e293b) 그라데이션 + 은은한 지도 그리드·히트맵 점 장식
- 좌측: 로고(images/logo-source.png) 타일 + 서비스 이름 "얼마집" + 서브타이틀
- 우측: 시안(cyan) 가격 핀 그래픽 (84㎡ / 17.1억 + 보조 핀 2개)

폰트는 Pretendard(사이트 본문 폰트) Bold/Medium을 쓴다. 아래 순서로 찾는다.
  1) 환경변수 OG_FONT_DIR
  2) ../../assets/fonts (작업 공간 공용 폰트)
  3) 시스템 Noto Sans CJK KR (굵기는 stroke로 보정)
"""
import math
import os
import random

from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
IMG_DIR = os.path.join(HERE, "images")
SOURCE = os.path.join(IMG_DIR, "logo-source.png")
OUT = os.path.join(IMG_DIR, "og-image.png")

W, H = 1200, 630
S = 2                      # 2배로 그린 뒤 줄여 안티에일리어싱
CW, CH = W * S, H * S

NAVY_TOP = (15, 23, 42)      # #0f172a
NAVY_BOTTOM = (30, 41, 59)   # #1e293b
NAVY_LOGO = (3, 29, 68)
CYAN = (56, 189, 248)        # 로고 포인트 색
CYAN_LIGHT = (103, 232, 249)
CYAN_DEEP = (14, 165, 233)
EMERALD = (16, 185, 129)
WHITE = (248, 250, 252)
SLATE_300 = (203, 213, 225)
SLATE_400 = (148, 163, 184)
SLATE_500 = (100, 116, 139)
INK = (11, 18, 32)


def find_fonts():
    """Pretendard Bold/Medium 경로. 없으면 시스템 Noto Sans CJK KR로 대체."""
    candidates = [
        os.environ.get("OG_FONT_DIR", ""),
        os.path.join(HERE, "..", "..", "assets", "fonts"),
        "/workspace/assets/fonts",
    ]
    for d in candidates:
        if not d:
            continue
        bold = os.path.join(d, "Pretendard-Bold.otf")
        medium = os.path.join(d, "Pretendard-Medium.otf")
        if os.path.exists(bold) and os.path.exists(medium):
            return bold, medium, True
    for path in ("/usr/share/fonts/pickle-hwp/NotoSansCJKkr-Regular.ttf",
                 "/usr/share/fonts/truetype/noto/NotoSansCJKkr-Regular.ttf"):
        if os.path.exists(path):
            return path, path, False
    raise SystemExit("사용할 한글 폰트를 찾지 못했습니다. fonts-noto-cjk를 설치하거나 OG_FONT_DIR을 지정하세요.")


BOLD_PATH, MEDIUM_PATH, HAS_PRETENDARD = find_fonts()


def font(size, bold=False):
    return ImageFont.truetype(BOLD_PATH if bold else MEDIUM_PATH, int(size * S))


def text(draw, xy, s, f, fill, bold=False, anchor="ls"):
    """텍스트 한 줄. Noto 대체 시에는 stroke로 굵기를 흉내 낸다."""
    stroke = 0
    if bold and not HAS_PRETENDARD:
        stroke = max(1, int(f.size * 0.022))
    draw.text((xy[0] * S, xy[1] * S), s, font=f, fill=fill, anchor=anchor,
              stroke_width=stroke, stroke_fill=fill)


def text_width(s, f):
    return f.getlength(s) / S


def gradient_background():
    """좌상단 → 우하단 다크네이비 그라데이션."""
    base = Image.new("RGB", (CW, CH), NAVY_TOP)
    px = base.load()
    for y in range(CH):
        ty = y / (CH - 1)
        for x in range(0, CW, 4):
            tx = x / (CW - 1)
            t = min(1.0, 0.72 * ty + 0.28 * tx)
            r = int(NAVY_TOP[0] + (NAVY_BOTTOM[0] - NAVY_TOP[0]) * t)
            g = int(NAVY_TOP[1] + (NAVY_BOTTOM[1] - NAVY_TOP[1]) * t)
            b = int(NAVY_TOP[2] + (NAVY_BOTTOM[2] - NAVY_TOP[2]) * t)
            for dx in range(4):
                if x + dx < CW:
                    px[x + dx, y] = (r, g, b)
    return base


def radial_glow(size, color, alpha, falloff=1.9):
    """부드러운 원형 발광 레이어(RGBA)."""
    layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    steps = 26
    for i in range(steps, 0, -1):
        r = size / 2 * i / steps
        a = int(alpha * (1 - i / steps) ** falloff * (1 + (i / steps)))
        a = min(255, max(0, a))
        d.ellipse([size / 2 - r, size / 2 - r, size / 2 + r, size / 2 + r],
                  fill=color + (a,))
    return layer.filter(ImageFilter.GaussianBlur(size * 0.045))


def add_glow(canvas, center, size, color, alpha, falloff=1.9):
    g = radial_glow(size, color, alpha, falloff)
    canvas.alpha_composite(g, (int(center[0] * S - g.width / 2),
                               int(center[1] * S - g.height / 2)))


def map_grid(canvas):
    """은은한 지도 그리드 + 히트맵 점·구역 장식."""
    layer = Image.new("RGBA", (CW, CH), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    step = 46 * S
    offset_x, offset_y = -12 * S, 26 * S
    i = 0
    x = offset_x
    while x < CW:
        alpha = 26 if i % 4 == 0 else 13
        d.line([(x, 0), (x, CH)], fill=(148, 163, 184, alpha), width=S)
        x += step
        i += 1
    j = 0
    y = offset_y
    while y < CH:
        alpha = 26 if j % 4 == 0 else 13
        d.line([(0, y), (CW, y)], fill=(148, 163, 184, alpha), width=S)
        y += step
        j += 1
    canvas.alpha_composite(layer)

    # 히트맵: 오른쪽 지도 영역에 뭉친 점들(실거래 밀집 느낌)
    dots = Image.new("RGBA", (CW, CH), (0, 0, 0, 0))
    dd = ImageDraw.Draw(dots)
    rnd = random.Random(7)
    clusters = [(1010, 250, 210, 150), (880, 470, 200, 120), (1090, 540, 130, 90),
                (760, 210, 150, 110), (1140, 360, 90, 160)]
    for cx, cy, rx, ry in clusters:
        for _ in range(46):
            ang = rnd.random() * math.tau
            dist = rnd.random() ** 0.6
            px = cx + math.cos(ang) * rx * dist
            py = cy + math.sin(ang) * ry * dist
            r = rnd.choice([1.6, 2.2, 2.8, 3.6, 4.6]) * S
            color = rnd.choice([CYAN, CYAN_LIGHT, (125, 211, 252), WHITE])
            a = rnd.randint(18, 74)
            dd.ellipse([px * S - r, py * S - r, px * S + r, py * S + r],
                       fill=color + (a,))
    dots = dots.filter(ImageFilter.GaussianBlur(1.1 * S))
    canvas.alpha_composite(dots)

    # 큰 히트 블롭 몇 개(지역 밀집도)
    for center, size, alpha in [((1085, 300), (360, 300), 46),
                                ((845, 500), (300, 250), 30),
                                ((735, 175), (250, 220), 24)]:
        blob = radial_glow(int(max(size) * S), CYAN, alpha, falloff=2.4)
        blob = blob.resize((int(size[0] * S), int(size[1] * S)), Image.LANCZOS)
        canvas.alpha_composite(blob, (int(center[0] * S - blob.width / 2),
                                      int(center[1] * S - blob.height / 2)))


def districts(canvas):
    """지도 구역(코로플레스) 느낌의 은은한 다각형 몇 개."""
    layer = Image.new("RGBA", (CW, CH), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    shapes = [
        ([ (686, 118), (836, 96), (892, 178), (812, 246), (700, 226) ], 30),
        ([ (912, 84), (1068, 104), (1104, 196), (982, 214), (918, 164) ], 20),
        ([ (870, 236), (1016, 226), (1064, 318), (948, 372), (866, 322) ], 34),
        ([ (664, 288), (788, 276), (818, 384), (712, 414), (650, 356) ], 22),
        ([ (724, 452), (858, 428), (906, 520), (792, 548), (706, 512) ], 26),
        ([ (1000, 390), (1130, 400), (1150, 486), (1020, 494) ], 16),
    ]
    for pts, alpha in shapes:
        d.polygon([(p[0] * S, p[1] * S) for p in pts], fill=CYAN + (alpha + 6,))
        d.line([(p[0] * S, p[1] * S) for p in pts] + [(pts[0][0] * S, pts[0][1] * S)],
               fill=(125, 211, 252, 74), width=max(1, int(1.4 * S)), joint="curve")
    canvas.alpha_composite(layer.filter(ImageFilter.GaussianBlur(0.5 * S)))


def rounded_mask(size, radius):
    m = Image.new("L", size, 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, size[0] - 1, size[1] - 1],
                                        radius=radius, fill=255)
    return m


def logo_tile(canvas, box):
    """로고를 라운드 타일로 좌측 상단에 배치(뒤에 시안 글로우 + 얇은 테두리)."""
    size = box[2] - box[0]
    s = size * S
    tile = Image.open(SOURCE).convert("RGB").resize((s, s), Image.LANCZOS)
    mask = rounded_mask((s, s), int(s * 0.235))
    add_glow(canvas, (box[0] + size / 2, box[1] + size / 2), int(size * 2.6), CYAN, 58)
    canvas.paste(tile, (int(box[0] * S), int(box[1] * S)), mask)
    ring = Image.new("RGBA", (CW, CH), (0, 0, 0, 0))
    ImageDraw.Draw(ring).rounded_rectangle([box[0] * S, box[1] * S, box[2] * S - 1, box[3] * S - 1],
                                           radius=int(s * 0.235),
                                           outline=(125, 211, 252, 90), width=max(2, int(1.6 * S)))
    canvas.alpha_composite(ring)


def pin(canvas, x, y, w, h, area, price, main=False):
    """지도 위 가격 핀: 라운드 카드 + 아래 꼬리 + 그림자."""
    s = S
    box = (int(x * s), int(y * s), int((x + w) * s), int((y + h) * s))
    radius = int(h * 0.32 * s)
    tail_w, tail_h = int(w * 0.13 * s), int(h * 0.24 * s)

    mask = Image.new("L", (box[2] - box[0], box[3] - box[1] + tail_h), 0)
    md = ImageDraw.Draw(mask)
    md.rounded_rectangle([0, 0, box[2] - box[0] - 1, box[3] - box[1] - 1],
                         radius=radius, fill=255)
    cx = (box[2] - box[0]) // 2
    md.polygon([(cx - tail_w, box[3] - box[1] - radius * 0.5),
                (cx + tail_w, box[3] - box[1] - radius * 0.5),
                (cx, box[3] - box[1] + tail_h)], fill=255)

    # 그림자
    shadow = Image.new("RGBA", mask.size, (3, 8, 20, 0))
    shadow.putalpha(mask.filter(ImageFilter.GaussianBlur(9 * s)).point(lambda a: int(a * 0.55)))
    canvas.alpha_composite(shadow, (box[0] + int(2 * s), box[1] + int(7 * s)))

    layer = Image.new("RGBA", mask.size, (0, 0, 0, 0))
    if main:
        # 시안 그라데이션(좌상 → 우하)
        grad = Image.new("RGB", mask.size, CYAN_LIGHT)
        gp = grad.load()
        for yy in range(mask.size[1]):
            for xx in range(mask.size[0]):
                t = min(1.0, (xx / mask.size[0]) * 0.55 + (yy / mask.size[1]) * 0.45)
                gp[xx, yy] = (int(CYAN_LIGHT[0] + (CYAN_DEEP[0] - CYAN_LIGHT[0]) * t),
                              int(CYAN_LIGHT[1] + (CYAN_DEEP[1] - CYAN_LIGHT[1]) * t),
                              int(CYAN_LIGHT[2] + (CYAN_DEEP[2] - CYAN_LIGHT[2]) * t))
        layer.paste(grad, (0, 0), mask)
        inner = ImageDraw.Draw(layer)
        inner.rounded_rectangle([int(1.5 * s), int(1.5 * s), mask.size[0] - int(1.5 * s),
                                 box[3] - box[1] - int(1.5 * s)],
                                radius=radius, outline=(255, 255, 255, 120), width=max(1, int(s)))
    else:
        layer.paste(Image.new("RGBA", mask.size, (15, 23, 42, 232)), (0, 0), mask)
        inner = ImageDraw.Draw(layer)
        inner.rounded_rectangle([int(1.5 * s), int(1.5 * s), mask.size[0] - int(1.5 * s),
                                 box[3] - box[1] - int(1.5 * s)],
                                radius=radius, outline=(56, 189, 248, 120),
                                width=max(1, int(1.2 * s)))
    canvas.alpha_composite(layer, (box[0], box[1]))

    d = ImageDraw.Draw(canvas)
    if main:
        text(d, (x + w * 0.072, y + h * 0.41), area, font(27), (8, 51, 68, 235))
        text(d, (x + w * 0.070, y + h * 0.885), price, font(60, bold=True), (6, 30, 44))
        # 상승 추세 배지: 잉크 원 + 흰 화살표
        bx, by, br = x + w - h * 0.30, y + h * 0.52, 18
        d.ellipse([(bx - br) * S, (by - br) * S, (bx + br) * S, (by + br) * S],
                  fill=(6, 30, 44, 235))
        d.text((bx * S, (by - 0.5) * S), "▲", font=font(19, bold=True), fill=WHITE, anchor="mm")
    else:
        text(d, (x + w * 0.085, y + h * 0.44), area, font(19), SLATE_400)
        text(d, (x + w * 0.085, y + h * 0.86), price, font(29, bold=True), WHITE)


def main():
    canvas = gradient_background().convert("RGBA")

    # 배경 광원
    add_glow(canvas, (1040, 210), 720, CYAN, 42, falloff=2.1)
    add_glow(canvas, (820, 600), 620, EMERALD, 20, falloff=2.4)
    add_glow(canvas, (120, 60), 520, (59, 130, 246), 24, falloff=2.4)

    map_grid(canvas)
    districts(canvas)

    # 우측 가격 핀 (뒤 → 앞 순서)
    pin(canvas, 742, 430, 196, 74, "59㎡", "9.8억")
    pin(canvas, 986, 466, 174, 66, "101㎡", "24.3억")
    pin(canvas, 796, 212, 330, 114, "84㎡", "17.1억", main=True)

    # 좌측 로고 + 텍스트
    logo_tile(canvas, (78, 74, 78 + 112, 74 + 112))

    d = ImageDraw.Draw(canvas)
    text(d, (78, 338), "얼마집", font(126, bold=True), WHITE)
    text(d, (82, 400), "서울·경기 아파트 실거래가 · 토지거래허가 지도", font(28), SLATE_300)

    # 하단 구분선 + 주소
    d.line([(80 * S, 486 * S), (660 * S, 486 * S)], fill=(148, 163, 184, 60), width=S)
    text(d, (80, 536), "johun204.github.io/howmuch-home", font(21), (144, 161, 184))

    out = canvas.convert("RGB").resize((W, H), Image.LANCZOS)
    out.save(OUT, "PNG", optimize=True)
    print(f"saved {OUT} {out.size[0]}x{out.size[1]} "
          f"{os.path.getsize(OUT) / 1024:.0f}KB (pretendard={HAS_PRETENDARD})")


if __name__ == "__main__":
    main()
