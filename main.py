import os
import asyncio
import sys
import json
import math
import re
import aiohttp
import urllib.parse
import xml.etree.ElementTree as ET
from datetime import date, timedelta, datetime, timezone

# 1. 설정
KAKAO_API_KEY = os.getenv('KAKAO_API_KEY')
# data.go.kr는 보통 이미 URL 인코딩된("Encoding") 서비스키를 나눠주는데, aiohttp의 params=는
# 값을 다시 인코딩하기 때문에 그대로 쓰면 이중 인코딩으로 키가 깨진다(403/429 원인).
# unquote는 인코딩 안 된 키("Decoding" 형태)를 줘도 안전한 무연산이라 양쪽 다 대응된다.
_raw_datagokr_key = os.getenv('DATAGOKR_API_KEY')
DATAGOKR_API_KEY = urllib.parse.unquote(_raw_datagokr_key) if _raw_datagokr_key else None
CACHE_FILE_PATH = 'data/address_cache.json'
# 허가 크롤러가 구별로 조회 가능한 최대 기간을 매번 처음부터 탐색하지 않도록,
# 지난 실행에서 통했던 기간을 저장해둔다. 실제 허가/실거래 데이터는 여기 없다 -
# "어느 정도 기간을 조회해야 하는지"에 대한 탐색 파라미터만 캐시한다.
PERMIT_WINDOW_CACHE_PATH = 'data/permit_window_cache.json'
TRADE_DATA_FILE_PATH = 'data/trades.json'
PERMIT_DATA_FILE_PATH = 'data/permits.json'
APT_TRADE_URL = "https://apis.data.go.kr/1613000/RTMSDataSvcAptTrade/getRTMSDataSvcAptTrade"
KAKAO_KEYWORD_SEARCH_URL = 'https://dapi.kakao.com/v2/local/search/keyword.json'
KAKAO_ADDRESS_SEARCH_URL = 'https://dapi.kakao.com/v2/local/search/address.json'

# -------------------- 지오코딩 정책 (카카오 키워드 검색) -------------------- #
# 카카오 키워드 검색은 "구 동 지번" 문자열에 대해 그 지번의 편의점(CS2)·지하철역(SW8)·
# 공인중개사(AG2) 같은 시설을 돌려주기도 한다. 그대로 채택하면 'CU 중계매점', '한양공인중개사',
# '상계주공1단지 노인정' 같은 이름이 아파트 단지처럼 지도에 노출된다(이름이 100% 카카오 결과에
# 의존하는 토지거래허가 데이터에서 특히 심하다). 그래서 (1) 지번이 실제로 일치하는 결과만 좌표로
# 인정하고, (2) 이름은 아파트/주거시설 카테고리일 때만 쓴다.
EXCLUDED_CATEGORY_CODES = frozenset({
    'CS2',  # 편의점
    'SW8',  # 지하철역
    'AG2',  # 부동산 중개업소
    'MT1', 'PM9', 'CE7', 'FD6', 'BK9', 'OL7', 'AC5', 'HP8', 'SC4', 'PK6', 'AD5', 'CT1', 'PO3', 'AT4',
})
FACILITY_CATEGORY_KEYWORDS = (
    '편의점', '중개', '노인정', '경로당', '마트', '슈퍼', '약국', '카페', '음식', '은행', '주유',
    '학원', '병원', '상가', '주차장', '근린생활', '세탁', '미용', '부동산중개', '관리사무소',
)
RESIDENTIAL_CATEGORY_KEYWORDS = ('아파트', '주거시설', '공동주택')
# 매칭에 실패한 주소를 영구 블랙리스트로 두면 그 주소는 다시는 조회되지 않아 데이터가 조용히
# 사라진다(2026-12 기준 742건, 전체의 5.9%). 실패도 시각을 남기고 이 기간이 지나면 다시 시도한다.
GEOCODE_FAILED_RETRY_DAYS = 30
# 실패/부분 실패한 구의 이전 데이터를 이어받을 때, 화면에서 쓰지도 않는 아주 오래된 레코드까지
# 계속 안고 가지 않도록 이 기간보다 오래된 것은 버린다.
MERGE_KEEP_DAYS = 120
TRADE_DEDUPE_FIELDS = ('address', 'date', 'floor', 'excluUseAr', 'dealAmount')
PERMIT_DEDUPE_FIELDS = ('address', 'date')
# SEOUL_CONTRACT_URL 시크릿이 설정되어 있으면 그걸 우선 사용한다 (엔드포인트가 바뀔 경우 대비)
PERMIT_CONTRACT_LIST_URL = os.getenv('SEOUL_CONTRACT_URL') or 'https://land.seoul.go.kr/land/wsklis/getContractList.do'

# 구가 있는 시(수원/성남/안양/부천/안산/고양/용인/화성)는 실거래가 항상 구 코드로 등록되고
# 상위 시 코드로는 조회되지 않아 상위 코드는 뺐다.
# 서울(11로 시작) 구간은 토지거래허가 크롤러도 그대로 재사용한다.
LAWD_CD = [
    {'code': '11110', 'kor_name': '서울특별시 종로구'}, {'code': '11140', 'kor_name': '서울특별시 중구'},
    {'code': '11170', 'kor_name': '서울특별시 용산구'}, {'code': '11200', 'kor_name': '서울특별시 성동구'},
    {'code': '11215', 'kor_name': '서울특별시 광진구'}, {'code': '11230', 'kor_name': '서울특별시 동대문구'},
    {'code': '11260', 'kor_name': '서울특별시 중랑구'}, {'code': '11290', 'kor_name': '서울특별시 성북구'},
    {'code': '11305', 'kor_name': '서울특별시 강북구'}, {'code': '11320', 'kor_name': '서울특별시 도봉구'},
    {'code': '11350', 'kor_name': '서울특별시 노원구'}, {'code': '11380', 'kor_name': '서울특별시 은평구'},
    {'code': '11410', 'kor_name': '서울특별시 서대문구'}, {'code': '11440', 'kor_name': '서울특별시 마포구'},
    {'code': '11470', 'kor_name': '서울특별시 양천구'}, {'code': '11500', 'kor_name': '서울특별시 강서구'},
    {'code': '11530', 'kor_name': '서울특별시 구로구'}, {'code': '11545', 'kor_name': '서울특별시 금천구'},
    {'code': '11560', 'kor_name': '서울특별시 영등포구'}, {'code': '11590', 'kor_name': '서울특별시 동작구'},
    {'code': '11620', 'kor_name': '서울특별시 관악구'}, {'code': '11650', 'kor_name': '서울특별시 서초구'},
    {'code': '11680', 'kor_name': '서울특별시 강남구'}, {'code': '11710', 'kor_name': '서울특별시 송파구'},
    {'code': '11740', 'kor_name': '서울특별시 강동구'},
    {'code': '41111', 'kor_name': '경기도 수원시 장안구'}, {'code': '41113', 'kor_name': '경기도 수원시 권선구'},
    {'code': '41115', 'kor_name': '경기도 수원시 팔달구'}, {'code': '41117', 'kor_name': '경기도 수원시 영통구'},
    {'code': '41131', 'kor_name': '경기도 성남시 수정구'}, {'code': '41133', 'kor_name': '경기도 성남시 중원구'},
    {'code': '41135', 'kor_name': '경기도 성남시 분당구'}, {'code': '41150', 'kor_name': '경기도 의정부시'},
    {'code': '41171', 'kor_name': '경기도 안양시 만안구'}, {'code': '41173', 'kor_name': '경기도 안양시 동안구'},
    {'code': '41192', 'kor_name': '경기도 부천시 원미구'}, {'code': '41194', 'kor_name': '경기도 부천시 소사구'},
    {'code': '41196', 'kor_name': '경기도 부천시 오정구'}, {'code': '41210', 'kor_name': '경기도 광명시'},
    {'code': '41220', 'kor_name': '경기도 평택시'}, {'code': '41250', 'kor_name': '경기도 동두천시'},
    {'code': '41271', 'kor_name': '경기도 안산시 상록구'}, {'code': '41273', 'kor_name': '경기도 안산시 단원구'},
    {'code': '41281', 'kor_name': '경기도 고양시 덕양구'}, {'code': '41285', 'kor_name': '경기도 고양시 일산동구'},
    {'code': '41287', 'kor_name': '경기도 고양시 일산서구'}, {'code': '41290', 'kor_name': '경기도 과천시'},
    {'code': '41310', 'kor_name': '경기도 구리시'}, {'code': '41360', 'kor_name': '경기도 남양주시'},
    {'code': '41370', 'kor_name': '경기도 오산시'}, {'code': '41390', 'kor_name': '경기도 시흥시'},
    {'code': '41410', 'kor_name': '경기도 군포시'}, {'code': '41430', 'kor_name': '경기도 의왕시'},
    {'code': '41450', 'kor_name': '경기도 하남시'}, {'code': '41461', 'kor_name': '경기도 용인시 처인구'},
    {'code': '41463', 'kor_name': '경기도 용인시 기흥구'}, {'code': '41465', 'kor_name': '경기도 용인시 수지구'},
    {'code': '41480', 'kor_name': '경기도 파주시'}, {'code': '41500', 'kor_name': '경기도 이천시'},
    {'code': '41550', 'kor_name': '경기도 안성시'}, {'code': '41570', 'kor_name': '경기도 김포시'},
    {'code': '41591', 'kor_name': '경기도 화성시 만세구'}, {'code': '41593', 'kor_name': '경기도 화성시 효행구'},
    {'code': '41595', 'kor_name': '경기도 화성시 병점구'}, {'code': '41597', 'kor_name': '경기도 화성시 동탄구'},
    {'code': '41610', 'kor_name': '경기도 광주시'}, {'code': '41630', 'kor_name': '경기도 양주시'},
    {'code': '41650', 'kor_name': '경기도 포천시'}, {'code': '41670', 'kor_name': '경기도 여주시'},
    {'code': '41800', 'kor_name': '경기도 연천군'}, {'code': '41820', 'kor_name': '경기도 가평군'},
    {'code': '41830', 'kor_name': '경기도 양평군'},
]
SEOUL_DISTRICTS = [d for d in LAWD_CD if d['code'].startswith('11')]

