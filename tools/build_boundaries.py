"""서울 구 경계를 동(행정동) 외곽선 기준으로 세밀하게 다시 만들고,
경기도 시군구 경계가 서울 경계와 겹치는 부분을 잘라낸다.

    python3 tools/build_boundaries.py

입력  data/seoul_dong.geojson   서울 467개 동 폴리곤(EMD_CD 10자리, gu, EMD_KOR_NM)
      data/sigungu.geojson      서울 25개 구 + 경기도 44개 시군구(성긴 경계)
출력  data/sigungu.geojson      위 두 파일로 다시 만든 시군구 경계

규칙
  - 서울 구 폴리곤은 그 구에 속한 동 폴리곤들의 unary_union 결과를 그대로 쓴다.
    (성긴 시군구 경계와 동 외곽선이 어긋나 지도에서 경계가 겹쳐 보이던 문제)
  - 경기도 시군구 폴리곤에는 서울 전체 경계와의 difference를 적용한다.
  - make_valid로 자기교차 폴리곤을 고치고, 극소 조각(sliver)은 버린다.
  - 좌표는 소수점 6자리(약 10cm)로 반올림하고, 속성(name/sido/codes) 구조는 그대로 둔다.

경계 좌표를 코드에 하드코딩하지 않는다. 좌표는 항상 이 스크립트가 데이터 파일에서 읽어 만든다.
"""
import json
import pathlib
import sys

from shapely.geometry import MultiPolygon, Polygon, mapping, shape
from shapely.ops import unary_union
from shapely.validation import make_valid

ROOT = pathlib.Path(__file__).resolve().parent.parent
DATA = ROOT / 'data'
DONG_PATH = DATA / 'seoul_dong.geojson'
SIGUNGU_PATH = DATA / 'sigungu.geojson'

SEOUL_SIDO = '서울특별시'
COORD_DECIMALS = 6
# 극소 조각 제거 기준(제곱도). 1e-9도² ≈ 10m² — 이보다 작은 조각은 지도에서 점처럼 보인다.
SLIVER_AREA_MIN = 1e-9


def load_features(path):
    with path.open(encoding='utf-8') as fp:
        return json.load(fp)['features']


def valid_geometry(feature):
    geom = shape(feature['geometry'])
    if not geom.is_valid:
        geom = make_valid(geom)
    return geom


def polygons_of(geom):
    """Polygon/MultiPolygon/GeometryCollection → [Polygon] (구멍은 그대로 둔다)."""
    if geom.is_empty:
        return []
    if isinstance(geom, Polygon):
        return [geom]
    if isinstance(geom, MultiPolygon):
        return list(geom.geoms)
    if hasattr(geom, 'geoms'):
        parts = []
        for part in geom.geoms:
            parts.extend(polygons_of(part))
        return parts
    return []


def clean(geom, drop_slivers=True):
    """make_valid → 극소 조각 제거 → 단일/멀티 폴리곤으로 정리."""
    geom = make_valid(geom) if not geom.is_valid else geom
    parts = polygons_of(geom)
    if drop_slivers:
        parts = [part for part in parts if part.area >= SLIVER_AREA_MIN]
    if not parts:
        return None
    return parts[0] if len(parts) == 1 else MultiPolygon(parts)


def round_coords(obj, decimals=COORD_DECIMALS):
    """GeoJSON coordinates 트리를 반올림한다(닫힌 링은 유지)."""
    if isinstance(obj, (int, float)):
        return round(float(obj), decimals)
    if isinstance(obj, dict):
        return {key: round_coords(value, decimals) for key, value in obj.items()}
    if isinstance(obj, (list, tuple)):   # shapely mapping()은 튜플로 돌려준다
        return [round_coords(item, decimals) for item in obj]
    return obj


def tidy_rings(geometry):
    """반올림으로 생긴 중복 점을 지우고 링을 닫는다."""
    if geometry['type'] == 'Polygon':
        rings = [geometry['coordinates']]
    elif geometry['type'] == 'MultiPolygon':
        rings = geometry['coordinates']
    else:
        return geometry

    cleaned = []
    for polygon in rings:
        new_polygon = []
        for ring in polygon:
            new_ring = []
            for point in ring:
                if not new_ring or point != new_ring[-1]:
                    new_ring.append(point)
            if new_ring and new_ring[0] != new_ring[-1]:
                new_ring.append(list(new_ring[0]))
            if len(new_ring) >= 4:
                new_polygon.append(new_ring)
        if new_polygon:
            cleaned.append(new_polygon)

    if not cleaned:
        return None
    if geometry['type'] == 'Polygon':
        return {'type': 'Polygon', 'coordinates': cleaned[0]}
    return {'type': 'MultiPolygon', 'coordinates': cleaned}


def to_coordinates(geom):
    """shapely → GeoJSON 좌표(반올림 + 링 정리 + 유효성 재확인)."""
    geometry = round_coords(mapping(geom))
    geometry = tidy_rings(geometry)
    if geometry is None:
        return None
    shapely_geom = shape(geometry)
    if not shapely_geom.is_valid:
        repaired = clean(shapely_geom)
        if repaired is None:
            return None
        geometry = round_coords(mapping(repaired))
        geometry = tidy_rings(geometry)
    return geometry


