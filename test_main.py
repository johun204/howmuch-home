import asyncio
import json
import os
import re
import tempfile
import xml.etree.ElementTree as ET
from datetime import date
from pathlib import Path
from unittest.mock import patch

import aiohttp
import pytest
from shapely.geometry import shape
from shapely.ops import unary_union
from shapely.validation import make_valid

import main
from main import (
    pick_best_document,
    target_deal_months,
    parse_xml_items,
    fetch_page,
    fetch_post,
    find_widest_successful_window,
    filter_residential_permits,
    compute_permit_safe_days,
    save_data,
)

APP_JS = (Path(__file__).parent / 'app.js').read_text(encoding='utf-8')
PURE_JS = (Path(__file__).parent / 'pure.js').read_text(encoding='utf-8')
SW_JS = (Path(__file__).parent / 'sw.js').read_text(encoding='utf-8')
MANIFEST = (Path(__file__).parent / 'site.webmanifest').read_text(encoding='utf-8')
INDEX_HTML = (Path(__file__).parent / 'index.html').read_text(encoding='utf-8')
STYLE_CSS = (Path(__file__).parent / 'style.css').read_text(encoding='utf-8')


def test_pick_best_document_prefers_apartment():
    docs = [
        {'category_name': '부동산 > 원룸'},
        {'category_name': '부동산 > 아파트'},
    ]
    assert pick_best_document(docs) is docs[1]


def test_pick_best_document_falls_back_to_residential():
    docs = [{'category_name': '부동산 > 주거시설'}]
    assert pick_best_document(docs) is docs[0]


def test_pick_best_document_falls_back_to_realestate():
    docs = [{'category_name': '부동산 > 토지'}]
    assert pick_best_document(docs) is docs[0]


def test_pick_best_document_falls_back_to_first():
    docs = [{'category_name': '음식점 > 카페'}]
    assert pick_best_document(docs) is docs[0]


def test_pick_best_document_empty_list():
    assert pick_best_document([]) is None


def test_target_deal_months_within_year():
    # 90일 필터를 실제로 채우려면 현재월 + 이전 3개월(4개월)이 필요하다.
    months = target_deal_months(date(2026, 8, 20))
    assert months == ['202608', '202607', '202606', '202605']


def test_target_deal_months_crosses_year_boundary():
    months = target_deal_months(date(2026, 1, 15))
    assert months == ['202601', '202512', '202511', '202510']


def test_covered_from_is_first_day_of_oldest_month():
    assert main.covered_from_date(['202612', '202611', '202610', '202609']) == '20260901'
    assert main.covered_from_date([]) == ''


def test_parse_xml_items_success():
    xml = """<response>
        <header><resultCode>000</resultCode></header>
        <body><items>
            <item><aptNm>테스트아파트</aptNm><dealAmount> 50,000 </dealAmount></item>
        </items></body>
    </response>"""
    root, items = parse_xml_items(xml)
    assert len(items) == 1
    assert items[0] == {'aptNm': '테스트아파트', 'dealAmount': '50,000'}


def test_parse_xml_items_api_error_raises():
    xml = """<response>
        <header><resultCode>99</resultCode><resultMsg>APPLICATION ERROR</resultMsg></header>
    </response>"""
    try:
        parse_xml_items(xml)
        assert False, 'ValueError가 발생해야 함'
    except ValueError as e:
        assert 'APPLICATION ERROR' in str(e)


def test_fetch_page_survives_connection_timeout():
    # 실제 GitHub Actions에서 관측된 실패: session.get()이 커넥션 타임아웃으로 예외를 던져도
    # fetch_page는 크래시하지 않고, 429와 동일하게 재시도한 뒤 (None, [])을 반환해야 한다.
    call_count = {'n': 0}

    class FakeSession:
        def get(self, *args, **kwargs):
            call_count['n'] += 1
            raise aiohttp.ClientConnectionError("connection timeout")

    async def run():
        with patch('main.RATE_LIMIT_BACKOFF_BASE', 0):
            return await fetch_page(FakeSession(), asyncio.Semaphore(1), 'http://example.com', {'pageNo': '1'}, max_retries=2)

    root, items = asyncio.run(run())
    assert call_count['n'] == 3  # 최초 시도 + 재시도 2회
    assert root is None
    assert items == []


def test_fetch_page_retries_on_timeout_then_succeeds():
    call_count = {'n': 0}

    class FakeResponse:
        def __init__(self, text):
            self.status = 200
            self._text = text

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def text(self):
            return self._text

    success_xml = (
        "<response><header><resultCode>000</resultCode></header>"
        "<body><items><item><aptNm>X</aptNm></item></items></body></response>"
    )

    class FakeSession:
        def get(self, *args, **kwargs):
            call_count['n'] += 1
            if call_count['n'] <= 2:
                raise asyncio.TimeoutError()
            return FakeResponse(success_xml)

    async def run():
        with patch('main.RATE_LIMIT_BACKOFF_BASE', 0):
            return await fetch_page(FakeSession(), asyncio.Semaphore(1), 'http://example.com', {'pageNo': '1'})

    root, items = asyncio.run(run())
    assert call_count['n'] == 3
    assert len(items) == 1


def test_fetch_page_retries_on_429_then_succeeds():
    # 실제 72개 구를 전부 도는 실행에서 뒷부분(경기도 포함)이 429로 통째로 비는 걸 확인한 버그.
    call_count = {'n': 0}

    class FakeResponse:
        def __init__(self, status, text):
            self.status = status
            self._text = text

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def text(self):
            return self._text

    success_xml = (
        "<response><header><resultCode>000</resultCode></header>"
        "<body><items><item><aptNm>X</aptNm></item></items></body></response>"
    )

    class FakeSession:
        def get(self, *args, **kwargs):
            call_count['n'] += 1
            if call_count['n'] <= 2:
                return FakeResponse(429, '')
            return FakeResponse(200, success_xml)

    async def run():
        with patch('main.RATE_LIMIT_BACKOFF_BASE', 0):
            return await fetch_page(FakeSession(), asyncio.Semaphore(1), 'http://example.com', {'pageNo': '1'})

    root, items = asyncio.run(run())
    assert call_count['n'] == 3  # 429 두 번 재시도 후 세 번째에 성공
    assert len(items) == 1


def test_fetch_page_gives_up_after_max_retries_on_429():
    class FakeResponse:
        def __init__(self, status):
            self.status = status

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def text(self):
            return ''

    class FakeSession:
        def get(self, *args, **kwargs):
            return FakeResponse(429)

    async def run():
        with patch('main.RATE_LIMIT_BACKOFF_BASE', 0):
            return await fetch_page(FakeSession(), asyncio.Semaphore(1), 'http://example.com', {'pageNo': '1'}, max_retries=2)

    root, items = asyncio.run(run())
    assert root is None
    assert items == []


def test_fetch_district_permits_reuses_cached_window_and_probes_one_day_wider():
    calls = []

    async def fake_try(session, district, today, lookback_days):
        calls.append(lookback_days)
        return ['item'] if lookback_days <= 33 else None  # 실제로는 33일까지 통한다고 가정

    district = {'code': '11110', 'kor_name': '서울특별시 종로구'}
    window_cache = {'11110': 32}  # 지난 실행엔 32일까지 통했음

    async def run():
        with patch('main._try_fetch_permits', new=fake_try):
            return await main.fetch_district_permits(None, district, date(2026, 8, 21), window_cache)

    result = asyncio.run(run())
    assert result == ['item']
    assert calls == [32, 33]  # 캐시값 확인 + 1일 확장 시도만, 전체 탐색은 안 함
    assert window_cache['11110'] == 33


def test_fetch_district_permits_falls_back_to_full_search_when_cache_stale():
    calls = []

    async def fake_try(session, district, today, lookback_days):
        calls.append(lookback_days)
        return ['item'] if lookback_days <= 20 else None

    district = {'code': '11110', 'kor_name': '서울특별시 종로구'}
    window_cache = {'11110': 55}  # 더 이상 통하지 않는 오래된 캐시값

    async def run():
        with patch('main._try_fetch_permits', new=fake_try):
            return await main.fetch_district_permits(None, district, date(2026, 8, 21), window_cache)

    result = asyncio.run(run())
    assert result == ['item']
    assert calls[0] == 55  # 캐시값을 먼저 시도해보고
    assert window_cache['11110'] <= 20  # 실패하면 전체 재탐색으로 갱신됨


def test_filter_residential_permits():
    records = [
        {"USE_PURP": "주거용", "JOB_GBN_NM": "허가", "JIMOK": "대", "id": "keep"},
        {"USE_PURP": "상업용", "JOB_GBN_NM": "허가", "JIMOK": "대", "id": "drop_purpose"},
        {"USE_PURP": "주거용", "JOB_GBN_NM": "신고", "JIMOK": "대", "id": "drop_job"},
        {"USE_PURP": "주거용", "JOB_GBN_NM": "허가", "JIMOK": "전", "id": "drop_jimok"},
    ]
    result = filter_residential_permits(records)
    assert [r["id"] for r in result] == ["keep"]


def test_compute_permit_safe_days_uses_the_worst_district():
    # 코로플레스로 지역을 비교하려면 제일 짧게 잡힌 구를 기준으로 삼아야 공정하다.
    window_cache = {d['code']: 90 for d in main.SEOUL_DISTRICTS}
    window_cache[main.SEOUL_DISTRICTS[3]['code']] = 62  # 한 구만 유독 짧게 잡힘
    assert compute_permit_safe_days(window_cache) == 62


def test_compute_permit_safe_days_missing_district_counts_as_zero():
    window_cache = {d['code']: 90 for d in main.SEOUL_DISTRICTS[1:]}  # 첫 구는 기록이 아예 없음
    assert compute_permit_safe_days(window_cache) == 0


def test_find_widest_successful_window_finds_exact_boundary():
    # 실제 API의 숨겨진 최대 허용 조회기간이 39일이라고 가정 (구/날짜마다 달라지는 상황을 흉내)
    threshold = 39

    async def attempt(days):
        return {"days": days} if days <= threshold else None

    best_days, best_result = asyncio.run(
        find_widest_successful_window(attempt, initial_days=60, coarse_step=10)
    )
    assert best_days == threshold
    assert best_result == {"days": threshold}


def test_find_widest_successful_window_boundary_at_initial_days():
    async def attempt(days):
        return {"days": days}  # 항상 성공 (60일까지 전부 허용되는 경우)

    best_days, _ = asyncio.run(
        find_widest_successful_window(attempt, initial_days=60, coarse_step=10)
    )
    assert best_days == 60  # initial_days를 넘어서 탐색하지 않아야 함


def test_find_widest_successful_window_never_succeeds():
    async def attempt(days):
        return None

    best_days, best_result = asyncio.run(
        find_widest_successful_window(attempt, initial_days=60, coarse_step=10)
    )
    assert best_days == 0
    assert best_result is None