REQUEST_TIMEOUT_SECONDS = 10
PAGE_CONCURRENCY = 3      # 국토부 실거래가 API 페이지네이션 동시 요청 수
GEOCODE_CONCURRENCY = 8   # 카카오 지오코딩 API 동시 요청 수 (두 크롤러가 공유)
# 실제 실행에서 72개 구를 다 돌면 뒷부분(특히 경기도)에서 429(요청 과다)가 나는 걸 확인해서
# 재시도로 흡수한다. 백오프는 2초, 4초, 8초로 늘리되 8초를 넘기지 않는다(예전에는 32초까지
# 늘어나 216개 요청이 각각 62초씩 기다리며 실행이 4시간을 넘겼다).
RATE_LIMIT_MAX_RETRIES = 3
RATE_LIMIT_BACKOFF_BASE = 2
RATE_LIMIT_BACKOFF_MAX = 8
# 네트워크가 통째로 막혔을 때(2026-12-14 실행: 실거래 요청 216건 전부 타임아웃) 요청마다
# 재시도를 다 돌면 4시간 넘게 걸린다. 연속 타임아웃이 이 값에 닿으면 즉시 실행을 중단한다.
CIRCUIT_BREAKER_THRESHOLD = 20
# 이번 수집 결과가 기존 데이터의 80%에도 못 미치면 정상 데이터를 축소본으로 덮어쓰지 않고
# 저장을 중단한다(부분 실패가 쌓여 조용히 데이터가 줄어드는 것을 막는다).
MIN_ACCEPTABLE_COLLECT_RATIO = 0.8
# 90일 필터를 정확히 채우려면 현재월 + 이전 3개월을 받아야 한다(3개월만 받으면 90일 중
# 14~28일이 비어 "거래 급감"처럼 보였다).
DEAL_MONTHS_TO_COLLECT = 4

# 토지거래허가는 구별/날짜별로 조회 가능한 최대 기간이 달라서(초과 시 에러 응답) 탐색으로 찾는다.
# 90일에서 10일 단위로 좁혀가며 첫 성공 지점을 찾고, 거기서 1일 단위로 넓혀가며
# 실제 최대 허용 기간을 찾는다. (프론트 90일 필터와 맞춤. 실거래는 이미 3개월치를 받아오고 있어
# 그대로 두고, 허가만 60일로 묶여 있어서 여기를 늘렸다.)
PERMIT_INITIAL_LOOKBACK_DAYS = 90
PERMIT_COARSE_STEP_DAYS = 10
PERMIT_FINE_STEP_DAYS = 1


# -------------------- 서킷브레이커 (연속 타임아웃 시 빠른 중단) -------------------- #
class CircuitBreakerOpen(RuntimeError):
    """연속 타임아웃이 CIRCUIT_BREAKER_THRESHOLD에 닿아 수집을 중단했을 때 발생한다."""


_consecutive_timeouts = 0


def reset_circuit_breaker():
    global _consecutive_timeouts
    _consecutive_timeouts = 0


def _record_network_success():
    global _consecutive_timeouts
    _consecutive_timeouts = 0


def _record_network_timeout():
    """타임아웃/연결 실패를 세고, 연속 임계치에 닿으면 CircuitBreakerOpen을 던진다."""
    global _consecutive_timeouts
    _consecutive_timeouts += 1
    if _consecutive_timeouts >= CIRCUIT_BREAKER_THRESHOLD:
        raise CircuitBreakerOpen(
            f"연속 네트워크 실패 {_consecutive_timeouts}회 - 수집을 중단합니다."
        )


def _backoff_seconds(attempt):
    return min(RATE_LIMIT_BACKOFF_BASE * (2 ** attempt), RATE_LIMIT_BACKOFF_MAX)


# -------------------- HTTP 요청 (공용) -------------------- #
async def fetch_post(session, url, data=None, json_body=None, headers=None, max_retries=RATE_LIMIT_MAX_RETRIES):
    kwargs = {}
    if headers:
        kwargs["headers"] = headers
    if json_body is not None:
        kwargs["json"] = json_body
    elif data is not None:
        kwargs["data"] = data

    for attempt in range(max_retries + 1):
        try:
            async with session.post(url, **kwargs) as response:
                if response.status != 200:
                    if attempt < max_retries:
                        wait = _backoff_seconds(attempt)
                        print(f"[재시도] {url} 상태 코드 {response.status}, {wait}초 후 재시도 ({attempt + 1}/{max_retries})")
                        await asyncio.sleep(wait)
                        continue
                    print(f"[오류] {url} 통신 실패 (상태 코드: {response.status})")
                    return None
                _record_network_success()
                return await response.text()
        except (aiohttp.ClientError, asyncio.TimeoutError) as e:
            if attempt < max_retries:
                wait = _backoff_seconds(attempt)
                print(f"[재시도] {url} 요청 실패({e!r}), {wait}초 후 재시도 ({attempt + 1}/{max_retries})")
                _record_network_timeout()
                await asyncio.sleep(wait)
                continue
            print(f"[오류] {url} 요청 실패({e!r}) 재시도 초과")
            _record_network_timeout()
            return None