def seoul_dong_groups(dong_features):
    """EMD_CD 앞 5자리(구 코드) → (구 이름, [동 폴리곤])."""
    groups = {}
    for feature in dong_features:
        props = feature['properties']
        code = str(props['EMD_CD'])[:5]
        gu_name = props.get('gu') or ''
        entry = groups.setdefault(code, {'name': gu_name, 'geoms': []})
        if gu_name and not entry['name']:
            entry['name'] = gu_name
        entry['geoms'].append(valid_geometry(feature))
    return groups


def build_seoul_gu(groups):
    """구 코드 → 세밀한 구 폴리곤(동 합집합). 최종 좌표(반올림) 기준으로 만든다."""
    built = {}
    for code, entry in groups.items():
        geom = clean(unary_union(entry['geoms']))
        if geom is None:
            raise SystemExit(f'구 폴리곤을 만들지 못했습니다: {code} {entry["name"]}')
        coordinates = to_coordinates(geom)
        if coordinates is None:
            raise SystemExit(f'구 좌표를 만들지 못했습니다: {code} {entry["name"]}')
        built[code] = {
            'name': entry['name'],
            'coordinates': coordinates,
            'geom': shape(coordinates),   # 경계 비교·차집합은 최종 좌표 기준으로 한다
            'dong_count': len(entry['geoms']),
        }
    return built


def main():
    dong_features = load_features(DONG_PATH)
    sigungu_features = load_features(SIGUNGU_PATH)

    groups = seoul_dong_groups(dong_features)
    gu_by_code = build_seoul_gu(groups)

    seoul_boundary = clean(unary_union([entry['geom'] for entry in gu_by_code.values()]))
    if seoul_boundary is None:
        raise SystemExit('서울 전체 경계를 만들지 못했습니다.')

    overlap_before = 0.0
    overlap_after = 0.0
    out_features = []
    seoul_feature_count = 0
    trimmed = []

    for feature in sigungu_features:
        props = dict(feature.get('properties') or {})
        codes = [str(code) for code in (props.get('codes') or [])]
        is_seoul = props.get('sido') == SEOUL_SIDO
        code = codes[0] if codes else None

        if is_seoul:
            entry = gu_by_code.get(code)
            if entry is None:
                raise SystemExit(f'동 데이터에 없는 서울 구 코드입니다: {code} {props.get("name")}')
            if entry['name'] and props.get('name') and entry['name'] != props['name']:
                raise SystemExit(f'구 이름이 어긋납니다: {code} {props.get("name")} != {entry["name"]}')
            geom = entry['geom']
            seoul_feature_count += 1
        else:
            original = valid_geometry(feature)
            overlap_before += original.intersection(seoul_boundary).area
            geom = original
            # 반올림한 좌표에서 생기는 자투리를 없애려고 두 번까지 잘라낸다.
            for _ in range(2):
                geom = clean(geom.difference(seoul_boundary))
                if geom is None:
                    raise SystemExit(f'경계 보정 후 폴리곤이 사라졌습니다: {props.get("name")}')
                coordinates = to_coordinates(geom)
                if coordinates is None:
                    raise SystemExit(f'좌표를 만들지 못했습니다: {props.get("name")}')
                geom = shape(coordinates)
            overlap_after += geom.intersection(seoul_boundary).area
            if geom.area < original.area * 0.5:
                trimmed.append((props.get('name'), original.area, geom.area))

        coordinates = entry['coordinates'] if is_seoul else to_coordinates(geom)
        if coordinates is None:
            raise SystemExit(f'좌표를 만들지 못했습니다: {props.get("name")}')
        out_features.append({
            'type': 'Feature',
            'properties': props,
            'geometry': coordinates,
        })

    if seoul_feature_count != len(gu_by_code):
        raise SystemExit(f'서울 구 개수가 맞지 않습니다: {seoul_feature_count} != {len(gu_by_code)}')

    output = {'type': 'FeatureCollection', 'features': out_features}
    with SIGUNGU_PATH.open('w', encoding='utf-8') as fp:
        json.dump(output, fp, ensure_ascii=False, separators=(',', ':'))

    print(f'서울 구 {seoul_feature_count}개를 동 {len(dong_features)}개 합집합으로 다시 만듦')
    print(f'경기도 시군구 {len(out_features) - seoul_feature_count}개에서 서울 겹침 제거')
    print(f'  겹침 면적: {overlap_before:.8f} → {overlap_after:.12f} (도²)')
    if trimmed:
        print('  절반 넘게 잘린 항목:', ', '.join(name for name, _, _ in trimmed))
    print(f'저장: {SIGUNGU_PATH.relative_to(ROOT)} '
          f'({SIGUNGU_PATH.stat().st_size / 1024:.0f} KB)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
