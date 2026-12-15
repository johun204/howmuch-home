"""기존 data/*.json을 프론트가 읽는 형태 그대로 경량화한다(일회성 유지보수 스크립트).

- 들여쓰기 제거(공백 없는 JSON)
- 좌표 소수점 6자리로 반올림(약 0.1m 정밀도, 프론트 keyOf와 동일)
- 프론트가 쓰지 않는 필드(dealingGbn) 제거
- trades.json에 covered_from(수집 범위 시작일) 메타 추가

수집기(main.py)는 이제 처음부터 같은 형식으로 저장하므로, 이 스크립트는 예전 파일을
한 번 정리할 때만 쓴다:  python3 tools/slim_data.py
"""
import json
import os

BASE = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'data')
DROP_FIELDS = ('dealingGbn',)


def coord(value):
    try:
        return round(float(value), 6)
    except (TypeError, ValueError):
        return value


def slim(path):
    with open(path, encoding='utf-8') as f:
        payload = json.load(f)
    before = os.path.getsize(path)
    records = payload.get('data') or []
    for record in records:
        for field in DROP_FIELDS:
            record.pop(field, None)
        if 'lat' in record:
            record['lat'] = coord(record['lat'])
        if 'lng' in record:
            record['lng'] = coord(record['lng'])
    if path.endswith('trades.json') and records:
        dates = sorted(str(r.get('date', '')) for r in records if str(r.get('date', '')).isdigit())
        if dates and not payload.get('covered_from'):
            payload['covered_from'] = dates[0][:6] + '01'
        payload['unique_keys'] = len({(r.get('address'), r.get('date'), r.get('floor'),
                                        r.get('excluUseAr'), r.get('dealAmount')) for r in records})
    else:
        payload['unique_keys'] = len({(r.get('address'), r.get('date')) for r in records})
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(payload, f, ensure_ascii=False, separators=(',', ':'))
    after = os.path.getsize(path)
    print(f"{os.path.basename(path)}: {len(records)}건 {before/1e6:.2f}MB -> {after/1e6:.2f}MB")


for name in ('trades.json', 'permits.json'):
    slim(os.path.join(BASE, name))