# -------------------- 캐시 파일 입출력 (공용, 딕셔너리 형태 캐시는 전부 이 형식) -------------------- #
def load_json_cache(path):
    if not os.path.exists(path):
        print(f"기존 캐시 파일 없음 ({path}). 새로 시작합니다.")
        return {}
    try:
        with open(path, 'r', encoding='utf-8') as f:
            cache = json.load(f)
        print(f"기존 캐시 로드 완료 ({path}): {len(cache)}개")
        return cache
    except (json.JSONDecodeError, OSError) as e:
        print(f"캐시 파일 로드 실패 ({path}, 새로 시작): {e}")
        return {}


def save_json_cache(path, cache):
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(cache, f, ensure_ascii=False, separators=(',', ':'))
    print(f"캐시 파일 저장 완료: {path} ({len(cache)}개)")


def _now_kst_text(now=None):
    """한국시간 표기(YYYY-MM-DD HH:MM:SS). 저장 파일과 캐시의 시각은 모두 이 형식을 쓴다."""
    now = now or datetime.now(timezone.utc)
    return (now + timedelta(hours=9)).strftime("%Y-%m-%d %H:%M:%S")


def _load_existing_output(path):
    if not os.path.exists(path):
        return {}
    try:
        with open(path, 'r', encoding='utf-8') as f:
            existing = json.load(f)
    except (json.JSONDecodeError, OSError):
        return {}
    return existing if isinstance(existing, dict) else {}


def existing_covered_from(path):
    """기존 데이터 파일에 기록된 수집 범위 시작일. 이번 실행이 중단돼도 범위 표시를 잃지 않게 한다."""
    return _load_existing_output(path).get("covered_from") or ""


