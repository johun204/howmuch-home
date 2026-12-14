import asyncio
import json
import os
import tempfile
import xml.etree.ElementTree as ET
from datetime import date
from pathlib import Path
from unittest.mock import patch

import aiohttp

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
    months = target_deal_months(date(2026, 8, 20))
    assert months == ['202608', '202607', '202606']


def test_target_deal_months_crosses_year_boundary():
    months = target_deal_months(date(2026, 1, 15))
    assert months == ['202601', '202512', '202511']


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
    main.write_github_step_summary(['### 아파트핀 수집 결과', '- 실거래 상태: **failed**'])
    text = path.read_text(encoding='utf-8')
    assert '아파트핀 수집 결과' in text
    assert '**failed**' in text


# ==================== 신규: 프론트엔드 회귀 가드 ==================== #
def _js_block(start, end):
    return APP_JS.split(start)[1].split(end)[0]


def test_frontend_refreshes_cluster_counts_after_period_change():
    body = _js_block('function renderMarkers(', 'function activeRawData(')
    assert 'refreshClusters(' in body
    assert 'function refreshClusters(' in APP_JS


def test_frontend_builds_popup_content_lazily_on_open():
    create = _js_block('function createMarker(', 'function syncMarkersInView(')
    assert "marker.bindPopup(''" in create          # 생성 시점에는 내용을 만들지 않는다
    assert 'buildPopupContent' not in create
    assert "marker.on('popupopen'" in create
    assert 'function preparePopup(' in APP_JS
    assert 'buildPopupContent(marker._popupKey)' in APP_JS


def test_frontend_markers_are_created_only_at_marker_zoom():
    body = _js_block('function renderMarkers(', 'function activeRawData(')
    assert 'if (map.getZoom() >= MARKER_MIN_ZOOM) syncMarkersInView(' in body
    assert 'getBufferedViewBounds()' in _js_block('function syncMarkersInView(', 'function refreshClusters(')


def test_frontend_popup_reserves_space_for_top_bar():
    assert 'autoPanPaddingTopLeft' in APP_JS
    assert 'function popupTopPadding(' in APP_JS
    assert 'function ensurePopupBelowTopBar(' in APP_JS


def test_frontend_gps_zoom_reaches_marker_tier():
    assert 'maxZoom: MARKER_MIN_ZOOM + 1' in APP_JS
    assert "map.on('locationerror'" in APP_JS


def test_frontend_search_without_marker_shows_guide_toast():
    body = _js_block('function moveToPoint(', 'function newestDateForKey(')
    assert 'showToast(' in body
    assert '90일로 보기' in body
    assert 'markerPointsByKey[key]' in body


def test_frontend_shows_collection_status_badge():
    assert 'function buildLastUpdatedStatus(' in APP_JS
    assert "status === 'failed'" in APP_JS
    assert "status === 'partial'" in APP_JS
    assert "' lu-' + detail.tone" in APP_JS


def test_frontend_styles_define_status_badge_and_toast():
    assert '.last-updated.lu-failed' in STYLE_CSS
    assert '.last-updated.lu-warn' in STYLE_CSS
    assert '.toast.show' in STYLE_CSS




def test_get_lat_lon_falls_back_to_address_search_for_new_construction():
    # 새로 허가받은 단지는 카카오에 장소로 등록되어 있지 않을 수 있다. 키워드 검색이 비어도
    # 지번 주소로 좌표를 얻어 레코드를 살린다(이름은 비우고 주소/단지명으로 표시).
    async def fake_fetch_post(session, url, data=None, json_body=None, headers=None, max_retries=0):
        if 'keyword' in url:
            return json.dumps({'documents': []})
        return json.dumps({'documents': [{
            'address': {'address_name': '서울특별시 노원구 중계동 503'},
            'y': '37.63', 'x': '127.09',
        }]})

    cache = {}

    async def run():
        with patch('main.fetch_post', new=fake_fetch_post):
            return await main.get_lat_lon(None, ADDR, cache)

    assert asyncio.run(run()) == (None, '37.63', '127.09')
    assert cache[ADDR]['status'] == 'ok'
    assert cache[ADDR]['source'] == 'address'


def test_fetch_address_geocode_requires_matching_jibun():
    async def fake_fetch_post(session, url, data=None, json_body=None, headers=None, max_retries=0):
        return json.dumps({'documents': [{
            'address': {'address_name': '서울특별시 노원구 중계동 1503'},
            'y': '37.1', 'x': '127.1',
        }]})

    async def run():
        with patch('main.fetch_post', new=fake_fetch_post):
            return await main.fetch_address_geocode(None, ADDR)

    assert asyncio.run(run()) is None