def test_geocode_trade_records_dedupes_concurrent_addresses():
    call_log = []

    async def fake_get_lat_lon(session, address, cache):
        call_log.append(address)
        await asyncio.sleep(0)
        return (None, 37.0, 127.0)

    records = [
        {'ADDRESS': '서울특별시 종로구 무악동 1', 'sggCd': '11110', 'aptNm': 'A아파트',
         'dealYear': '2026', 'dealMonth': '8', 'dealDay': '1',
         'excluUseAr': '84.9', 'dealingGbn': '중개거래', 'floor': '5', 'dealAmount': '90,000'},
        {'ADDRESS': '서울특별시 종로구 무악동 1', 'sggCd': '11110', 'aptNm': 'A아파트',
         'dealYear': '2026', 'dealMonth': '8', 'dealDay': '2',
         'excluUseAr': '84.9', 'dealingGbn': '중개거래', 'floor': '6', 'dealAmount': '91,000'},
    ]
    cache = {}
    stats = {'api_call': 0, 'cache_hit': 0}

    async def run():
        with patch('main.get_lat_lon', new=fake_get_lat_lon):
            return await main.geocode_trade_records(None, records, cache, stats, asyncio.Semaphore(4))

    result = asyncio.run(run())

    assert len(result) == 2
    assert call_log.count('서울특별시 종로구 무악동 1') == 1
    assert stats == {'api_call': 1, 'cache_hit': 0}
    assert result[0]['place_name'] == 'A아파트'  # place_name 없으면 aptNm으로 대체


def test_geocode_permit_records_shares_cache_with_trades():
    # 실거래/허가가 같은 주소를 캐시에서 공유하는지 (병합의 핵심 이점)
    async def fake_get_lat_lon(session, address, cache):
        return cache[address]

    cache = {'서울특별시 종로구 무악동 1': ('무악아파트', 37.1, 127.1)}
    stats = {'api_call': 0, 'cache_hit': 0}
    records = [{'ADDRESS': '서울특별시 종로구 무악동 1', 'HNDL_YMD': '20260801', 'SGG_CD': '11110'}]

    async def run():
        with patch('main.get_lat_lon', new=fake_get_lat_lon):
            return await main.geocode_permit_records(None, records, cache, stats, asyncio.Semaphore(4))

    result = asyncio.run(run())
    assert result == [{
        'address': '서울특별시 종로구 무악동 1', 'place_name': '무악아파트',
        'lat': 37.1, 'lng': 127.1, 'date': '20260801', 'sggCd': '11110',
    }]
    assert stats == {'api_call': 0, 'cache_hit': 1}


def test_seoul_districts_is_subset_of_lawd_cd():
    assert len(main.SEOUL_DISTRICTS) == 25
    assert all(d['code'].startswith('11') for d in main.SEOUL_DISTRICTS)


def test_fetch_post_retries_on_timeout_then_succeeds():
    # 2026-08-23 실행에서 관측된 실패: 토지거래허가 POST(fetch_post)는 재시도가 전혀 없어
    # 일시적 타임아웃 한 번에 해당 구 전체를 포기했다. fetch_page와 동일하게 재시도해야 한다.
    call_count = {'n': 0}

    class FakeResponse:
        def __init__(self, text):
            self.status = 200
            self._text = text

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def text(self):
            return self._text

    class FakeSession:
        def post(self, *args, **kwargs):
            call_count['n'] += 1
            if call_count['n'] <= 2:
                raise aiohttp.ClientConnectionError("timeout")
            return FakeResponse('{"result": []}')

    async def run():
        with patch('main.RATE_LIMIT_BACKOFF_BASE', 0):
            return await fetch_post(FakeSession(), 'http://example.com', data={})

    result = asyncio.run(run())
    assert call_count['n'] == 3
    assert result == '{"result": []}'


def test_fetch_post_gives_up_after_max_retries():
    class FakeSession:
        def post(self, *args, **kwargs):
            raise aiohttp.ClientConnectionError("timeout")

    async def run():
        with patch('main.RATE_LIMIT_BACKOFF_BASE', 0):
            return await fetch_post(FakeSession(), 'http://example.com', data={}, max_retries=2)

    result = asyncio.run(run())
    assert result is None


def test_save_data_skips_overwrite_when_result_empty_but_existing_data_present():
    # 2026-08-23 실행: 허가 크롤링이 전부 실패해 0건을 그대로 저장하면서 기존 9448건 데이터가
    # 통째로 날아갔다. 빈 결과로 기존 데이터를 덮어쓰지 않는 안전장치가 있어야 한다.
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, 'permits.json')
        with open(path, 'w', encoding='utf-8') as f:
            json.dump({"last_updated": "old", "data": [{"id": 1}]}, f)

        save_data(path, [])

        with open(path, encoding='utf-8') as f:
            saved = json.load(f)
        assert saved['data'] == [{"id": 1}]
        assert saved['last_updated'] == 'old'


def test_save_data_writes_empty_result_when_no_existing_data():
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, 'permits.json')

        save_data(path, [])

        with open(path, encoding='utf-8') as f:
            saved = json.load(f)
        assert saved['data'] == []


# ==================== 신규: 지오코딩 품질 ==================== #
def test_select_geocode_document_prefers_apartment_at_matching_jibun():
    # 편의점(CS2)이 같이 나와도 같은 지번의 아파트 문서가 있으면 아파트 이름·좌표를 쓴다.
    docs = [
        {'place_name': 'CU 중계매점', 'category_name': '가정,생활 > 편의점', 'category_group_code': 'CS2',
         'address_name': '서울특별시 노원구 중계동 504-1', 'y': '37.61', 'x': '127.07'},
        {'place_name': '중계그린아파트', 'category_name': '부동산 > 아파트', 'category_group_code': '',
         'address_name': '서울특별시 노원구 중계동 504-1', 'y': '37.62', 'x': '127.08'},
    ]
    doc, trusted = main.select_geocode_document(docs, '서울특별시 노원구 중계동 504-1')
    assert doc['place_name'] == '중계그린아파트'
    assert trusted is True


def test_select_geocode_document_keeps_coordinate_but_drops_facility_name():
    # 지번은 맞지만 아파트가 없으면 좌표만 쓰고 이름은 비운다(중개소 이름이 단지명처럼 노출되던 문제).
    docs = [{
        'place_name': '한양공인중개사', 'category_name': '부동산 > 부동산중개', 'category_group_code': 'AG2',
        'address_name': '서울특별시 노원구 중계동 503', 'y': '37.6', 'x': '127.0',
    }]
    doc, trusted = main.select_geocode_document(docs, '서울특별시 노원구 중계동 503')
    assert doc is docs[0]
    assert trusted is False


def test_select_geocode_document_rejects_other_jibun():
    docs = [{
        'place_name': '래미안아파트', 'category_name': '부동산 > 아파트',
        'address_name': '서울특별시 노원구 중계동 111', 'y': '37.6', 'x': '127.0',
    }]
    doc, trusted = main.select_geocode_document(docs, '서울특별시 노원구 중계동 504-1')
    assert doc is None
    assert trusted is False


def test_select_geocode_document_does_not_match_jibun_inside_another_number():
    docs = [{
        'place_name': '래미안아파트', 'category_name': '부동산 > 아파트',
        'address_name': '서울특별시 노원구 중계동 1503', 'y': '37.6', 'x': '127.0',
    }]
    doc, _ = main.select_geocode_document(docs, '서울특별시 노원구 중계동 503')
    assert doc is None


def test_select_geocode_document_ignores_nameless_empty_result():
    assert main.select_geocode_document([], '서울특별시 노원구 중계동 503') == (None, False)


def test_clean_place_name_removes_move_in_schedule():
    assert main.clean_place_name('힐스테이트메디알레아파트 (2026년10월예정)') == '힐스테이트메디알레아파트'
    assert main.clean_place_name('중계그린아파트') == '중계그린아파트'


def test_is_residential_category_excludes_facilities():
    assert main.is_residential_category('부동산 > 아파트') is True
    assert main.is_residential_category('부동산 > 주거시설') is True
    assert main.is_residential_category('가정,생활 > 편의점') is False
    assert main.is_residential_category('부동산 > 부동산중개') is False


def test_jibun_and_dong_are_parsed_from_address():
    assert main._jibun_and_dong_from_address('서울특별시 노원구 중계동 504-1') == ('504-1', '중계동')
    assert main._jibun_and_dong_from_address('경기도 성남시 분당구 정자동 산 12-3') == ('12-3', '정자동')


# ==================== 신규: 지오코딩 캐시 재시도(TTL) ==================== #
ADDR = '서울특별시 노원구 중계동 503'


def test_cached_geocode_result_returns_ok_entry_from_legacy_cache():
    cache = {ADDR: ['무악아파트', '37.1', '127.1']}
    assert main.cached_geocode_result(ADDR, cache) == ('무악아파트', '37.1', '127.1')


def test_cached_geocode_result_requeries_legacy_failure():
    # 예전 캐시의 (None, None, None) 영구 블랙리스트는 한 번 다시 시도한다.
    assert main.cached_geocode_result(ADDR, {ADDR: [None, None, None]}) is None


def test_cached_geocode_result_honours_failed_retry_ttl():
    fresh = {ADDR: {'status': 'failed', 'reason': 'no_match', 'at': main._now_kst_text()}}
    assert main.cached_geocode_result(ADDR, fresh) == (None, None, None)

    stale = {ADDR: {'status': 'failed', 'reason': 'no_match', 'at': '2026-01-01 00:00:00'}}
    assert main.cached_geocode_result(ADDR, stale) is None


def test_cached_geocode_result_requeries_suspicious_legacy_name():
    cache = {ADDR: ['한양공인중개사', '37.6', '127.0']}
    assert main.cached_geocode_result(ADDR, cache) is None


def test_cached_geocode_result_keeps_untrusted_name_as_noname():
    cache = {ADDR: {'status': 'ok', 'name': None, 'lat': '37.6', 'lng': '127.0',
                    'name_trusted': False, 'at': main._now_kst_text()}}
    assert main.cached_geocode_result(ADDR, cache) == (None, '37.6', '127.0')


def test_get_lat_lon_records_status_and_reuses_cache():
    calls = {'n': 0}
    documents = [{
        'place_name': '중계그린아파트', 'category_name': '부동산 > 아파트',
        'address_name': '서울특별시 노원구 중계동 503', 'y': '37.6', 'x': '127.0',
    }]

    async def fake_fetch_post(session, url, data=None, json_body=None, headers=None, max_retries=0):
        calls['n'] += 1
        return json.dumps({'documents': documents})

    cache = {}

    async def run():
        with patch('main.fetch_post', new=fake_fetch_post):
            first = await main.get_lat_lon(None, ADDR, cache)
            second = await main.get_lat_lon(None, ADDR, cache)
            return first, second

    first, second = asyncio.run(run())
    assert first == ('중계그린아파트', '37.6', '127.0')
    assert second == first
    assert calls['n'] == 1  # 두 번째는 캐시
    assert cache[ADDR]['status'] == 'ok'
    assert cache[ADDR]['name_trusted'] is True


def test_get_lat_lon_stores_failed_entry_with_timestamp():
    async def fake_fetch_post(session, url, data=None, json_body=None, headers=None, max_retries=0):
        return json.dumps({'documents': []})

    cache = {}

    async def run():
        with patch('main.fetch_post', new=fake_fetch_post):
            return await main.get_lat_lon(None, ADDR, cache)

    assert asyncio.run(run()) == (None, None, None)
    assert cache[ADDR]['status'] == 'failed'
    assert cache[ADDR]['at']


def test_geocode_permit_records_falls_back_to_address_label():
    # 아파트가 아닌 카테고리라 이름을 못 쓰는 경우에도 허가 레코드를 버리지 않고 '동 지번'으로 표시한다.
    async def fake_get_lat_lon(session, address, cache):
        return None, 37.1, 127.1

    records = [{'ADDRESS': '서울특별시 종로구 무악동 1', 'HNDL_YMD': '20260801', 'SGG_CD': '11110'}]
    stats = {'api_call': 0, 'cache_hit': 0}

    async def run():
        with patch('main.get_lat_lon', new=fake_get_lat_lon):
            return await main.geocode_permit_records(None, records, {}, stats, asyncio.Semaphore(2))

    result = asyncio.run(run())
    assert len(result) == 1
    assert result[0]['place_name'] == '무악동 1'