def _write_json_file(path, payload):
    """프론트가 읽는 JSON은 공백 없이 저장한다("key": value → "key":value).
    들여쓰기만 빼도 13MB → 9.7MB로 줄고, 데이터는 그대로다."""
    os.makedirs(os.path.dirname(path) or '.', exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(payload, f, ensure_ascii=False, separators=(',', ':'))


def _record_key(record, fields):
    return tuple(str(record.get(field, '')) for field in fields)


def merge_dataset_records(existing_records, new_records, keep_sgg_cds, dedupe_fields,
                          keep_days=None, today=None):
    """이번 실행에서 실패(또는 일부 실패)한 구는 이전 데이터를 그대로 이어받고, 성공한 구만
    새 결과로 교체한다. 매 실행이 같은 기간을 다시 긁어오므로 새 결과에 이미 있는 레코드는
    이전 데이터에서 빼서, 같은 거래가 두 번 세어지지 않게 한다.
    """
    keep = {str(code) for code in (keep_sgg_cds or [])}
    if not keep:
        return list(new_records)

    new_keys = {_record_key(record, dedupe_fields) for record in new_records}
    carried = []
    for record in existing_records:
        if str(record.get('sggCd', '')) not in keep:
            continue
        if _record_key(record, dedupe_fields) in new_keys:
            continue
        carried.append(record)

    if keep_days is not None:
        cutoff = ((today or date.today()) - timedelta(days=keep_days)).strftime('%Y%m%d')
        carried = [r for r in carried if str(r.get('date', '')) >= cutoff]

    return list(new_records) + carried


def latest_record_date(records):
    dates = [str(r.get('date', '')) for r in records]
    dates = [d for d in dates if len(d) == 8 and d.isdigit()]
    return max(dates) if dates else ''


def classify_collection_status(result):
    """수집 결과를 ok / partial / failed로 나눈다.

    - failed: 좌표를 얻은 레코드가 하나도 없거나(= 전면 실패), 성공한 구가 하나도 없음
    - partial: 실패한 구가 하나라도 있음(성공한 구는 새 데이터, 실패한 구는 이전 데이터 유지)
    - ok: 모든 구가 정상 응답
    """
    total = result.get('district_count') or 0
    failed = result.get('failed_districts') or []
    ok_districts = max(0, total - len(failed)) if total else 0
    if not result.get('data') or ok_districts == 0:
        return 'failed'
    if failed:
        return 'partial'
    return 'ok'


def save_data(path, data, extra=None, meta=None):
    """데이터 파일을 저장하면서 수집 상태 메타를 함께 남긴다.

    meta:
      status            'ok' | 'partial' | 'failed'
      failed_districts  [{'code','name','reason'}] - 이번 실행에서 실패한 구
      failed_sgg_cds    실패한 구 코드 (이전 데이터를 이어받을 대상)
      district_count / ok_district_count / skipped_no_coord
      last_attempt_at   이번 시도 시각
      dedupe_fields / keep_days  병합 시 중복 판정 기준과 보관 기간

    전면 실패(0건)면 기존 데이터를 덮어쓰지 않고 상태 메타만 갱신한다 - 화면이 '수집 실패'를
    표시할 수 있게 하기 위해서다.
    """
    meta = dict(meta or {})
    # 이번 실행에서 값이 없는(None) 메타는 기존 파일 값을 덮어쓰지 않는다.
    extra = {key: value for key, value in (extra or {}).items() if value is not None}
    existing = _load_existing_output(path)
    existing_data = existing.get('data') or []
    now_text = _now_kst_text()

    failed_cds = meta.get('failed_sgg_cds') or []
    merged = list(data)
    if failed_cds and existing_data:
        merged = merge_dataset_records(
            existing_data,
            data,
            failed_cds,
            dedupe_fields=meta.get('dedupe_fields') or ('address', 'date'),
            keep_days=meta.get('keep_days'),
        )

    status = meta.get('status') or ('ok' if merged else 'failed')

    # 전면 실패(이번에 성공한 구가 하나도 없음)면 기존 데이터와 last_updated를 그대로 두고 상태만
    # 남긴다. last_updated는 '데이터가 마지막으로 갱신된 시각'이고, 프론트 기간 필터의 기준일이다.
    if (not merged or status == 'failed') and existing_data:
        print(f"[경고] {path}: 이번 실행에서 새로 수집된 데이터가 없어 기존 데이터({len(existing_data)}건)를 덮어쓰지 않고 유지합니다.")
        output = dict(existing)
        output['data'] = existing_data
        # last_updated는 '실제 데이터가 마지막으로 갱신된 시각'으로 남긴다(프론트 기간 필터의 기준일).
        output.setdefault('last_updated', now_text)
        output['status'] = 'failed'
        output['last_attempt_at'] = meta.get('last_attempt_at') or now_text
        output['last_success_at'] = (
            meta.get('last_success_at') or existing.get('last_success_at') or existing.get('last_updated') or ''
        )
        output['failed_districts'] = list(meta.get('failed_districts') or [])
        output['district_count'] = meta.get('district_count')
        output['ok_district_count'] = meta.get('ok_district_count')
        output['skipped_no_coord'] = meta.get('skipped_no_coord')
        output['latest_deal_date'] = existing.get('latest_deal_date') or latest_record_date(existing_data)
        if extra:
            output.update(extra)
        _write_json_file(path, output)
        print(f"상태 갱신 ({path}): status=failed, 기존 데이터 {len(existing_data)}건 유지")
        return output

    output = {
        "last_updated": now_text,
        "status": status,
        "last_attempt_at": meta.get('last_attempt_at') or now_text,
        "last_success_at": (
            now_text if status == 'ok'
            else (meta.get('last_success_at') or existing.get('last_success_at') or existing.get('last_updated') or '')
        ),
        "failed_districts": list(meta.get('failed_districts') or []),
        "district_count": meta.get('district_count'),
        "ok_district_count": meta.get('ok_district_count'),
        "skipped_no_coord": meta.get('skipped_no_coord'),
        "latest_deal_date": latest_record_date(merged),
        "data": merged,
    }
    if extra:
        output.update(extra)
    _write_json_file(path, output)
    failed_note = f", 실패 {len(output['failed_districts'])}구" if output['failed_districts'] else ''
    print(f"저장 완료 ({path}): {now_text}, {len(merged)}건, status={status}{failed_note}")
    return output


def write_github_step_summary(lines):
    """GitHub Actions 실행 요약(Step summary)에 수집 결과를 남긴다. 워크플로 파일을 고치지 않아도
    실행 화면에서 성공/부분 실패/전면 실패를 바로 볼 수 있게 하는 용도다.
    """
    path = os.getenv('GITHUB_STEP_SUMMARY')
    if not path:
        return
    try:
        with open(path, 'a', encoding='utf-8') as f:
            f.write("\n".join(lines) + "\n")
    except OSError as e:
        print(f"[경고] GITHUB_STEP_SUMMARY 기록 실패: {e}")


# -------------------- 카카오 좌표 변환 (실거래/허가 공용, 캐시 공유) -------------------- #
def pick_best_document(documents):
    for keyword in ('아파트', '주거시설', '부동산'):
        matches = [doc for doc in documents if keyword in (doc.get('category_name') or '')]
        if matches:
            return matches[0]
    return documents[0] if documents else None


def clean_place_name(name):
    """'힐스테이트메디알레아파트 (2026년10월예정)' 처럼 입주 예정 표기가 붙은 이름을 정리한다."""
    if not name:
        return name
    cleaned = re.sub(r'\s*\([^)]*(?:예정|분양|신축)[^)]*\)\s*', ' ', str(name))
    cleaned = re.sub(r'\s+', ' ', cleaned).strip()
    return cleaned or name


def is_residential_category(category_name):
    """아파트/주거시설 카테고리인지. 편의점·중개업소 등 시설 카테고리는 주거로 보지 않는다."""
    if not category_name:
        return False
    if any(keyword in category_name for keyword in FACILITY_CATEGORY_KEYWORDS):
        return False
    return any(keyword in category_name for keyword in RESIDENTIAL_CATEGORY_KEYWORDS)


def is_facility_document(doc):
    code = doc.get('category_group_code') or ''
    if code and code in EXCLUDED_CATEGORY_CODES:
        return True
    return any(keyword in (doc.get('category_name') or '') for keyword in FACILITY_CATEGORY_KEYWORDS)


def looks_non_residential_name(name):
    """예전 캐시에 남아 있는 비아파트 이름(편의점·중개소·노인정 등)을 찾아낸다."""
    if not name:
        return False
    return any(keyword in str(name) for keyword in FACILITY_CATEGORY_KEYWORDS)


def _jibun_pattern(jibun):
    return re.compile(r'(?<![\d-])' + re.escape(jibun) + r'(?![\d-])')


def _jibun_and_dong_from_address(address):
    """'서울특별시 노원구 중계동 504-1' -> ('504-1', '중계동')"""
    tokens = [token for token in str(address or '').split() if token]
    jibun = ''
    for token in reversed(tokens):
        if re.fullmatch(r'(산)?\d+(-\d+)?', token):
            jibun = token
            break
    dong = ''
    for token in reversed(tokens):
        if token == jibun:
            continue
        if token.endswith(('동', '가', '읍', '면', '리')):
            dong = token
            break
    return jibun, dong


def address_matches_jibun(doc, jibun):
    """검색 결과의 지번주소가 실제로 같은 번지인지 확인한다(다른 번지의 편의점 좌표를 쓰지 않도록)."""
    if not jibun:
        return False
    address = ' '.join(t for t in (doc.get('address_name'), doc.get('road_address_name')) if t)
    if not address:
        return False
    if _jibun_pattern(jibun).search(address):
        return True
    return bool(_jibun_pattern(jibun.replace(' ', '')).search(address.replace(' ', '')))


def address_in_dong(doc, dong):
    if not dong:
        return False
    address = ' '.join(t for t in (doc.get('address_name'), doc.get('road_address_name')) if t)
    return dong in address


def select_geocode_document(documents, address=''):
    """카카오 키워드 검색 결과에서 이 주소의 좌표로 쓸 문서와, 그 문서의 이름을 지도에 써도
    되는지(아파트/주거시설 카테고리인지)를 함께 고른다.

    - 지번이 일치하고 아파트/주거시설이면 좌표·이름 둘 다 사용
    - 지번이 일치하지만 편의점·중개소 같은 시설이면 좌표만 사용하고 이름은 비운다
      (호출한 쪽이 주소나 실거래 단지명으로 대신 채운다)
    - 지번이 맞는 결과가 없으면 좌표를 믿지 않고 버린다(다른 번지에 핀이 꿇는 것보다 낫다)
    """
    if not documents:
        return None, False

    jibun, dong = _jibun_and_dong_from_address(address)
    jibun_matches = [doc for doc in documents if address_matches_jibun(doc, jibun)]
    if jibun_matches:
        residential = [doc for doc in jibun_matches if is_residential_category(doc.get('category_name'))]
        if residential:
            return pick_best_document(residential), True
        non_facility = [doc for doc in jibun_matches if not is_facility_document(doc)]
        if non_facility:
            return pick_best_document(non_facility), False
        return pick_best_document(jibun_matches), False

    return None, False


def address_display_label(address):
    """좌표는 찾았는데 아파트 이름을 믿을 수 없을 때 보여줄 이름: '동 지번'."""
    tokens = [token for token in str(address or '').split() if token]
    if len(tokens) >= 2:
        return ' '.join(tokens[-2:])
    return tokens[0] if tokens else ''


def normalize_cache_entry(entry):
    """예전 캐시([이름, lat, lng] 리스트)와 새 캐시(상태 dict)를 같은 모양으로 읽는다."""
    if entry is None:
        return None
    if isinstance(entry, dict):
        return entry
    if isinstance(entry, (list, tuple)):
        name = entry[0] if len(entry) > 0 else None
        lat = entry[1] if len(entry) > 1 else None
        lng = entry[2] if len(entry) > 2 else None
        return {
            'status': 'ok' if (lat and lng) else 'failed',
            'name': name,
            'lat': lat,
            'lng': lng,
            'name_trusted': None,   # 예전 캐시에는 카테고리 정보가 없어 이름의 출처를 모른다
            'at': None,
        }
    return None


def _cache_entry_is_fresh(entry, now_text=None):
    at = entry.get('at')
    if not at:
        return False  # 시각이 없는 예전 실패 기록은 한 번 다시 시도한다
    now_text = now_text or _now_kst_text()
    cutoff = (datetime.strptime(now_text, "%Y-%m-%d %H:%M:%S")
              - timedelta(days=GEOCODE_FAILED_RETRY_DAYS)).strftime("%Y-%m-%d %H:%M:%S")
    return str(at) >= cutoff


def cached_geocode_result(address, cache, now_text=None):
    """캐시만으로 답할 수 있으면 (name, lat, lng)을, 다시 조회해야 하면 None을 반환한다.

    실패를 영구 캐시하지 않는다: 실패 기록도 GEOCODE_FAILED_RETRY_DAYS(30일)가 지나면 재시도한다.
    """
    entry = normalize_cache_entry(cache.get(address))
    if entry is None:
        return None

    if entry.get('status') == 'ok' and entry.get('lat') and entry.get('lng'):
        name = entry.get('name')
        # 예전 캐시에 남은 편의점·중개소 이름은 이름만 다시 확인해 정리한다(좌표는 그대로 싣는다).
        if entry.get('name_trusted') is None and looks_non_residential_name(name) \
                and not _cache_entry_is_fresh(entry, now_text):
            return None
        return name, entry['lat'], entry['lng']

    if _cache_entry_is_fresh(entry, now_text):
        return None, None, None
    return None


async def fetch_address_geocode(session, address):
    """키워드 검색에 그 지번의 장소가 하나도 없을 때, 지번 주소 자체로 좌표를 얻는다.
    새로 허가받은 단지는 카카오에 아직 장소로 등록되지 않았을 수 있어, 이 폴백이 없으면
    허가·실거래 레코드가 지도에서 통째로 사라진다. 반환: (lat, lng) 또는 None.
    """
    headers = {'Authorization': f'KakaoAK {KAKAO_API_KEY}'}
    result = await fetch_post(session, KAKAO_ADDRESS_SEARCH_URL, data={'query': address}, headers=headers)
    if result is None:
        return None
    try:
        documents = json.loads(result).get('documents') or []
    except (json.JSONDecodeError, AttributeError):
        return None

    jibun, _ = _jibun_and_dong_from_address(address)
    if not jibun:
        return None
    for doc in documents:
        names = ' '.join(filter(None, [
            (doc.get('address') or {}).get('address_name'),
            (doc.get('road_address') or {}).get('address_name'),
        ])).replace(' ', '')
        # 같은 번지인지 반드시 확인한다(주소 검색도 유사 주소를 섞어 돌려준다).
        if _jibun_pattern(jibun.replace(' ', '')).search(names) and doc.get('y') and doc.get('x'):
            return doc['y'], doc['x']
    return None


async def get_lat_lon(session, address, cache):
    cached = cached_geocode_result(address, cache)
    if cached is not None:
        return cached

    headers = {'Authorization': f'KakaoAK {KAKAO_API_KEY}'}
    result = await fetch_post(session, KAKAO_KEYWORD_SEARCH_URL, data={'query': address}, headers=headers)
    if result is None:
        # 네트워크 오류는 캐시하지 않아 다음 실행에서 재시도되게 한다.
        return None, None, None

    try:
        data = json.loads(result)
        documents = data.get('documents') or []
    except (json.JSONDecodeError, AttributeError) as e:
        print(f"지오코딩 응답 파싱 실패 ({address}): {e}")
        return None, None, None

    doc, name_trusted = select_geocode_document(documents, address)
    now_text = _now_kst_text()
    if doc is None or not doc.get('y') or not doc.get('x'):
        # 키워드 검색에 장소가 없어도 지번 주소로 좌표를 얻으면 레코드를 살린다(이름은 비움).
        address_coords = await fetch_address_geocode(session, address)
        if address_coords:
            lat, lng = address_coords
            cache[address] = {
                'status': 'ok',
                'name': None,
                'lat': lat,
                'lng': lng,
                'name_trusted': False,
                'source': 'address',
                'at': now_text,
            }
            return None, lat, lng
        # '정상 응답인데 매칭 실패'도 시각과 함께 남겨 GEOCODE_FAILED_RETRY_DAYS 뒤에는 다시 시도한다.
        cache[address] = {'status': 'failed', 'reason': 'no_match', 'at': now_text}
        return None, None, None

    place_name = clean_place_name(doc.get('place_name')) if name_trusted else None
    cache[address] = {
        'status': 'ok',
        'name': place_name,
        'lat': doc['y'],
        'lng': doc['x'],
        'name_trusted': name_trusted,
        'category': doc.get('category_name'),
        'at': now_text,
    }
    return place_name, doc['y'], doc['x']


async def geocode_unique_addresses(session, addresses, cache, stats, semaphore):
    """주소 목록을 중복 없이 지오코딩해 {주소: (place_name, lat, lng)} 딕셔너리로 반환한다."""
    unique_addresses = list(dict.fromkeys(addresses))
    for address in unique_addresses:
        # 캐시에 있어도 재시도 기한이 지난 실패 기록은 API를 다시 부른다.
        if cached_geocode_result(address, cache) is not None:
            stats["cache_hit"] += 1
        else:
            stats["api_call"] += 1

    async def geocode_one(address):
        async with semaphore:
            return address, await get_lat_lon(session, address, cache)

    return dict(await asyncio.gather(*(geocode_one(a) for a in unique_addresses)))


# ==================== 실거래가 (국토부 RTMS) ==================== #
def parse_xml_items(xml_text):
    """API 응답 XML에서 item 목록을 파싱한다. API 자체 오류 응답이면 ValueError를 낸다."""
    root = ET.fromstring(xml_text)
    result_code = root.find('.//resultCode')
    if result_code is not None and result_code.text != '000':
        result_msg = root.find('.//resultMsg')
        raise ValueError(result_msg.text if result_msg is not None else '알 수 없는 API 오류')

    items = [
        {child.tag: (child.text.strip() if child.text else "") for child in item}
        for item in root.findall('.//item')
    ]
    return root, items


async def fetch_page(session, semaphore, url, params, max_retries=RATE_LIMIT_MAX_RETRIES):
    async with semaphore:
        text = None
        for attempt in range(max_retries + 1):
            try:
                async with session.get(url, params=params) as response:
                    if response.status == 429:
                        if attempt < max_retries:
                            wait = _backoff_seconds(attempt)
                            print(f"[재시도] {params['pageNo']}페이지 429(요청 과다), {wait}초 후 재시도 ({attempt + 1}/{max_retries})")
                            await asyncio.sleep(wait)
                            continue
                        print(f"[오류] {params['pageNo']}페이지 429(요청 과다) 재시도 초과")
                        return None, []
                    if response.status != 200:
                        print(f"[오류] {params['pageNo']}페이지 통신 실패 (상태 코드: {response.status})")
                        return None, []
                    _record_network_success()
                    text = await response.text()
                    break
            except (aiohttp.ClientError, asyncio.TimeoutError) as e:
                if attempt < max_retries:
                    wait = _backoff_seconds(attempt)
                    print(f"[재시도] {params['pageNo']}페이지 요청 실패({e!r}), {wait}초 후 재시도 ({attempt + 1}/{max_retries})")
                    _record_network_timeout()
                    await asyncio.sleep(wait)
                    continue
                print(f"[오류] {params['pageNo']}페이지 요청 실패({e!r}) 재시도 초과")
                _record_network_timeout()
                return None, []

    try:
        return parse_xml_items(text)
    except (ET.ParseError, ValueError) as e:
        print(f"[오류] {params['pageNo']}페이지 파싱 실패: {e}")
        return None, []


async def fetch_all_apt_trade_data(session, semaphore, api_key, lawd_cd, deal_ymd, num_of_rows=1000):
    """반환: (item 목록, 성공 여부).

    성공 여부는 '요청이 실패하지 않았는가'로 판단한다. 결과 0건이어도 API가 정상 응답한 것이면
    성공이다 - "그 달 거래가 없는 구"와 "응답이 전부 타움이 넘어간 구"를 구분해야 부분 실패를
    정확히 기록할 수 있다.
    """
    base_params = {
        "serviceKey": api_key,
        "LAWD_CD": lawd_cd,
        "DEAL_YMD": deal_ymd,
        "numOfRows": str(num_of_rows),
    }

    first_root, first_items = await fetch_page(session, semaphore, APT_TRADE_URL, {**base_params, "pageNo": "1"})
    if first_root is None:
        return [], False

    total_count_element = first_root.find('.//totalCount')
    if total_count_element is None:
        print(f"[알림] {lawd_cd} {deal_ymd}: 데이터를 찾을 수 없거나 API 응답이 올바르지 않습니다.")
        return first_items, True

    try:
        total_count = int((total_count_element.text or '0').strip())
    except (TypeError, ValueError):
        total_count = 0

    total_pages = math.ceil(total_count / num_of_rows)
    tasks = [
        fetch_page(session, semaphore, APT_TRADE_URL, {**base_params, "pageNo": str(page)})
        for page in range(2, total_pages + 1)
    ]

    all_items = list(first_items)
    ok = True
    if tasks:
        for page_root, page_items in await asyncio.gather(*tasks):
            if page_root is None:
                ok = False   # 일부 페이지 실패: 수집된 만큼만 쓰고 구는 '부분 실패'로 표시
                continue
            all_items.extend(page_items)

    print(f"[완료] {lawd_cd}, {deal_ymd}, {len(all_items)}개의 데이터를 수집했습니다."
          + ("" if ok else " (일부 페이지 실패)"))
    return all_items, ok


def target_deal_months(today, months=DEAL_MONTHS_TO_COLLECT):
    """이번 달부터 거슬러 올라가며 수집할 계약월(YYYYMM) 목록.

    프론트의 90일 필터를 실제로 채우려면 현재월 포함 4개월이 필요하다(예전 3개월 수집 때는
    90일을 골라도 9/14~9/30 17일치가 아예 비어 있었다).
    """
    result = []
    cursor = today.replace(day=1)
    for _ in range(months):
        result.append(cursor.strftime("%Y%m"))
        cursor = (cursor - timedelta(days=1)).replace(day=1)
    return result


def covered_from_date(months):
    """수집한 계약월 중 가장 이른 달의 1일(YYYYMMDD). 프론트가 실제 수집 범위를 표시한다."""
    if not months:
        return ""
    oldest = min(months)
    return f"{oldest}01"


def is_cancelled_deal(record):
    """국토부 응답의 cdealType == 'O'는 해제된 거래다. 집계에 넣으면 없는 거래가 생긴다."""
    return str(record.get("cdealType", "") or "").strip().upper() == "O"


def _coord(value):
    """좌표는 소수점 6자리(약 0.1m)면 충분하다. JSON 크기를 줄이고 프론트 keyOf와도 맞춘다."""
    try:
        return round(float(value), 6)
    except (TypeError, ValueError):
        return value


def duplicate_stats(records, fields):
    """고유키 기준 고유 건수/중복 건수를 센다. "중복 신고"와 "별개 거래"를 데이터로 남기기 위함."""
    seen = set()
    duplicates = 0
    for record in records:
        key = _record_key(record, fields)
        if key in seen:
            duplicates += 1
        else:
            seen.add(key)
    return len(seen), duplicates


def should_abort_save(new_count, existing_count, min_ratio=MIN_ACCEPTABLE_COLLECT_RATIO):
    """이번 결과가 기존 데이터의 min_ratio 미만이면 저장을 중단해야 하는가."""
    if not existing_count:
        return False
    return new_count < existing_count * min_ratio


async def geocode_trade_records(session, records, cache, stats, semaphore):
    resolved = await geocode_unique_addresses(session, (r["ADDRESS"] for r in records), cache, stats, semaphore)

    geocoded = []
    for record in records:
        place_name, lat, lng = resolved[record["ADDRESS"]]
        if lat and lng:
            geocoded.append({
                "address": record["ADDRESS"],
                "place_name": record["aptNm"] if place_name is None else place_name,
                "aptNm": record["aptNm"],
                "lat": _coord(lat),
                "lng": _coord(lng),
                "date": f"{record['dealYear']}{record['dealMonth'].zfill(2)}{record['dealDay'].zfill(2)}",
                "sggCd": record["sggCd"],
                "excluUseAr": record["excluUseAr"],
                "floor": record["floor"],
                "dealAmount": record["dealAmount"],
            })
    return geocoded


async def process_district_trade(session, district, target_months, page_semaphore, geocode_semaphore, cache, stats):
    month_results = await asyncio.gather(*(
        fetch_all_apt_trade_data(session, page_semaphore, DATAGOKR_API_KEY, district["code"], deal_ymd)
        for deal_ymd in target_months
    ))
    fetched_ok = all(result_ok for _, result_ok in month_results)
    records = [item for page_items, _ in month_results for item in page_items]

    # 해제된 거래(cdealType == 'O')는 집계에서 뺀다. 예전에는 이 필드를 아예 버려서
    # 취소된 거래가 실거래로 남았다.
    cancelled = 0
    kept = []
    for record in records:
        if is_cancelled_deal(record):
            cancelled += 1
            continue
        kept.append(record)
    records = kept

    for record in records:
        record["ADDRESS"] = f"{district['kor_name']} {record['umdNm']} {record['jibun']}"
        record["sggCd"] = district["code"]

    geocoded = await geocode_trade_records(session, records, cache, stats, geocode_semaphore)
    return {
        "items": geocoded,
        "ok": fetched_ok,
        "fetched": len(records),
        "cancelled": cancelled,
        "skipped_no_coord": len(records) - len(geocoded),
    }


async def crawl_trades(session, page_semaphore, geocode_semaphore, cache, stats):
    """실거래를 수집하고, 구별 실패 목록과 좌표를 못 얻은 건수를 함께 돌려준다.

    실패한 구를 콕 집어 남겨야 (1) 화면에 '일부 지역 수집 실패'를 표시하고 (2) 그 구의 이전
    데이터를 유지한 채 나머지 구만 새 결과로 바꿀 수 있다.
    """
    target_months = target_deal_months(date.today())
    data = []
    failed_districts = []
    skipped_no_coord = 0
    cancelled_deals = 0

    for district in LAWD_CD:
        # 한 구의 응답이 예상과 다른 형태(필드 누락 등)여도 나머지 구 수집은 계속되게 한다.
        try:
            result = await process_district_trade(
                session, district, target_months, page_semaphore, geocode_semaphore, cache, stats
            )
        except CircuitBreakerOpen:
            raise
        except (KeyError, ValueError, TypeError, aiohttp.ClientError, asyncio.TimeoutError) as e:
            print(f"[오류] {district['code']} {district['kor_name']} 실거래 처리 실패, 건너뜀: {e}")
            failed_districts.append({
                "code": district["code"],
                "name": district["kor_name"],
                "reason": f"{type(e).__name__}: {e}"[:160],
            })
            continue

        data.extend(result["items"])
        skipped_no_coord += result["skipped_no_coord"]
        cancelled_deals += result.get("cancelled", 0)
        if not result["ok"]:
            failed_districts.append({
                "code": district["code"],
                "name": district["kor_name"],
                "reason": "request_failed",
            })
        print(f"[{district['code']}] {district['kor_name']} 실거래 {len(result['items'])}건"
              + ("" if result["ok"] else " (일부 요청 실패)")
              + (f" · 해제거래 {result['cancelled']}건 제외" if result.get("cancelled") else ""))

    unique_keys, duplicate_rows = duplicate_stats(data, TRADE_DEDUPE_FIELDS)
    if cancelled_deals:
        print(f"[정리] 해제(cdealType=O) 거래 {cancelled_deals}건 제외")
    if duplicate_rows:
        print(f"[알림] 실거래 고유키 중복 {duplicate_rows}건 (고유 {unique_keys}건)")

    return {
        "data": data,
        "failed_districts": failed_districts,
        "skipped_no_coord": skipped_no_coord,
        "district_count": len(LAWD_CD),
        "covered_from": covered_from_date(target_months),
        "cancelled_deals": cancelled_deals,
        "unique_keys": unique_keys,
        "duplicate_rows": duplicate_rows,
    }


# ==================== 토지거래허가 (서울시, 서울만 해당) ==================== #
async def _try_fetch_permits(session, district, today, lookback_days):
    """지정한 조회기간으로 1회 시도. 실패/에러/빈 결과면 None."""
    begin_date = (today - timedelta(days=lookback_days)).strftime("%Y%m%d")
    end_date = today.strftime("%Y%m%d")
    payload = {"sggCd": district["code"], "beginDate": begin_date, "endDate": end_date}

    result = await fetch_post(session, PERMIT_CONTRACT_LIST_URL, data=payload)
    if result is None:
        return None

    try:
        content = json.loads(result)
    except json.JSONDecodeError as e:
        print(f"{district['code']} {district['kor_name']} {lookback_days}일 응답 파싱 실패: {e}")
        return None

    return content.get("result") or None


async def find_widest_successful_window(attempt, initial_days, coarse_step, fine_step=PERMIT_FINE_STEP_DAYS):
    """attempt(days) -> 성공 시 결과, 실패 시 None을 반환하는 콜백.

    굵은 단위(coarse_step)로 좁혀가며 처음 성공하는 지점을 찾은 뒤,
    그 지점에서 1일 단위로 넓혀가며 실제로 성공하는 가장 넓은 기간을 찾는다.
    (지역구/날짜마다 허용되는 최대 조회기간이 달라서 상수로 고정할 수 없다.)
    """
    coarse_days = initial_days
    result = None
    while coarse_days > 0:
        result = await attempt(coarse_days)
        if result is not None:
            break
        coarse_days -= coarse_step

    if result is None:
        return 0, None

    best_days, best_result = coarse_days, result
    for fine_days in range(coarse_days + fine_step, min(coarse_days + coarse_step, initial_days), fine_step):
        candidate = await attempt(fine_days)
        if candidate is None:
            break
        best_days, best_result = fine_days, candidate

    return best_days, best_result


async def fetch_district_permits(session, district, today, window_cache, result_info=None):
    """조회 가능한 최대 기간을 찾는다. 하루 3회씩 매번 15번 안팎으로 탐색하는 대신,
    지난 실행에서 통했던 기간(window_cache)을 먼저 시도한다 - 이건 데이터가 아니라
    "탐색 파라미터"라 캐시해도 결과 데이터의 실시간성에는 영향이 없다.

    result_info(딕셔너리)를 넘기면 result_info['ok']에 이번 구 수집의 성공 여부를 담는다.
    (빈 결과는 "허가가 없는 구"와 "조회 실패" 둘 다일 수 있어 호출 쪽이 구분할 수 없기 때문)
    """
    def report(records, ok):
        if result_info is not None:
            result_info['ok'] = ok
        return records

    async def attempt(lookback_days):
        result = await _try_fetch_permits(session, district, today, lookback_days)
        if result is None:
            print(f"{district['code']} {district['kor_name']} {lookback_days}일 로드 실패")
        return result

    cached_days = window_cache.get(district['code'])
    if cached_days:
        cached_result = await attempt(cached_days)
        if cached_result is not None:
            # 하루 지날 때마다 실제 허용 범위가 넓어질 수 있어 1일만 더 넓혀서 확인해본다.
            wider_days = min(cached_days + 1, PERMIT_INITIAL_LOOKBACK_DAYS)
            wider_result = await attempt(wider_days) if wider_days > cached_days else None
            if wider_result is not None:
                window_cache[district['code']] = wider_days
                print(f"{district['code']} {district['kor_name']} 캐시된 조회기간 +1일 확인: {wider_days}일")
                return report(wider_result, True)
            window_cache[district['code']] = cached_days
            print(f"{district['code']} {district['kor_name']} 캐시된 조회기간 재사용: {cached_days}일")
            return report(cached_result, True)
        print(f"{district['code']} {district['kor_name']} 캐시된 조회기간({cached_days}일) 실패, 전체 재탐색")

    best_days, best_result = await find_widest_successful_window(
        attempt, PERMIT_INITIAL_LOOKBACK_DAYS, PERMIT_COARSE_STEP_DAYS
    )
    if best_result:
        window_cache[district['code']] = best_days
        print(f"{district['code']} {district['kor_name']} 최대 조회기간 {best_days}일")
        return report(best_result, True)
    return report([], False)


def filter_residential_permits(records):
    return [
        x for x in records
        if x["USE_PURP"] == "주거용" and x["JOB_GBN_NM"] == "허가" and x["JIMOK"] == "대"
    ]


async def geocode_permit_records(session, records, cache, stats, semaphore):
    resolved = await geocode_unique_addresses(session, (r["ADDRESS"] for r in records), cache, stats, semaphore)

    geocoded = []
    for record in records:
        place_name, lat, lng = resolved[record["ADDRESS"]]
        if lat and lng:
            geocoded.append({
                "address": record["ADDRESS"],
                # 허가 데이터는 단지명이 없어 이름을 전부 카카오 검색에 의존한다. 아파트/주거시설
                # 카테고리가 아니면(편의점·중개소 등) 이름을 비우고 '동 지번'으로 보여준다.
                "place_name": place_name or address_display_label(record["ADDRESS"]),
                "lat": _coord(lat),
                "lng": _coord(lng),
                "date": record["HNDL_YMD"],
                "sggCd": record["SGG_CD"],
            })
    return geocoded


async def process_district_permit(session, district, today, geocode_semaphore, cache, stats, window_cache):
    fetch_info = {}
    records = await fetch_district_permits(session, district, today, window_cache, fetch_info)
    residential = filter_residential_permits(records)

    # 서울시 API는 ADDRESS를 이미 "구 동 지번" 형태로 내려준다. 실거래 데이터와 형식을
    # 맞추기 위해 앞에 "서울특별시"만 붙인다(district['kor_name']은 "서울특별시 구" 전체라
    # 그대로 붙이면 구 이름이 중복된다).
    for record in residential:
        record["ADDRESS"] = f"서울특별시 {record['ADDRESS'].strip()}"

    geocoded = await geocode_permit_records(session, residential, cache, stats, geocode_semaphore)
    return {
        "items": geocoded,
        "ok": fetch_info.get("ok", True),
        "fetched": len(residential),
        "skipped_no_coord": len(residential) - len(geocoded),
    }


async def crawl_permits(session, geocode_semaphore, cache, stats, window_cache):
    today = date.today()
    data = []
    failed_districts = []
    skipped_no_coord = 0

    for district in SEOUL_DISTRICTS:
        try:
            result = await process_district_permit(
                session, district, today, geocode_semaphore, cache, stats, window_cache
            )
        except CircuitBreakerOpen:
            raise
        except (KeyError, ValueError, TypeError, aiohttp.ClientError, asyncio.TimeoutError) as e:
            print(f"[오류] {district['code']} {district['kor_name']} 허가 처리 실패, 건너뜀: {e}")
            failed_districts.append({
                "code": district["code"],
                "name": district["kor_name"],
                "reason": f"{type(e).__name__}: {e}"[:160],
            })
            continue

        data.extend(result["items"])
        skipped_no_coord += result["skipped_no_coord"]
        if not result["ok"]:
            failed_districts.append({
                "code": district["code"],
                "name": district["kor_name"],
                "reason": "request_failed",
            })
        print(f"[{district['code']}] {district['kor_name']} 토지거래허가 {len(result['items'])}건"
              + ("" if result["ok"] else " (조회 실패)"))

    unique_keys, duplicate_rows = duplicate_stats(data, PERMIT_DEDUPE_FIELDS)
    if duplicate_rows:
        print(f"[알림] 허가 고유키 중복 {duplicate_rows}건 (고유 {unique_keys}건)")

    return {
        "data": data,
        "failed_districts": failed_districts,
        "skipped_no_coord": skipped_no_coord,
        "district_count": len(SEOUL_DISTRICTS),
        "unique_keys": unique_keys,
        "duplicate_rows": duplicate_rows,
    }


def compute_permit_safe_days(window_cache):
    """구별로 실제 조회 가능한 기간이 다를 수 있어(날짜별로도 바뀜), 코로플레스로 지역을
    공정하게 비교하려면 모든 구가 공통으로 보장하는 최소 기간까지만 써야 한다. 한 구라도
    기록이 없으면(한 번도 성공한 적 없음) 0으로 잡아 보수적으로 계산한다.
    """
    return min((window_cache.get(d['code'], 0) for d in SEOUL_DISTRICTS), default=0)


# -------------------- 실행 -------------------- #
def collection_summary(result, label):
    total = result["district_count"]
    failed = result["failed_districts"]
    summary = (
        f"{label} {len(result['data'])}건 · 성공 {total - len(failed)}/{total}구"
        f" · 좌표없음 {result['skipped_no_coord']}건"
    )
    if failed:
        names = ', '.join(d['name'] for d in failed[:5])
        summary += f" · 실패 {len(failed)}구({names}{'…' if len(failed) > 5 else ''})"
    return summary


async def main():
    if not KAKAO_API_KEY:
        raise SystemExit("KAKAO_API_KEY 환경변수가 설정되지 않았습니다.")
    if not DATAGOKR_API_KEY:
        raise SystemExit("DATAGOKR_API_KEY 환경변수가 설정되지 않았습니다.")

    cache = load_json_cache(CACHE_FILE_PATH)
    window_cache = load_json_cache(PERMIT_WINDOW_CACHE_PATH)
    trade_stats = {"api_call": 0, "cache_hit": 0}
    permit_stats = {"api_call": 0, "cache_hit": 0}
    reset_circuit_breaker()

    timeout = aiohttp.ClientTimeout(total=REQUEST_TIMEOUT_SECONDS)
    page_semaphore = asyncio.Semaphore(PAGE_CONCURRENCY)
    geocode_semaphore = asyncio.Semaphore(GEOCODE_CONCURRENCY)

    empty_trade_result = {"data": [], "failed_districts": [], "skipped_no_coord": 0,
                          "district_count": len(LAWD_CD)}
    empty_permit_result = {"data": [], "failed_districts": [], "skipped_no_coord": 0,
                           "district_count": len(SEOUL_DISTRICTS)}
    circuit_error = None
    try:
        async with aiohttp.ClientSession(timeout=timeout) as session:
            trade_result, permit_result = await asyncio.gather(
                crawl_trades(session, page_semaphore, geocode_semaphore, cache, trade_stats),
                crawl_permits(session, geocode_semaphore, cache, permit_stats, window_cache),
            )
    except CircuitBreakerOpen as e:
        # 네트워크가 통째로 막혔다: 남은 요청을 계속 돌리지 않고 바로 끝낸다(예전엔 4시간 45분).
        circuit_error = str(e)
        print(f"[치명] {circuit_error}")
        trade_result, permit_result = empty_trade_result, empty_permit_result

    print(f"실거래 완료: API 호출 {trade_stats['api_call']}회, 캐시 사용 {trade_stats['cache_hit']}회")
    print(f"허가 완료: API 호출 {permit_stats['api_call']}회, 캐시 사용 {permit_stats['cache_hit']}회")

    permit_safe_days = compute_permit_safe_days(window_cache)
    print(f"허가 구별 공통 안전 조회기간: {permit_safe_days}일")

    attempt_at = _now_kst_text()
    trade_status = "failed" if circuit_error else classify_collection_status(trade_result)
    permit_status = "failed" if circuit_error else classify_collection_status(permit_result)

    # 부분 실패로 데이터가 크게 줄었으면 정상 데이터를 축소본으로 덮어쓰지 않는다.
    existing_trade_count = len(_load_existing_output(TRADE_DATA_FILE_PATH).get("data") or [])
    abort_trade_save = False
    if not circuit_error and should_abort_save(len(trade_result["data"]), existing_trade_count):
        abort_trade_save = True
        print(f"[치명] 이번 실거래 {len(trade_result['data'])}건은 기존 {existing_trade_count}건의 "
              f"{int(MIN_ACCEPTABLE_COLLECT_RATIO * 100)}%에 못 미칩니다. 저장을 중단합니다.")
        trade_result = empty_trade_result
        trade_status = "failed"

    # 실패/부분 실패한 구는 이전 파일의 데이터를 유지한 채 성공한 구만 새 결과로 교체하고,
    # 이번 실행의 상태를 메타로 남겨 프론트가 '수집 실패·지연'을 표시할 수 있게 한다.
    save_data(TRADE_DATA_FILE_PATH, trade_result["data"], extra={
        "covered_from": trade_result.get("covered_from") or existing_covered_from(TRADE_DATA_FILE_PATH),
        "cancelled_deals": trade_result.get("cancelled_deals", 0),
        "unique_keys": trade_result.get("unique_keys"),
        "duplicate_rows": trade_result.get("duplicate_rows", 0),
    }, meta={
        "status": trade_status,
        "failed_districts": trade_result["failed_districts"],
        "failed_sgg_cds": [d["code"] for d in trade_result["failed_districts"]],
        "district_count": trade_result["district_count"],
        "ok_district_count": trade_result["district_count"] - len(trade_result["failed_districts"]),
        "skipped_no_coord": trade_result["skipped_no_coord"],
        "last_attempt_at": attempt_at,
        "dedupe_fields": TRADE_DEDUPE_FIELDS,
        "keep_days": MERGE_KEEP_DAYS,
    })
    save_data(PERMIT_DATA_FILE_PATH, permit_result["data"], extra={
        "safe_days": permit_safe_days,
        "unique_keys": permit_result.get("unique_keys"),
        "duplicate_rows": permit_result.get("duplicate_rows", 0),
    }, meta={
        "status": permit_status,
        "failed_districts": permit_result["failed_districts"],
        "failed_sgg_cds": [d["code"] for d in permit_result["failed_districts"]],
        "district_count": permit_result["district_count"],
        "ok_district_count": permit_result["district_count"] - len(permit_result["failed_districts"]),
        "skipped_no_coord": permit_result["skipped_no_coord"],
        "last_attempt_at": attempt_at,
        "dedupe_fields": PERMIT_DEDUPE_FIELDS,
        "keep_days": MERGE_KEEP_DAYS,
    })
    save_json_cache(CACHE_FILE_PATH, cache)
    save_json_cache(PERMIT_WINDOW_CACHE_PATH, window_cache)

    summary = [
        f"### 얼마집 수집 결과 ({attempt_at} KST)",
        f"- 실거래 상태: **{trade_status}** · {collection_summary(trade_result, '실거래')}",
        f"- 허가 상태: **{permit_status}** · {collection_summary(permit_result, '허가')}",
        f"- 허가 공통 조회가능기간: {permit_safe_days}일",
        f"- 수집 계약월: {', '.join(target_deal_months(date.today()))} (covered_from {trade_result.get('covered_from') or '-'})",
    ]
    if circuit_error:
        summary.append(f"- **중단**: {circuit_error}")
    if abort_trade_save:
        summary.append("- **저장 중단**: 실거래 수집량이 기존 데이터의 80% 미만")
    print("\n".join(summary))
    write_github_step_summary(summary)

    # 수집을 중단해야 하는 상황은 워크플로를 빨간불로 끝낸다(그래야 대응을 한다).
    # 단 "전면 0건"만인 경우는 상태 메타를 저장소에 올려야 화면에 흔적이 남으므로
    # 기본값은 0이고, 파이프라인에서 막아야 하는 환경에서는 HOWMUCH_STRICT_EXIT=1을 쓴다.
    if circuit_error or abort_trade_save:
        sys.exit(1)
    if trade_status == "failed" or permit_status == "failed":
        print("[치명] 수집이 전면 실패했습니다. 기존 데이터를 유지하고 상태 메타만 기록했습니다.")
        print("[치명] 화면에는 '수집 실패' 배지가 표시됩니다.")
        if os.getenv("HOWMUCH_STRICT_EXIT") == "1" or os.getenv("APT_PIN_STRICT_EXIT") == "1":
            sys.exit(1)


if __name__ == "__main__":
    if sys.platform == "win32":
        asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())
    asyncio.run(main())