# ==================== 신규: 금액(억원) 필터 ==================== #
def test_trades_deal_amount_is_in_ten_thousand_won_units():
    # 프론트는 dealAmount를 만원 단위로 보고 /10000 해서 억으로 쓴다. 데이터가 실제로 그 단위인지 확인.
    data = json.loads((Path(__file__).parent / 'data' / 'trades.json').read_text(encoding='utf-8'))['data']
    amounts = [float(str(t['dealAmount']).replace(',', '')) for t in data[:3000]]
    in_eok = [a / 10000 for a in amounts]
    assert min(in_eok) > 0.2
    assert max(in_eok) < 400
    # 서울·경기 아파트 실거래의 대부분이 0.5억~60억 범위에 있어야 단위가 맞다
    within = [v for v in in_eok if 0.5 <= v <= 60]
    assert len(within) >= len(in_eok) * 0.9


def test_permits_have_no_price_field():
    # 금액 필터는 금액 정보가 있는 데이터에만 적용한다(허가는 금액 없음).
    data = json.loads((Path(__file__).parent / 'data' / 'permits.json').read_text(encoding='utf-8'))['data']
    assert data
    assert all('dealAmount' not in record for record in data[:500])


def test_frontend_price_filter_applies_to_trade_records_only():
    body = _js_block('function recomputeAggregates(', 'function refreshAfterFilterChange(')
    assert 'filterByPrice(tradeRecords)' in body
    permit_line = [line for line in body.splitlines() if 'aggregatedPermitData' in line][0]
    assert 'filterByPrice' not in permit_line


def test_frontend_price_filter_skips_records_without_amount():
    body = _js_block('function filterByPrice(', 'function formatEok(')
    assert 'recordPriceUk(item)' in body
    assert 'if (uk == null) return false;' in body

    conversion = _js_block('function recordPriceUk(', 'function filterByPrice(')
    assert 'num / 10000' in conversion          # 만원 → 억
    assert 'replace(/[^0-9.]/g' in conversion    # "90,000" 같은 콤마 제거


def test_frontend_price_state_refreshes_map_clusters_and_ranking():
    body = _js_block('function setPriceRange(', 'function applyPricePreset(')
    assert 'refreshAfterFilterChange()' in body
    refresh = _js_block('function refreshAfterFilterChange(', 'function setPeriod(')
    for call in ['renderMarkers(', 'updateChoropleths(', 'renderRankingContent(', 'updateLastUpdatedLabel(']:
        assert call in refresh


def test_frontend_price_filter_marks_permit_mode_not_applicable():
    body = _js_block('function togglePricePanel(', 'function closePricePanel(')
    assert "currentMode === 'permit'" in body
    assert 'showToast' in body


def test_frontend_price_panel_ui_exists():
    for snippet in ['id="priceMinInput"', 'id="priceMaxInput"', 'applyPricePreset(10, 20)',
                    'resetPriceFilter()', 'applyPriceFromInputs()', 'id="priceTrigger"']:
        assert snippet in INDEX_HTML
    assert '임의' not in INDEX_HTML


def test_frontend_popup_notes_active_price_range():
    body = _js_block('function buildPopupContent(', 'let markerPointsByKey')
    assert 'priceRangeLabel()' in body
    assert 'popup-filter-note' in body


def test_frontend_search_guidance_mentions_price_filter():
    body = _js_block('function moveToPoint(', 'function newestDateForKey(')
    assert 'priceRangeLabel()' in body
    assert '금액 필터 초기화' in body
    assert 'recordsInPeriodForKey(key)' in body


def test_frontend_styles_define_price_panel():
    assert '.price-panel.show' in STYLE_CSS
    assert '.price-trigger-btn.active' in STYLE_CSS
    assert '.price-apply-btn' in STYLE_CSS
    assert '@media (max-width: 400px)' in STYLE_CSS


def test_frontend_ranking_shows_empty_state_for_price_filter():
    body = _js_block('function renderRankingContent(', 'function renderOverallRanking(')
    assert 'ranking-empty' in body
    assert '금액 필터 초기화' in body
    assert 'resetPriceFilter()' in body
    assert '.ranking-empty' in STYLE_CSS

if __name__ == "__main__":
    # 테스트 목록을 손으로 관리하지 않고 pytest로 모아서 실행한다
    # (예전에는 unittest로 실행하면 0건, 목록이 pytest 수집과 어긋나는 문제가 있었다).
    import pytest
    raise SystemExit(pytest.main([__file__, '-q']))