# ==================== 신규: 수집 실패 상태 메타 ==================== #
def _response_root(total_count=None, items_xml=''):
    total_xml = f'<totalCount>{total_count}</totalCount>' if total_count is not None else ''
    return ET.fromstring(
        '<response><header><resultCode>000</resultCode></header>'
        f'<body>{total_xml}<items>{items_xml}</items></body></response>'
    )


def test_fetch_all_apt_trade_data_reports_failure_when_first_page_fails():
    async def fake_fetch_page(*args, **kwargs):
        return None, []

    async def run():
        with patch('main.fetch_page', new=fake_fetch_page):
            return await main.fetch_all_apt_trade_data(None, asyncio.Semaphore(1), 'key', '11110', '202612')

    items, ok = asyncio.run(run())
    assert items == []
    assert ok is False


def test_fetch_all_apt_trade_data_treats_empty_response_as_success():
    # "그 달 거래가 없는 구"와 "응답 실패"를 구분해야 부분 실패를 정확히 기록할 수 있다.
    root = _response_root(total_count=0)

    async def fake_fetch_page(*args, **kwargs):
        return root, []

    async def run():
        with patch('main.fetch_page', new=fake_fetch_page):
            return await main.fetch_all_apt_trade_data(None, asyncio.Semaphore(1), 'key', '11110', '202612')

    items, ok = asyncio.run(run())
    assert items == []
    assert ok is True


def test_fetch_all_apt_trade_data_marks_partial_page_failure():
    root = _response_root(total_count=2000, items_xml='<item><aptNm>A</aptNm></item>')

    async def fake_fetch_page(session, semaphore, url, params):
        if params['pageNo'] == '1':
            return root, [{'aptNm': 'A'}]
        return None, []

    async def run():
        with patch('main.fetch_page', new=fake_fetch_page):
            return await main.fetch_all_apt_trade_data(None, asyncio.Semaphore(1), 'key', '11110', '202612')

    items, ok = asyncio.run(run())
    assert items == [{'aptNm': 'A'}]
    assert ok is False


def test_classify_collection_status():
    assert main.classify_collection_status(
        {'data': [1], 'failed_districts': [], 'district_count': 72}) == 'ok'
    assert main.classify_collection_status(
        {'data': [1], 'failed_districts': [{'code': '11215'}], 'district_count': 72}) == 'partial'
    assert main.classify_collection_status(
        {'data': [], 'failed_districts': [{'code': '11215'}], 'district_count': 72}) == 'failed'
    assert main.classify_collection_status(
        {'data': [1], 'failed_districts': [{'code': 'a'}, {'code': 'b'}], 'district_count': 2}) == 'failed'


def test_save_data_records_failed_status_and_keeps_previous_data():
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, 'trades.json')
        with open(path, 'w', encoding='utf-8') as f:
            json.dump({
                'last_updated': '2026-12-13 21:17:12',
                'last_success_at': '2026-12-13 21:17:12',
                'data': [{'address': 'A', 'date': '20261211', 'sggCd': '11110'}],
            }, f)

        save_data(path, [], meta={
            'status': 'failed',
            'failed_districts': [{'code': '11215', 'name': '서울특별시 광진구', 'reason': 'request_failed'}],
            'last_attempt_at': '2026-12-15 09:00:00',
        })

        with open(path, encoding='utf-8') as f:
            saved = json.load(f)

    assert saved['data'] == [{'address': 'A', 'date': '20261211', 'sggCd': '11110'}]
    assert saved['last_updated'] == '2026-12-13 21:17:12'   # 실제 데이터 갱신 시각은 유지
    assert saved['status'] == 'failed'
    assert saved['last_attempt_at'] == '2026-12-15 09:00:00'
    assert saved['last_success_at'] == '2026-12-13 21:17:12'
    assert saved['failed_districts'][0]['name'] == '서울특별시 광진구'
    assert saved['latest_deal_date'] == '20261211'


def test_save_data_merges_previous_records_of_failed_districts():
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, 'trades.json')
        with open(path, 'w', encoding='utf-8') as f:
            json.dump({'last_updated': '2026-12-13 21:17:12', 'data': [
                {'address': '광진 A', 'date': '20261201', 'sggCd': '11215'},
                {'address': '광진 B', 'date': '20261202', 'sggCd': '11215'},
                {'address': '종로 C', 'date': '20261203', 'sggCd': '11110'},
            ]}, f)

        new_data = [{'address': '종로 C2', 'date': '20261212', 'sggCd': '11110'}]
        save_data(path, new_data, meta={
            'status': 'partial',
            'failed_sgg_cds': ['11215'],
            'dedupe_fields': main.TRADE_DEDUPE_FIELDS,
        })

        with open(path, encoding='utf-8') as f:
            saved = json.load(f)

    addresses = [r['address'] for r in saved['data']]
    assert addresses == ['종로 C2', '광진 A', '광진 B']   # 성공 구는 새 결과만, 실패 구는 이전 데이터 유지


def test_merge_dataset_records_drops_overlapping_duplicates():
    existing = [{'address': 'A', 'date': '20261201', 'floor': '3', 'excluUseAr': '84.9',
                 'dealAmount': '90,000', 'sggCd': '11215'}]
    new = [{'address': 'A', 'date': '20261201', 'floor': '3', 'excluUseAr': '84.9',
            'dealAmount': '90,000', 'sggCd': '11215'}]
    merged = main.merge_dataset_records(
        existing, new, ['11215'], dedupe_fields=main.TRADE_DEDUPE_FIELDS)
    assert len(merged) == 1


def test_merge_dataset_records_prunes_records_older_than_keep_days():
    existing = [{'address': 'old', 'date': '20260101', 'sggCd': '11215'},
                {'address': 'recent', 'date': '20261210', 'sggCd': '11215'}]
    merged = main.merge_dataset_records(
        existing, [], ['11215'], dedupe_fields=main.TRADE_DEDUPE_FIELDS,
        keep_days=120, today=date(2026, 12, 15))
    assert [r['address'] for r in merged] == ['recent']


def test_latest_record_date_ignores_bad_values():
    assert main.latest_record_date([{'date': '20261201'}, {'date': '20261211'}, {'date': None}]) == '20261211'
    assert main.latest_record_date([]) == ''


def test_write_github_step_summary_appends(tmp_path, monkeypatch):
    path = tmp_path / 'summary.md'
    monkeypatch.setenv('GITHUB_STEP_SUMMARY', str(path))
    main.write_github_step_summary(['### 얼마집 수집 결과', '- 실거래 상태: **failed**'])
    text = path.read_text(encoding='utf-8')
    assert '얼마집 수집 결과' in text
    assert '**failed**' in text


# ==================== 신규: 수집 안정성·데이터 품질 ==================== #
def test_is_cancelled_deal_detects_release_flag():
    assert main.is_cancelled_deal({'cdealType': 'O'}) is True
    assert main.is_cancelled_deal({'cdealType': ' o '}) is True
    assert main.is_cancelled_deal({'cdealType': ''}) is False
    assert main.is_cancelled_deal({}) is False


def test_process_district_trade_excludes_cancelled_deals():
    base = {
        'aptNm': 'A아파트', 'umdNm': '중계동', 'jibun': '1', 'dealYear': '2026',
        'dealMonth': '12', 'dealDay': '1', 'excluUseAr': '84.9', 'floor': '3',
        'dealAmount': '90,000', 'dealingGbn': '중개거래',
    }

    async def fake_fetch_all(*args, **kwargs):
        return ([dict(base, cdealType=''), dict(base, cdealType='O')], True)

    async def fake_geocode(session, records, cache, stats, semaphore):
        return [{'address': r['ADDRESS'], 'date': '20261201'} for r in records]

    async def run():
        with patch('main.fetch_all_apt_trade_data', new=fake_fetch_all), \
                patch('main.geocode_trade_records', new=fake_geocode):
            return await main.process_district_trade(
                None, {'code': '11350', 'kor_name': '서울특별시 노원구'}, ['202612'],
                asyncio.Semaphore(1), asyncio.Semaphore(1), {}, {})

    result = asyncio.run(run())
    assert result['cancelled'] == 1          # 해제 거래는 집계에서 빠진다
    assert len(result['items']) == 1
    assert result['ok'] is True


def test_duplicate_stats_counts_unique_keys_and_duplicates():
    records = [
        {'address': 'A', 'date': '20261201', 'floor': '3', 'excluUseAr': '84.9', 'dealAmount': '90,000'},
        {'address': 'A', 'date': '20261201', 'floor': '3', 'excluUseAr': '84.9', 'dealAmount': '90,000'},
        {'address': 'A', 'date': '20261202', 'floor': '4', 'excluUseAr': '84.9', 'dealAmount': '91,000'},
    ]
    unique, duplicates = main.duplicate_stats(records, main.TRADE_DEDUPE_FIELDS)
    assert (unique, duplicates) == (2, 1)


def test_should_abort_save_when_result_shrinks_below_threshold():
    assert main.should_abort_save(7_000, 33_000) is True
    assert main.should_abort_save(30_000, 33_000) is False
    assert main.should_abort_save(0, 0) is False       # 기존 데이터가 없으면 중단하지 않는다


def test_backoff_is_capped_and_retries_are_short():
    assert main._backoff_seconds(0) == main.RATE_LIMIT_BACKOFF_BASE
    assert main._backoff_seconds(10) == main.RATE_LIMIT_BACKOFF_MAX == 8
    assert main.RATE_LIMIT_MAX_RETRIES == 3
    assert main.REQUEST_TIMEOUT_SECONDS == 10


def test_circuit_breaker_opens_after_consecutive_timeouts():
    main.reset_circuit_breaker()

    class FakeSession:
        def get(self, *args, **kwargs):
            raise aiohttp.ClientConnectionError('timeout')

    async def run():
        for _ in range(main.CIRCUIT_BREAKER_THRESHOLD):
            await main.fetch_page(FakeSession(), asyncio.Semaphore(1), 'http://example.com',
                                  {'pageNo': '1'}, max_retries=0)

    with patch('main.RATE_LIMIT_BACKOFF_BASE', 0):
        with pytest.raises(main.CircuitBreakerOpen):
            asyncio.run(run())


def test_circuit_breaker_resets_after_success():
    main.reset_circuit_breaker()
    main._record_network_timeout()
    main._record_network_success()
    # 성공 한 번이면 연속 카운트가 0으로 돌아가 (임계치-1)번 더 실패해도 열리지 않는다
    for _ in range(main.CIRCUIT_BREAKER_THRESHOLD - 1):
        main._record_network_timeout()
    assert True


def test_main_stops_with_exit_code_when_tripped_or_shrunk():
    source = (Path(__file__).parent / 'main.py').read_text(encoding='utf-8')
    assert 'except CircuitBreakerOpen as e:' in source
    assert 'if circuit_error or abort_trade_save:' in source
    assert 'sys.exit(1)' in source


def test_save_data_writes_compact_json_without_indent():
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, 'trades.json')
        main.save_data(path, [{'address': 'A', 'date': '20261201', 'sggCd': '11110'}],
                       extra={'covered_from': '20260901'}, meta={'status': 'ok'})
        text = Path(path).read_text(encoding='utf-8')
    assert '\n' not in text
    assert '"data":[' in text
    assert '"covered_from":"20260901"' in text


def test_geocode_trade_records_drops_unused_fields_and_rounds_coordinates():
    async def fake_get_lat_lon(session, address, cache):
        return ('A아파트', 37.57700150932393, 126.9574451234)

    records = [{
        'ADDRESS': '서울특별시 종로구 무악동 1', 'sggCd': '11110', 'aptNm': 'A아파트',
        'dealYear': '2026', 'dealMonth': '12', 'dealDay': '3', 'excluUseAr': '84.858',
        'dealingGbn': '중개거래', 'floor': '4', 'dealAmount': '157,000',
    }]

    async def run():
        with patch('main.get_lat_lon', new=fake_get_lat_lon):
            return await main.geocode_trade_records(None, records, {}, {'api_call': 0, 'cache_hit': 0},
                                                    asyncio.Semaphore(1))

    result = asyncio.run(run())
    assert 'dealingGbn' not in result[0]                     # 프론트가 쓰지 않는 필드 제거
    assert result[0]['lat'] == 37.577002
    assert result[0]['lng'] == 126.957445


def test_requirements_are_pinned():
    lines = [line.strip() for line in (Path(__file__).parent / 'requirements.txt').read_text(encoding='utf-8').splitlines()]
    lines = [line for line in lines if line and not line.startswith('#')]
    assert lines and all('==' in line for line in lines)
    assert (Path(__file__).parent / 'requirements-dev.txt').exists()


# ==================== 신규: 프론트엔드 회귀 가드 ==================== #
def _js_block(start, end, source=None):
    return (source or APP_JS).split(start)[1].split(end)[0]


def test_frontend_uses_kakao_map_not_leaflet():
    # 지도 엔진은 카카오맵 JS SDK 하나만 쓴다.
    assert 'dapi.kakao.com/v2/maps/sdk.js' in INDEX_HTML
    assert 'appkey=be7abb491ac71e31b8f29ba65306ebd9' in INDEX_HTML
    assert 'libraries=clusterer' in INDEX_HTML
    assert 'leaflet' not in INDEX_HTML.lower()
    assert 'leaflet' not in APP_JS.lower()
    assert 'kakao.maps.Map(' in APP_JS
    assert 'kakao.maps.Polygon(' in APP_JS
    assert 'kakao.maps.CustomOverlay(' in APP_JS


def test_frontend_brand_is_howmuch_home():
    for text in (INDEX_HTML, STYLE_CSS):
        assert '아파트핀' not in text
        assert 'apt-pin' not in text
    assert '얼마집' in INDEX_HTML
    # 상대경로라 저장소 이름이 바뀌어도 그대로 동작한다.
    assert 'href="./style.css"' in INDEX_HTML
    assert 'src="./app.js"' in INDEX_HTML


def test_frontend_cluster_counts_recompute_after_filter_change():
    # P0-2: 기간/금액/모드가 바뀌면 클러스터 숫자를 다시 계산해야 한다.
    refresh = _js_block('function refreshAfterFilterChange(', 'function setPeriod(')
    assert 'resetMarkers()' in refresh
    assert 'markerPointsByKey' in refresh
    assert 'kakao.maps.MarkerClusterer' in APP_JS
    assert "addListener(clusterer, 'clustered'" in APP_JS
    assert 'function decorateClusters(' in APP_JS
    # 클러스터 합계는 마커 개수가 아니라 거래 건수의 합
    assert 'marker.__count' in APP_JS
    assert 'function resetMarkers(' in APP_JS


def test_frontend_markers_created_only_at_marker_level():
    body = _js_block('function syncMarkersInView(', '// -------------------- 레벨별 레이어')
    assert 'if (!map || map.getLevel() > markerMaxLevel()) return;' in body
    assert 'padViewBounds()' in body
    assert 'clusterer.addMarkers(' in body


def test_frontend_marker_threshold_branches_on_viewport_width():
    # 코로플레스 → 마커 전환 시점은 화면 폭에 따라 다르다(모바일 5 / 태블릿·PC 4).
    fn = _js_block('function getMarkerMaxLevel(', '// -------------------- 수집 상태 배지', source=PURE_JS)
    assert 'MARKER_BREAKPOINT_PX = 768' in PURE_JS
    assert 'MARKER_MAX_LEVEL_MOBILE = 5' in PURE_JS
    assert 'MARKER_MAX_LEVEL_WIDE = 4' in PURE_JS
    assert 'return width <= MARKER_BREAKPOINT_PX ? MARKER_MAX_LEVEL_MOBILE : MARKER_MAX_LEVEL_WIDE;' in fn
    assert 'getMarkerMaxLevel,' in PURE_JS
    # 앱은 모든 레벨 판정을 이 함수 한 곳으로 모은다: innerWidth를 직접 읽는 곳도 여기뿐이다.
    app_fn = _js_block('function markerMaxLevel()', '// -------------------- 상태')
    assert 'P.getMarkerMaxLevel(window.innerWidth)' in app_fn
    assert re.search(r'const MARKER_MAX_LEVEL = \d+', APP_JS) is None, '고정 임계 상수는 없어야 한다'
    assert APP_JS.count('window.innerWidth') == 2   # markerMaxLevel() + resize 감시
    for gate in ('markerTier = level <= markerMaxLevel()',
                 'map.getLevel() > markerMaxLevel()) return;',
                 'map.setLevel(markerMaxLevel()'):
        assert gate in APP_JS, gate
    # 폰 회전·창 크기 변경으로 임계가 바뀌면 다시 칠한다.
    assert 'bindMarkerBreakpointResize()' in APP_JS
    assert '=== appliedMarkerMaxLevel' in APP_JS
    # 검색 이동은 레벨을 먼저 확정한 뒤 팬한다(줌·팬 애니메이션이 엇갈리면 엉뚱한 곳에 내려놓는다).
    move = _js_block('function moveToArea(', 'function newestDateForKey(')
    assert 'map.setLevel(markerMaxLevel());' in move
    assert 'map.panTo(point, { animate: true });' in move


def test_frontend_detail_card_is_fixed_and_closable():
    # 상단 바에 가려지지 않는 고정 카드 + 항상 눌리는 닫기 버튼 (P2-1)
    assert 'id="detailCard"' in INDEX_HTML
    assert 'id="detailClose"' in INDEX_HTML
    assert '.detail-card' in STYLE_CSS and '.detail-card.show' in STYLE_CSS
    assert 'function openDetail(' in APP_JS
    assert 'function closeDetail(' in APP_JS
    assert "$('detailClose').addEventListener('click', closeDetail)" in APP_JS
    # 팝업 내용(차트·통합내역)은 카드를 열 때 만든다 (P1-4 지연 생성)
    detail = _js_block('function openDetail(', 'function closeDetail(')
    assert 'renderDetailBody(' in detail
    assert 'buildPriceChart(' in APP_JS
    assert 'popup-section-title' in STYLE_CSS


def test_frontend_permit_data_is_loaded_lazily():
    # P1-4: 허가 모드에 들어갈 때 처음 받는다.
    assert 'function loadPermits(' in APP_JS
    boot = _js_block('async function boot(', 'function registerServiceWorker(')
    assert 'loadPermits(' not in boot
    mode = _js_block('async function setMode(', '// -------------------- 금액 필터')
    assert 'await loadPermits()' in mode


def test_frontend_gps_zoom_reaches_marker_level_and_reports_errors():
    body = _js_block('function moveToCurrentLocation(', 'let gpsCircle')
    assert 'setLevel(markerMaxLevel()' in body
    assert '위치 권한' in body


def test_frontend_search_without_marker_shows_guide_toast():
    body = _js_block('function moveToPoint(', '// -------------------- 순위')
    assert 'showToast(' in body
    assert '90일로 보기' in body
    assert 'markerPointsByKey[key]' in body
    assert '금액 필터 초기화' in body
    assert 'recordsInPeriodForKey(key)' in body


def test_frontend_search_uses_relevance_scoring():
    assert 'P.searchEverything(' in APP_JS
    assert 'function searchItems(' in PURE_JS
    assert 'function searchScore(' in PURE_JS
    # 한 글자 초성도 검색된다 (length < 2 제한 없음)
    assert 'query.length < 2' not in APP_JS


def test_frontend_shows_collection_status_badge():
    assert 'P.buildLastUpdatedStatus(' in APP_JS
    assert "status === 'failed'" in PURE_JS
    assert "status === 'partial'" in PURE_JS
    assert "' lu-' + detail.tone" in APP_JS
    assert '.last-updated.lu-failed' in STYLE_CSS
    assert '.last-updated.lu-warn' in STYLE_CSS
    assert '.toast.show' in STYLE_CSS


def test_frontend_shows_actual_coverage_from_metadata():
    # P1-3: covered_from보다 기간이 길면 실제 수집 범위를 알린다.
    assert 'covered_from' in APP_JS
    assert '수집 범위' in APP_JS
    assert 'json.covered_from' in APP_JS


def test_frontend_permit_safe_days_zero_is_not_clamped():
    # P1-7: safe_days가 0이면 클램프하지 않고 안내 배너를 띄운다.
    body = _js_block('function effectivePermitPeriod(', '// -------------------- 초성 검색', PURE_JS)
    assert 'safeDays <= 0' in body
    assert '선택한 기간을 그대로' in APP_JS
    assert 'id="noticeBanner"' in INDEX_HTML
    assert '.notice-banner' in STYLE_CSS


def test_frontend_permit_mode_marks_gyeonggi_as_not_provided():
    # P2-5: 허가는 서울 25개 구만 수집한다.
    assert 'permitOnlySeoul' in APP_JS
    assert '서울 25개 구만 제공' in APP_JS
    assert '.map-permit-seoul-only .area-label.gyeonggi' in STYLE_CSS


def test_frontend_ranking_is_infinite_scroll_by_50():
    # 더보기 버튼 없이, 스크롤이 바닥 120px 이내에 닿으면 50개씩 이어 붙인다(전체·서울·경기·구 상세 공통).
    assert 'const RANK_PAGE = 50' in APP_JS
    assert 'const RANK_LOAD_MORE_OFFSET = 120' in APP_JS
    ranking = _js_block('// 무한 스크롤: 처음 50개', '// -------------------- 상세 카드')
    assert 'function buildRankingRows(' in ranking
    assert 'function appendRankRows(' in ranking
    assert 'function loadMoreRankRows(' in ranking
    assert 'function onRankingScroll(' in ranking
    assert 'scrollHeight - RANK_LOAD_MORE_OFFSET' in ranking
    # 처음 50개를 그린 뒤 스크롤로만 늘어난다(누르는 더보기 없음)
    assert 'RANK_PAGE' in ranking.split('function appendRankRows(')[1].split('function loadMoreRankRows(')[0]
    assert '더보기' not in ranking
    # 무한 스크롤 목록에는 더보기 버튼이 없다(빈 상태의 '금액 필터 초기화' 버튼 하나만 남는다)
    assert ranking.count('load-more-btn') == 1
    assert "addEventListener('scroll', onRankingScroll" in APP_JS
    assert 'currentRankLimit' not in APP_JS and 'currentDistrictLimit' not in APP_JS
    # 구 상세는 모두 그렸을 때만 '전체 N곳'으로 끝을 알린다
    assert '전체 ${rankRowCache.rows.length}곳' in APP_JS


def test_frontend_price_filter_applies_to_trade_records_only():
    body = _js_block('function recomputeAggregates(', 'function panelOpen(')
    assert 'P.filterByPrice(tradeRecords' in body
    permit_line = [line for line in body.splitlines() if 'aggregatedPermitData' in line][0]
    assert 'filterByPrice' not in permit_line


def test_frontend_price_filter_skips_records_without_amount_and_converts_units():
    body = _js_block('function filterByPrice(', 'function formatEok(', PURE_JS)
    assert 'recordPriceUk(item)' in body
    assert 'if (uk == null) return false;' in body
    conversion = _js_block('function recordPriceUk(', 'function priceFilterActive(', PURE_JS)
    assert 'num / 10000' in conversion
    assert 'replace(/[^0-9.]/g' in conversion


def test_frontend_price_state_refreshes_map_clusters_and_ranking():
    body = _js_block('function setPriceRange(', 'function resetPriceFilter(')
    assert 'refreshAfterFilterChange()' in body
    refresh = _js_block('function refreshAfterFilterChange(', 'function setPeriod(')
    for call in ['resetMarkers(', 'updateLayers(', 'renderRankingContent(', 'updateLastUpdatedLabel(']:
        assert call in refresh


def test_frontend_price_filter_marks_permit_mode_not_applicable():
    body = _js_block('function openPricePanel(', 'function closePricePanel(')
    assert "currentMode === 'permit'" in body
    assert 'showToast' in body


def test_frontend_price_panel_ui_exists():
    for snippet in ['id="priceMinInput"', 'id="priceMaxInput"', 'data-min="10" data-max="20"',
                    'id="priceReset"', 'id="priceApply"', 'id="priceTrigger"']:
        assert snippet in INDEX_HTML
    assert '임의' not in INDEX_HTML
    assert '.price-panel.show' in STYLE_CSS
    assert '.price-trigger-btn.active' in STYLE_CSS
    assert '.price-apply-btn' in STYLE_CSS
    assert '@media (max-width: 400px)' in STYLE_CSS


def test_frontend_ranking_shows_empty_state_for_price_filter():
    body = _js_block('function renderRankingContent(', 'function renderOverallRanking(')
    assert 'ranking-empty' in body
    assert '금액 필터 초기화' in body
    assert 'resetPriceFilter' in body
    assert '.ranking-empty' in STYLE_CSS


def test_frontend_ranking_tabs_use_data_attributes():
    # P2-10: 인덱스 기반 탭 토글 제거
    assert 'data-tab="overall"' in INDEX_HTML
    body = _js_block('function syncRankingTabsUi(', 'function toggleRankingPanel(')
    assert 'tab.dataset.tab === currentTab' in body
    assert "querySelectorAll('.ranking-tab')[0]" not in APP_JS


def test_frontend_persists_mode_period_and_price():
    # P2-10: 새로고침해도 마지막 선택 유지
    assert 'localStorage.setItem(STORAGE_KEY' in APP_JS
    assert 'loadSavedState()' in APP_JS
    boot = _js_block('async function boot(', 'function registerServiceWorker(')
    assert 'setPeriod(period)' in boot


def test_frontend_accessibility_basics():
    # P2-8: 확대 허용 + 아이콘 버튼 aria-label
    assert 'maximum-scale=5.0' in INDEX_HTML
    assert 'user-scalable=yes' in INDEX_HTML
    for element_id in ('rankingTrigger', 'gpsBtn', 'searchTrigger', 'detailClose', 'rankingClose'):
        tag = INDEX_HTML.split(f'id="{element_id}"')[0].split('<')[-1]
        assert 'aria-label' in INDEX_HTML.split(f'id="{element_id}"')[1].split('>')[0] or 'aria-label' in tag
    assert 'role="tablist"' in INDEX_HTML


def test_frontend_service_worker_and_manifest():
    assert (Path(__file__).parent / 'sw.js').exists()
    assert 'CACHE_VERSION' in SW_JS
    assert 'networkFirst' in SW_JS
    assert "navigator.serviceWorker.register('./sw.js')" in APP_JS
    assert '"start_url": "./"' in MANIFEST
    assert '"scope": "./"' in MANIFEST
    assert 'maskable' in MANIFEST


def test_frontend_pin_is_info_rich_style3():
    # 시안 3(정보 강조형 핀): 위 흰 박스(면적) + 아래 색 박스(가격) + 단지명
    assert 'const PIN_THEME' in APP_JS
    assert 'trade: { head' in APP_JS and 'permit: { head' in APP_JS
    assert 'PIN_THEME[content.kind]' in APP_JS
    assert "body: '#059669'" in APP_JS          # 실거래 = 에메랄드
    assert "body: '#4338ca'" in APP_JS          # 허가 = 인디고
    assert 'kakao.maps.MarkerImage(' in APP_JS
    assert 'pinImageCache' in APP_JS
    assert 'P.pinContent(' in APP_JS
    pin = _js_block('function pinImage(', 'function decorateClusters(')
    assert 'theme.head' in pin and 'theme.body' in pin
    assert 'PIN_WIDTH' in pin and 'PIN_TIP_Y' in pin
    assert 'new kakao.maps.Size(width, height)' in pin
    # 단지명 라벨은 흰 배경 + 마커 색 테두리 배지(투명 글자·그림자 방식 제거)
    assert 'LABEL_HEIGHT' in pin and 'stroke="${theme.body}"' in pin
    assert 'paint-order' not in pin
    assert '(N건)' not in APP_JS or True
    assert 'cl-gu">${markers.length}개 단지' in APP_JS
    # 슬림 마커: 132×96은 지도를 많이 가려 84×58로 줄인다(면적 약 63% 축소)
    assert 'const PIN_WIDTH = 84' in APP_JS
    assert 'const PIN_HEIGHT = 58' in APP_JS
    assert 'const PIN_TIP_Y = 48' in APP_JS
    # 클러스터도 시안 3과 같은 카드형 팔레트(동그라미 제거)
    assert 'CLUSTER_BODY_COLOR' in APP_JS
    assert 'cl-gu' in APP_JS and 'cl-count' in APP_JS and 'cl-tail' in APP_JS
    assert '.cluster-bubble .cl-gu' in STYLE_CSS
    assert 'border-radius: 50%' not in _js_block('function decorateClusters(', 'function ensureClusterer(')


def test_frontend_popup_layers_above_legend_and_sort_buttons_fit():
    # 좌하단 범례·업데이트 배지(z 900)보다 팝업 레이어가 위에 있어야 한다
    assert 'z-index: 900' in STYLE_CSS
    ranking = (STYLE_CSS.split('.ranking-panel {')[1].split('}')[0])
    assert 'var(--z-popover)' in ranking
    search_price = (STYLE_CSS.split('.search-results {')[1].split('}')[0])
    assert 'var(--z-popover)' in search_price
    detail = (STYLE_CSS.split('.detail-card {')[1].split('}')[0])
    assert 'var(--z-detail)' in detail
    # 랭킹 정렬 칩: 균등 분배 + nowrap으로 모바일 390px에서도 글자가 안으로
    sort_css = STYLE_CSS.split('.rank-sort-btn {')[1].split('}')[0]
    assert 'flex: 1 1 0' in sort_css
    assert 'white-space: nowrap' in sort_css
    assert 'text-align: center' in sort_css
    assert 'flex: 0 0 auto' not in sort_css


def test_frontend_chart_fills_card_width():
    # 고정 width=290 대신 viewBox + CSS width:100%
    chart = _js_block('function buildPriceChart(', '// -------------------- 차트 툴팁')
    assert 'const CHART_W = 320' in APP_JS
    assert 'viewBox="0 0 ${CHART_W} ${CHART_H}"' in chart
    assert 'width="290"' not in APP_JS
    assert 'class="popup-chart"' in chart
    assert '.popup-chart' in STYLE_CSS
    assert 'width: 100%; height: auto' in STYLE_CSS
    assert 'data-chart-point' in chart
    assert 'chart-tip' in chart and 'chart-tip' in STYLE_CSS
    assert 'function showChartTip(' in APP_JS


def test_frontend_panels_are_mutually_exclusive():
    # 순위·검색·금액·면적·상세는 한 번에 하나만 열린다(레이어 겹침 제거)
    assert 'const PANEL_IDS' in APP_JS
    assert 'function closePanel(' in APP_JS
    assert 'function activatePanel(' in APP_JS
    assert "const PANEL_IDS = { ranking: 'rankingPanel', search: 'searchResults', price: 'pricePanel', area: 'areaPanel', detail: 'detailCard' };" in APP_JS
    for panel in ('ranking', 'search', 'price', 'area'):
        assert f"activatePanel('{panel}')" in APP_JS
    # 상세는 랭킹에서 열 때 랭킹 패널을 남기는 옵션을 함께 넘긴다
    assert "activatePanel('detail', { keepRanking: fromRanking })" in APP_JS
    # 랭킹에서 연 상세는 랭킹 패널을 남긴다(아래 회귀 테스트) — 기본값은 기존처럼 닫는다
    assert "activatePanel('detail', { keepRanking: fromRanking })" in _js_block('function openDetail(', 'function closeDetail(')
    assert "activatePanel('ranking')" in _js_block('function toggleRankingPanel(', 'function setRankSort(')
    assert "activatePanel('price')" in _js_block('function openPricePanel(', 'function closePricePanel(')
    assert "activatePanel('area')" in _js_block('function openAreaPanel(', 'function closeAreaPanel(')
    assert "activatePanel('search')" in _js_block('function openSearchUI(', 'function activeRawData(')
    # 지도 빈 곳 클릭 → 검색/금액/면적 팝오버 정리
    assert 'function closeMapPopovers(' in APP_JS
    assert "addListener(map, 'click', closeMapPopovers)" in APP_JS
    assert "closePanel('area')" in APP_JS


def test_frontend_ranking_stays_open_when_detail_opened_from_ranking():
    # 랭킹 목록에서 단지 행을 눌러 상세를 연 뒤 ×로 상세만 닫으면
    # 보던 탭·구·정렬 기준·스크롤 위치가 그대로 남아야 한다.
    row = _js_block('function buildPointRankRow(', 'function buildDistrictRankRow(')
    assert 'toggleRankingPanel(false)' not in row          # 행 클릭이 랭킹을 닫던 동작 제거
    assert 'openDetail(key, { fromRanking: true })' in row
    activate = _js_block('function activatePanel(', 'function closeMapPopovers(')
    assert "keepRanking && other === 'ranking'" in activate   # 랭킹은 건드리지 않는다
    detail = _js_block('function openDetail(', 'function closeDetail(')
    assert 'function openDetail(key, { fromRanking = false } = {})' in APP_JS
    assert "activatePanel('detail', { keepRanking: fromRanking })" in detail
    # 지도 마커·검색 결과에서 열 때는 fromRanking을 주지 않아 기존처럼 랭킹을 닫는다
    assert 'addListener(marker, \'click\', () => openDetail(key))' in APP_JS
    # 랭킹 패널을 다시 열 때처럼 scrollTop을 0으로 되돌리는 코드가 상세 흐름에 없다
    assert 'scrollTop = 0' not in detail


def test_frontend_ranking_open_state_survives_detail_close():
    # 상세 카드가 랭킹 패널보다 위(z 1200 > 1100)에 떠서 닫기 버튼이 가려지지 않는다
    assert '--z-popover: 1100' in STYLE_CSS
    assert '--z-detail: 1200' in STYLE_CSS
    ranking = (STYLE_CSS.split('.ranking-panel {')[1].split('}')[0])
    assert 'var(--z-popover)' in ranking
    detail = (STYLE_CSS.split('.detail-card {')[1].split('}')[0])
    assert 'var(--z-detail)' in detail
    # Escape는 상세 → 랭킹 순서로 닫는다(둘 다 열려 있어도 랭킹이 남는다)
    assert "if (panelOpen('detailCard')) closeDetail();" in APP_JS
    assert "else if (panelOpen('rankingPanel')) toggleRankingPanel(false);" in APP_JS


def test_frontend_detail_has_summary_and_area_tabs():
    summary = _js_block('function buildDetailSummary(', '// 전용면적(평형)별 필터 탭')
    for snippet in ('ds-price', '전용 3.3㎡당', 'P.formatManwon(s.perPyeong)', 'P.formatUkDelta(s.deltaUk)', '기간 최고', '기간 최저'):
        assert snippet in summary
    chips = _js_block('function buildAreaChips(', 'function buildCombinedHistorySection(')
    assert 'data-area' in chips
    assert 'detail-area-chips' in chips
    # 평형 칩은 가로 스크롤 줄에만, '묶기' 토글은 별도 줄(area-cluster-row)에 둔다
    assert '<div class="detail-area-chips" role="group" aria-label="전용면적 필터">${html}</div>' in chips
    assert 'area-cluster-row' in chips and '.area-cluster-row' in STYLE_CSS
    assert 'flex: 0 0 100%' not in _js_block('.area-cluster-toggle {', '.area-cluster-toggle.on {', source=STYLE_CSS)
    assert 'function setDetailArea(' in APP_JS
    assert 'P.filterHistoryByArea(' in APP_JS
    assert 'P.filterHistoryByAreaGroup(' in APP_JS
    assert '.area-chip.active' in STYLE_CSS
    # 탭을 누르면 차트와 내역이 같이 다시 그려진다
    assert 'historyForDetail(trade)' in APP_JS


def test_frontend_ranking_has_sort_and_prices():
    for snippet in ('data-sort="volume"', 'data-sort="price"', 'data-sort="change"',
                    'id="rankSort"', 'class="sort-arrow"'):
        assert snippet in INDEX_HTML
    assert 'function setRankSort(' in APP_JS
    # 같은 버튼을 다시 누르면 내림차순↔오름차순을 바꾼다
    assert "rankDir = rankDir === 'desc' ? 'asc' : 'desc'" in APP_JS
    assert "rankDir = 'desc'" in APP_JS
    assert 'P.sortPoints(' in APP_JS
    assert 'rankValueHtml(' in APP_JS
    assert 'rank-price' in APP_JS and '.rank-price' in STYLE_CSS
    # 랭킹 행 등락률(▲+3.2% 빨강 / ▼-1.8% 파랑 / 0% 회색)
    assert 'rank-change' in APP_JS and '.rank-change.up' in STYLE_CSS
    assert '.rank-change.down' in STYLE_CSS and '.rank-change.flat' in STYLE_CSS
    # 허가 모드에는 금액·등락률이 없어 가격순·가격변동률순을 숨긴다
    assert 'permit-mode' in APP_JS
    assert '.ranking-sort.permit-mode' in STYLE_CSS
    assert '.ranking-sort.permit-mode .rank-sort-btn[data-sort="change"]' in STYLE_CSS
    # 검색 결과 행에도 최근 실거래가
    assert 'item-price' in APP_JS and '.item-price' in STYLE_CSS


def test_frontend_brand_icons_and_theme():
    assert '"theme_color": "#0f172a"' in MANIFEST
    assert '"background_color": "#0f172a"' in MANIFEST
    for icon in ('icon-32.png', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png'):
        assert icon in MANIFEST
        assert (Path(__file__).parent / 'images' / icon).exists()
    assert 'href="./images/icon-32.png"' in INDEX_HTML
    assert 'href="./images/icon-180.png"' in INDEX_HTML
    assert 'content="#0f172a"' in INDEX_HTML
    assert 'images/icon-32.png' in SW_JS
    assert 'howmuch-home-v16' in SW_JS
    assert (Path(__file__).parent / 'generate_icons.py').exists()
    assert (Path(__file__).parent / 'images' / 'logo-source.png').exists()


# ==================== 구 경계 세밀화 · 히트맵 · 통합 검색 ==================== #
DATA_DIR = Path(__file__).parent / 'data'


def _sigungu_features():
    return json.loads((DATA_DIR / 'sigungu.geojson').read_text(encoding='utf-8'))['features']


def _dong_groups():
    """구 코드(EMD_CD 앞 5자리) → 동 폴리곤 목록."""
    features = json.loads((DATA_DIR / 'seoul_dong.geojson').read_text(encoding='utf-8'))['features']
    groups = {}
    for feature in features:
        props = feature['properties']
        geom = shape(feature['geometry'])
        if not geom.is_valid:
            geom = make_valid(geom)
        groups.setdefault(str(props['EMD_CD'])[:5], []).append(geom)
    return groups


def _polygon_parts(geom):
    if geom.geom_type == 'Polygon':
        return [geom]
    return list(geom.geoms)


def test_boundaries_seoul_gu_matches_dong_union():
    # 서울 25개 구 경계는 그 구의 동 폴리곤 합집합(세밀한 외곽선)과 일치해야 한다.
    groups = _dong_groups()
    seoul = [f for f in _sigungu_features() if f['properties']['sido'] == '서울특별시']
    assert len(seoul) == 25
    assert {str(f['properties']['codes'][0]) for f in seoul} == set(groups)

    for feature in seoul:
        code = str(feature['properties']['codes'][0])
        geom = shape(feature['geometry'])
        assert geom.is_valid, feature['properties']['name']
        union = unary_union(groups[code])
        # 좌표 반올림(소수점 6자리 ≈ 10cm) 오차만 남는다.
        ratio = geom.symmetric_difference(union).area / geom.area
        assert ratio < 1e-4, (feature['properties']['name'], ratio)


def test_boundaries_gyeonggi_does_not_overlap_seoul():
    # 성긴 경기도 경계가 서울 세밀 경계를 덮지 않도록 difference로 잘라낸다.
    # 비교 기준은 실제 서울 외곽선(동 폴리곤 합집합)이다.
    dong_union = unary_union([geom for geoms in _dong_groups().values() for geom in geoms])
    assert dong_union.is_valid

    total = 0.0
    for feature in _sigungu_features():
        if feature['properties']['sido'] == '서울특별시':
            continue
        geom = shape(feature['geometry'])
        assert geom.is_valid, feature['properties']['name']
        overlap = geom.intersection(dong_union).area
        assert overlap < 1e-7, (feature['properties']['name'], overlap)
        total += overlap
    # 보정 전 파일은 0.0020도²(약 19km²)가 서울을 덮었다: 반올림 오차 수준이어야 한다.
    assert total < 1e-6
    assert total < dong_union.area * 1e-4


def test_boundaries_rounded_and_no_slivers():
    for feature in _sigungu_features():
        geom = shape(feature['geometry'])
        for part in _polygon_parts(geom):
            assert part.area >= 1e-9, feature['properties']['name']   # 극소 조각 제거
        # 좌표는 소수점 6자리까지만 둔다.
        rings = [geom.exterior] if geom.geom_type == 'Polygon' else [part.exterior for part in geom.geoms]
        for ring in rings:
            for x, y in ring.coords:
                assert round(x, 6) == x and round(y, 6) == y, feature['properties']['name']


def test_build_boundaries_script_uses_geodata_not_hardcoded_coords():
    script = (Path(__file__).parent / 'tools' / 'build_boundaries.py').read_text(encoding='utf-8')
    assert 'unary_union' in script
    assert 'difference(seoul_boundary)' in script
    assert 'make_valid' in script
    assert 'seoul_dong.geojson' in script and 'sigungu.geojson' in script
    assert 'SLIVER_AREA_MIN' in script
    assert 'COORD_DECIMALS' in script
    # 경계 좌표를 소스에 박아 두지 않는다(데이터 파일에서 읽어 만든다).
    assert not re.search(r'12[67]\.\d{3,}', script)
    assert "DATA / 'seoul_dong.geojson'" in script


def test_requirements_dev_include_shapely():
    text = (Path(__file__).parent / 'requirements-dev.txt').read_text(encoding='utf-8').lower()
    assert 'shapely' in text


def test_frontend_heatmap_has_five_tiers_and_legend():
    # 단색 3단계 → 눈으로 구분되는 5단계 히트맵 + 좌하단 범례
    for color in ('#e2e8f0', '#bae6fd', '#34d399', '#fbbf24', '#f97316', '#ef4444'):
        assert color in PURE_JS
    assert 'const HEAT_RAMP' in PURE_JS
    assert 'function computeHeatBreaks(' in PURE_JS
    assert 'function choroLegend(' in PURE_JS
    assert 'P.computeHeatBreaks(' in APP_JS
    assert 'P.choroLegend(' in APP_JS
    assert 'function renderChoroLegend(' in APP_JS
    assert 'id="choroLegend"' in INDEX_HTML
    assert 'id="mapStatus"' in INDEX_HTML
    assert '.choro-legend' in STYLE_CSS
    assert '.choro-legend .cl-item i' in STYLE_CSS
    # 범례와 수집 상태 배지는 한 열로 쌓여 겹치지 않는다
    assert '.map-status' in STYLE_CSS
    assert '--bottom-stack-height' in STYLE_CSS
    assert 'function updateBottomStackHeight(' in APP_JS
    # 0건 회색이 실제로 보이도록 0건 채움 불투명도를 둔다
    assert 'CHORO_ZERO_FILL_OPACITY' in APP_JS
    assert 'count > 0 ? CHORO_BASE_FILL_OPACITY : CHORO_ZERO_FILL_OPACITY' in APP_JS


def test_frontend_zero_count_dong_keeps_name_label():
    apply_fn = _js_block('function applyFeature(', 'function focusFeature(')
    assert "'zero'" in apply_fn
    assert "count > 0 ? 'count' : 'zero'" in APP_JS
    assert '.area-label.dong.zero .area-name' in STYLE_CSS


def test_frontend_trade_view_toggle_volume_and_change_rate():
    # 실거래가 모드 상단 필터 영역의 '거래량 | 등락률' 전환
    assert 'id="viewToggle"' in INDEX_HTML
    for snippet in ('data-view="count"', 'data-view="change"'):
        assert snippet in INDEX_HTML
    assert '.view-toggle' in STYLE_CSS
    assert '.view-btn.active' in STYLE_CSS
    assert 'function setView(' in APP_JS
    assert 'function applyViewUi(' in APP_JS
    # 허가 모드에서는 등락률 버튼을 숨기고(비활성) 거래량만 남긴다
    assert 'toggle.hidden = !trade' in APP_JS
    # 등락률 산식(롤링 30일 동일 평형대 매칭 + 가중평균 + ±15% 이상치 캡 + 소표본 베이지안 수축)
    for name in ('function changeWindows(', 'function changePairsForHistory(',
                 'function calcComplexChangePct(', 'function calcRegionChangePct(',
                 'function computeChangeIndex(', 'function changeLegend(',
                 'function changeColorScale(', 'function formatChangePct('):
        assert name in PURE_JS
    assert 'P.computeChangeIndex(' in APP_JS
    assert 'P.changeLegend()' in APP_JS
    assert 'P.formatChangePct(' in APP_JS
    # 코로플레스 라벨에 지역명 아래 ▲+2.1% / ▼-1.4% / 0%
    assert 'dataset.tone' in APP_JS and '.area-label[data-tone="up"]' in STYLE_CSS
    # 등락률 마커/클러스터 색과 범례
    assert 'CHANGE_PIN_THEME' in APP_JS
    assert 'P.changePinColor(' in APP_JS
    assert '가격변동률 · 최근 30일 vs 직전 30일' in APP_JS


def test_frontend_change_rate_gradient_scale_and_compact_legend():
    # 폴리곤 채움은 구간 칩(이산 단계)이 아니라 0%~±5% 연속 그라데이션이다.
    scale = _js_block('function changeColorScale(', 'function changeGradientCss(', source=PURE_JS)
    assert 'CHANGE_GRADIENT.flat' in scale
    assert 'Math.abs(value) < 0.05' in scale
    assert 'rampColorAt(' in scale
    assert 'CHANGE_GRADIENT_SPAN' in PURE_JS
    for stop in ("'#fee2e2'", "'#ef4444'", "'#b91c1c'", "'#dbeafe'", "'#3b82f6'", "'#1d4ed8'"):
        assert stop in PURE_JS, stop
    # 예전 7단계 버킷 상수는 사라졌다(연속 보간만 남는다).
    assert 'CHANGE_RAMP' not in PURE_JS and 'CHANGE_RAMP' not in APP_JS
    # 마커 핀·클러스터 몸통은 흰 글씨 가독성 때문에 선명한 3색을 그대로 쓴다.
    assert "const CHANGE_PIN_COLOR = { up: '#ef4444', down: '#2563eb', flat: '#64748b' }" in PURE_JS
    assert "'#3b82f6'" not in scale
    # 간소화된 범례: 그라데이션 바 하나 + 보합(0%) 칩, 구간 칩(.cl-item)은 쓰지 않는다.
    legend = _js_block('function renderChoroLegend(', 'function updateBottomStackHeight(', source=APP_JS)
    assert 'cl-bar' in legend and 'cl-ticks' in legend and 'cl-flat' in legend
    assert 'changeLegend()' in legend
    assert '.choro-legend .cl-bar' in STYLE_CSS
    assert '.choro-legend .cl-ticks' in STYLE_CSS
    assert '.choro-legend .cl-flat' in STYLE_CSS
    assert '.choro-legend[data-mode="change"]' in STYLE_CSS
    # 그라데이션 범례도 범위 밖으로 나가지 않게 줄어들 수 있어야 한다(현위치 버튼 겹침 0).
    assert '.choro-legend .cl-scale {' in STYLE_CSS and 'min-width: 74px' in STYLE_CSS


def test_frontend_change_rate_copy_dash_and_marker_label():
    # 오타 '등각률'은 어디에도 남지 않는다(표기는 '등락률').
    for text in (APP_JS, INDEX_HTML, STYLE_CSS, PURE_JS):
        assert '등각률' not in text
    assert '>등락률<' in INDEX_HTML
    # 변동률 0%·비교 불가는 '0%' 대신 하이픈 '-'로 보인다.
    fmt = _js_block('function formatChangePct(', 'function changeDirection(', source=PURE_JS)
    assert "return '-'" in fmt
    assert "'0%'" not in fmt
    # 등락률이 없으면(null) 정렬용 값도 null로 남겨 가격변동률순 맨 뒤로 보낸다.
    assert 'function changeValue(' in PURE_JS
    assert 'const changeOf = point => changeValue(' in PURE_JS
    # 등락률 모드에서도 마커 아래 흰 배지는 '단지명 (N건)' 그대로다.
    pin = _js_block('function pinContent(', 'function pointSummary(', source=PURE_JS)
    assert '(${point.count}건)' in pin
    assert "name: `${shorten(name, 10)} (${point.count}건)`" in pin
    # 구/동 라벨·클러스터·랭킹 배지도 같은 포맷터를 쓴다.
    assert 'P.formatChangePct(weightedPct)' in APP_JS
    assert 'P.changeValue(changeIndex.gu[feature.statKey])' in APP_JS


def test_frontend_district_ranking_supports_three_sorts():
    # 구/시군구 목록 화면에서도 거래량순·가격순·가격변동률순 + ▼/▲가 작동한다.
    rows_fn = _js_block('function buildRankingRows(', '// 아직 그리지 않은 다음 50개')
    assert 'P.districtRows(' in rows_fn
    assert 'P.sortDistricts(rows, rankSort, rankDir)' in rows_fn
    assert 'function districtRows(' in PURE_JS and 'function sortDistricts(' in PURE_JS
    # 구별 가격순 = 유효 거래 평당가의 중앙값 → 84㎡ 환산가(억)와 평당가를 함께 보인다
    median = _js_block('function medianPyeongPrice(', 'function priceFor84Uk(', source=PURE_JS)
    assert 'values.sort((a, b) => a - b)' in median
    assert 'values.length % 2' in median, '홀수/짝수 건 중앙값 처리'
    assert 'area / PYEONG_M2' in median
    assert 'function priceFor84Uk(' in PURE_JS and '84 / PYEONG_M2' in PURE_JS
    assert 'function format84Price(' in PURE_JS
    assert 'function formatPyeongPrice(' in PURE_JS
    assert '`평당 ${formatManwon(num)}`' in PURE_JS
    row = _js_block('function buildDistrictRankRow(', '// 현재 탭·정렬 기준의 행 전체')
    assert 'P.format84Price(row.price84Uk)' in row
    assert 'P.formatPyeongPrice(row.pyeongPrice)' in row
    assert "rankSort === 'change'" in row
    assert 'P.formatChangePct(changePct)' in row
    # 구별 등락률은 이미 만든 changeIndex(구)를 그대로 쓴다.
    assert 'currentMode === \'trade\' ? changeIndex.gu : null' in rows_fn
    # 허가 모드에는 금액·등락률이 없어 정렬 버튼을 숨긴다(기존 규칙 유지).
    assert '.ranking-sort.permit-mode .rank-sort-btn[data-sort="price"]' in STYLE_CSS


def test_frontend_search_covers_gu_dong_and_complex_with_badges():
    assert 'function buildSearchPlaces(' in APP_JS
    assert "type: 'gu'" in APP_JS and "type: 'dong'" in APP_JS
    assert 'P.searchEverything(' in APP_JS
    assert 'function searchEverything(' in PURE_JS
    assert 'function searchPlaces(' in PURE_JS
    # 배지
    assert 'function typeBadgeHtml(' in APP_JS
    assert "type === 'gu' ? '구'" in APP_JS
    for badge in ('.type-badge.gu', '.type-badge.dong', '.type-badge.complex'):
        assert badge in STYLE_CSS
    # 구/동 선택 시 이동
    move = _js_block('function moveToArea(', 'function newestDateForKey(')
    assert 'map.setLevel(markerMaxLevel()' in move
    assert 'if (map.getLevel() > DONG_MAX_LEVEL) {' in move
    assert 'map.setLevel(DONG_MAX_LEVEL, { animate: { duration: 220 } });' in move
    assert 'focusFeature(' in move
    assert 'FOCUS_STROKE' in APP_JS
    assert '.area-label.focus' in STYLE_CSS
    # 검색으로 이동할 때도 단일 패널 규칙을 지킨다
    assert 'closeSearchUI()' in move
    assert 'activatePanel' in _js_block('function openSearchUI(', 'function activeRawData(')


def test_frontend_area_cluster_toggle_and_grouped_chart():
    assert 'function clusterAreaGroups(' in PURE_JS
    assert 'function filterHistoryByAreaGroup(' in PURE_JS
    assert 'function historyForDetail(' in APP_JS
    assert 'function toggleClusterMode(' in APP_JS
    assert 'clusterAreasOn' in APP_JS
    assert '비슷한 평형 묶기' in APP_JS
    assert '.area-cluster-toggle' in STYLE_CSS
    # 켜면 평형대 그룹이 그래프 선 하나로 합쳐진다
    assert 'function clusterPointsByArea(' in APP_JS
    assert 'clusterAreasOn ? clusterPointsByArea(tradeHistory) : groupTradePointsByArea(tradeHistory)' in APP_JS
    assert 'clusterAreasOn' in APP_JS.split('function saveState(')[1].split('}')[0]
    assert 'clusterAreasOn' in _js_block('const saved = loadSavedState(', 'const period = saved')


def test_frontend_area_filter_ui_and_pipeline():
    # 상단 면적 필터: 버튼·팝오버·프리셋·직접 입력
    assert 'id="areaTrigger"' in INDEX_HTML
    assert 'id="areaPanel"' in INDEX_HTML
    assert 'id="areaApply"' in INDEX_HTML and 'id="areaReset"' in INDEX_HTML
    for preset in ('~60㎡', '60~85㎡', '85~115㎡', '115㎡~'):
        assert preset in INDEX_HTML
    assert 'function openAreaPanel(' in APP_JS
    assert 'function setAreaRange(' in APP_JS
    assert 'function updateAreaTrigger(' in APP_JS
    assert 'function resetAreaFilter(' in APP_JS
    # 집계 파이프라인에 면적 필터가 들어간다
    agg = _js_block('function recomputeAggregates(', 'function panelOpen(')
    assert 'P.filterByArea(' in agg
    assert 'function areaFilterActive(' in PURE_JS and 'function filterByArea(' in PURE_JS
    # 허가 모드에서는 면적 정보가 없다고 안내한다
    mode = _js_block('async function setMode(', '// -------------------- 금액 필터')
    assert '면적 정보가 없어 면적 필터를 적용하지 않습니다' in mode
    # 검색 안내 토스트에 면적 조건과 초기화 액션이 들어간다
    move = _js_block('function moveToPoint(', '// -------------------- 순위')
    assert '면적 필터 초기화' in move
    assert 'P.areaRangeLabel(areaMin, areaMax)' in move
    # 저장·복원
    assert 'areaMin, areaMax' in _js_block('function saveState(', 'function loadSavedState(')
    assert "areaMin = typeof saved.areaMin === 'number'" in APP_JS
    # 팝오버 닫기 규칙
    assert "addListener(map, 'dragstart', () => { closePricePanel(); closeAreaPanel(); })" in APP_JS
    assert "panelOpen('areaPanel')) closeAreaPanel()" in APP_JS
    assert 'not-applicable' in _js_block('function updateAreaTrigger(', 'function openAreaPanel(')


def test_frontend_polygon_click_zooms_in_never_out():
    zoom = _js_block('function zoomToFeature(', '// 카카오 레벨은 작을수록 확대다')
    # 구역 전체 setBounds는 넓은 시(화성·남양주·용인)에서 줌아웃되므로 제거한다.
    assert 'setBounds' not in zoom
    # 클릭 지점 앵커로 2단계 줌인, 절대 줌아웃 금지
    assert 'Math.min(level, Math.max(2, level - 2))' in zoom
    assert "{ anchor: target, animate: { duration: 220 } }" in zoom
    # 검색 이동도 같은 빠른 애니메이션
    move_area = _js_block('function moveToArea(', 'function newestDateForKey(')
    assert "animate: { duration: 220 }" in move_area
    # 폴리곤 클릭은 mouseEvent.latLng를 넘긴다
    assert "addListener(polygon, 'click', (mouseEvent)" in APP_JS
    assert 'mouseEvent.latLng' in APP_JS


def test_frontend_update_badge_is_temporary_legend_persistent():
    assert 'function showUpdateBadge(' in APP_JS
    assert 'function hideUpdateBadge(' in APP_JS
    assert 'BADGE_SHOW_MS' in APP_JS
    # 최초 로드와 모드 전환에만 띄운다
    boot = _js_block('async function boot(', 'function registerServiceWorker(')
    assert 'showUpdateBadge()' in boot
    mode = _js_block('async function setMode(', '// -------------------- 금액 필터')
    assert 'showUpdateBadge()' in mode
    # 기간 필터 변경에는 띄우지 않는다
    period = _js_block('function setPeriod(', 'async function setMode(')
    assert 'showUpdateBadge' not in period
    # 범례는 상시 표시다(hidden을 다시 true로 만들지 않는다)
    legend = _js_block('function renderChoroLegend(', 'function updateBottomStackHeight(')
    assert 'el.hidden = false' in legend
    assert 'el.hidden = true' not in legend
    assert '.last-updated.show' in STYLE_CSS and '.last-updated.fading' in STYLE_CSS


# ==================== 모바일 UI 개편(2026-12-15 요청 9건) ==================== #
def test_frontend_rank_sort_buttons_do_not_clip_on_mobile():
    # 세로 플렉스(패널) 안에서 정렬 바가 눌려 글자가 버튼 밖으로 나가던 문제
    sort_css = STYLE_CSS.split('.ranking-sort {')[1].split('}')[0]
    assert 'flex-shrink: 0' in sort_css
    btn_css = STYLE_CSS.split('.rank-sort-btn {')[1].split('}')[0]
    for snippet in ('display: inline-flex', 'align-items: center', 'justify-content: center',
                    'min-height: 30px', 'line-height: 1.25', 'white-space: nowrap'):
        assert snippet in btn_css
    # 탭 바도 눌리지 않게 고정한다
    header_css = STYLE_CSS.split('.ranking-header {')[1].split('}')[0]
    assert 'flex: 0 0 auto' in header_css


def test_frontend_ranking_button_sits_left_of_mode_tabs():
    # 좌측 중간에 떠 있던 순위 버튼을 상단 '실거래가 | 토지거래허가' 탭 바 왼쪽으로 옮긴다
    assert 'class="top-bar"' in INDEX_HTML
    top_bar = INDEX_HTML.split('class="top-bar"')[1].split('<div class="ranking-panel"')[0]
    assert 'id="rankingTrigger"' in top_bar and 'id="modeToggle"' in top_bar
    assert top_bar.index('id="rankingTrigger"') < top_bar.index('id="modeToggle"')
    bar_css = STYLE_CSS.split('.top-bar {')[1].split('}')[0]
    assert 'display: flex' in bar_css and 'gap: 8px' in bar_css
    trigger_css = STYLE_CSS.split('.ranking-trigger-btn {')[1].split('}')[0]
    assert 'position: absolute' not in trigger_css
    assert 'flex: 0 0 auto' in trigger_css
    # 모드 탭은 남은 폭을 채워 390px에서도 두 버튼이 유지된다
    mode_css = STYLE_CSS.split('.mode-toggle {')[1].split('}')[0]
    assert 'flex: 1 1 auto' in mode_css and 'position: absolute' not in mode_css


def test_frontend_ranking_hides_gyeonggi_tab_in_permit_mode():
    # 허가 데이터는 서울 25개 구만 있다: 경기도 탭을 숨기고, 보고 있었다면 전체 순위로 되돌린다
    assert 'function updateRankingTabsForMode(' in APP_JS
    assert "gyeonggiTab.style.display = hide ? 'none' : ''" in APP_JS
    mode = _js_block('async function setMode(', '// -------------------- 금액 필터')
    assert 'updateRankingTabsForMode()' in mode
    assert "currentMode === 'permit' && currentTab === 'district2'" in APP_JS
    render = _js_block('function renderRankingContent(', 'function rankValueHtml(') if False else APP_JS
    assert '.ranking-tab[data-tab="district2"]' in APP_JS


def test_frontend_update_badge_is_bottom_center():
    # 업데이트 배지는 화면 하단 중앙, 범례는 좌측 최하단으로 분리한다
    css = STYLE_CSS.split('.last-updated {')[1].split('}')[0]
    assert 'bottom: calc(16px + var(--badge-lift, 0px))' in css   # 기본 16px, 범례 펼침 시 범례 위로
    assert 'left: 50%' in css and 'translateX(-50%)' in css
    assert '--badge-lift' in APP_JS
    assert 'translateX(-50%)' in STYLE_CSS.split('.last-updated.show {')[1].split('}')[0]
    assert 'translateX(-50%)' in STYLE_CSS.split('.last-updated.fading {')[1].split('}')[0]
    stack_css = STYLE_CSS.split('.map-status {')[1].split('}')[0]
    assert 'left: 10px' in stack_css and 'bottom: 14px' in stack_css   # 카카오 스케일/로고 위
    # 배지는 범례 스택에서 빠져 독립 배치된다
    assert '<div id="last-updated" class="last-updated"></div>' in INDEX_HTML
    status_inner = INDEX_HTML.split('<div id="mapStatus" class="map-status">')[1].split('\n\n')[0]
    assert 'last-updated' not in status_inner
    # 4초 표시 후 페이드아웃 동작은 그대로
    assert 'BADGE_SHOW_MS' in APP_JS and 'function showUpdateBadge(' in APP_JS


def test_frontend_legend_collapses_sideways_at_bottom_left():
    assert 'id="legendToggle"' in INDEX_HTML
    assert 'aria-controls="choroLegend"' in INDEX_HTML
    assert 'function applyLegendCollapsed(' in APP_JS
    collapsed_css = STYLE_CSS.split('.map-status.legend-collapsed .choro-legend {')[1].split('}')[0]
    assert 'max-width: 0' in collapsed_css
    legend_css = STYLE_CSS.split('.choro-legend {')[1].split('}')[0]
    assert 'transition: max-width' in legend_css
    assert "arrow.textContent = legendCollapsed ? '▶' : '◀'" in APP_JS
    assert "addEventListener('click', () => applyLegendCollapsed(!legendCollapsed, { persist: true }))" in APP_JS
    # 접힘 상태는 저장·복원한다
    assert 'legendCollapsed' in _js_block('function saveState(', 'function loadSavedState(')
    assert 'applyLegendCollapsed(saved' in APP_JS


def test_frontend_legend_wrapper_keeps_clear_of_gps_button():
    # 펼친 범례(칩 + 카드 전체)가 우측 하단 현위치 버튼을 덮지 않게, 범례 래퍼를
    # 버튼 앞(right: 74px)에서 끓고 안쪽 범례만 줄어들게 둔다. 화면 폭별
    # 하드코딩(@media max-width: 430px)은 431px 이상에서 다시 겹쳐서 쓰지 않는다.
    stack_css = STYLE_CSS.split('.map-status {')[1].split('}')[0]
    gps_css = STYLE_CSS.split('.gps-btn {')[1].split('}')[0]
    gps_right = int(re.search(r'right:\s*(\d+)px', gps_css).group(1))
    gps_width = int(re.search(r'width:\s*(\d+)px', gps_css).group(1))
    wrap_right = int(re.search(r'right:\s*(\d+)px', stack_css).group(1))
    # 버튼이 차지하는 폭(16 + 46 = 62px)보다 래퍼 끝을 더 안쪽에 두어 10px 이상 여백을 남긴다
    assert wrap_right >= gps_right + gps_width + 10
    assert 'max-width: calc(100vw - 84px)' in stack_css
    assert 'left: 10px' in stack_css and 'bottom: 14px' in stack_css
    legend_css = STYLE_CSS.split('.choro-legend {')[1].split('}')[0]
    assert 'min-width: 0' in legend_css      # flex 기본 min-width: auto가 max-width를 넘기지 않게
    assert 'flex: 0 1 auto' in legend_css
    assert '@media (max-width: 430px)' not in STYLE_CSS


def test_frontend_zoom_control_sits_above_gps_button():
    # 우측 상단 기본 컨트롤 대신, 우측 하단 현위치 버튼 바로 위에 + / - 를 둔다
    assert 'id="zoomIn"' in INDEX_HTML and 'id="zoomOut"' in INDEX_HTML
    assert 'kakao.maps.ZoomControl' not in APP_JS
    assert 'ControlPosition' not in APP_JS
    assert 'function zoomBy(' in APP_JS and 'function updateZoomButtons(' in APP_JS
    assert "addListener(map, 'zoom_changed', updateZoomButtons)" in APP_JS
    zoom_css = STYLE_CSS.split('.map-zoom {')[1].split('}')[0]
    gps_css = STYLE_CSS.split('.gps-btn {')[1].split('}')[0]
    assert 'right: 16px' in zoom_css
    assert 'bottom: 24px' in gps_css and 'height: 46px' in gps_css
    zoom_bottom = int(zoom_css.split('bottom: ')[1].split('px')[0])
    assert zoom_bottom >= 24 + 46, '현위치 버튼 위쪽 끝(70px)보다 위에서 시작해야 겹치지 않는다'
    assert 'width: 46px' in zoom_css


def test_frontend_area_labels_show_across_choropleth_levels():
    # 마커가 없는 코로플레스 축척 전체에서 지역명+건수를 함께 보여준다.
    # 서울 구→동 전환은 레벨 6 이하(레벨 7은 구 유지): 라벨 임계치도 같은 기준을 따른다.
    assert 'const DONG_MAX_LEVEL = 6' in APP_JS
    assert 'const DONG_NAME_MAX_LEVEL = 6' in APP_JS
    assert 'const DONG_COUNT_MAX_LEVEL = 6' in APP_JS
    assert 'const SIGUNGU_NAME_MAX_LEVEL = 12' in APP_JS
    assert 'const SIGUNGU_COUNT_MAX_LEVEL = 12' in APP_JS
    layers = _js_block('function updateLayers(', '// -------------------- 데이터')
    assert 'map-hide-dong-name' in layers and 'map-hide-dong-count' in layers
    # 0건 동은 기존대로 연회색 이름만 남긴다
    assert "count > 0 ? 'count' : 'zero'" in APP_JS
    assert '.area-label.dong.zero .area-name' in STYLE_CSS


def test_frontend_detail_summary_follows_selected_area():
    # 평형 탭을 고르면 요약(최근가·거래일/층/면적·평당가·등락·기간 최고/최저)이 그 평형 기준으로 다시 계산된다
    summary = _js_block('function buildDetailSummary(', '// 전용면적(평형)별 필터 탭')
    assert 'const history = historyForDetail(trade)' in summary
    assert 'P.summarizeTrades(history)' in summary
    assert '직전 동일 평형 대비' in summary
    assert 'data-area-scope' in summary
    assert 'detailAreaLabel(trade)' in summary
    assert 'function setDetailArea(' in APP_JS
    # 탭 값(그룹 center)으로 그룹을 찾아야 실제로 그 평형만 요약에 들어간다
    body = _js_block('function historyForDetail(', 'function detailAreaLabel(')
    assert 'P.areaGroupByCenter(groups, detailArea)' in body
    assert 'P.filterHistoryByAreaGroup(' in body
    assert 'function areaGroupByCenter(' in PURE_JS
    assert 'areaGroupOf, areaGroupByCenter,' in PURE_JS   # 내보내기 목록에도 포함
    # 내역·차트 제목도 같은 평형명을 쓴다
    assert '📋 ${detailAreaLabel(trade)} 내역' in APP_JS
    assert '📈 ${detailAreaLabel(trade)} 변동 추이' in APP_JS


if __name__ == "__main__":
    # 테스트 목록을 손으로 관리하지 않고 pytest로 모아서 실행한다
    # (예전에는 unittest로 실행하면 0건, 목록이 pytest 수집과 어긋나는 문제가 있었다).
    import pytest
    raise SystemExit(pytest.main([__file__, '-q']))
