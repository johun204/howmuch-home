# 얼마집 (howmuch-home)

서울·경기 아파트 **실거래가**와 서울 **토지거래허가** 정보를 카카오맵 위에서 한눈에 보는 지도 서비스입니다.
(이전 이름: 아파트핀 / `apt-pin`)

- 서비스: https://johun204.github.io/apt-pin/ (저장소 이름을 `howmuch-home`으로 바꾸면 같은 주소 규칙으로 `/howmuch-home/`)
- 모든 경로는 상대경로(`./`)라 저장소 이름이 바뀌어도 그대로 동작합니다.

## 주요 기능

- **실거래가 / 토지거래허가 모드**: 실거래는 서울·경기, 허가는 서울 25개 구(경기도는 회색 표시).
- **기간 필터(90/60/30/7일)** 와 **금액 필터(억원 최소~최대)**: 지도·클러스터·순위·상세 카드에 모두 반영.
- **지역 코로플레스**: 줌 레벨에 따라 시군구 → 서울 동 → 개별 단지 핀/클러스터로 자연스럽게 전환.
- **단지 상세 카드**: 기간 내 가격 추이(면적별 꺾은선 + 허가 막대)와 실거래·허가 통합 내역.
- **검색**: 단지명/주소/초성(한 글자 가능) 검색, 관련도 정렬, 기간 내 건수 표시.
- **순위**: 전체·서울·경기도 순위, 구 상세는 20개 단위 더보기.
- **수집 상태 배지**: 수집 실패/부분 실패/지연과 실제 수집 범위(`covered_from`)를 표시.
- **PWA**: 서비스워커로 오프라인에서도 마지막 데이터 표시.

## 지도 엔진: 카카오맵 JS SDK

Leaflet은 전부 제거하고 카카오맵 JS SDK(`libraries=clusterer`) 하나만 씁니다.
카카오 레벨은 **숫자가 작을수록 확대(1~14)** 입니다.

| 레벨 | 화면 |
|---|---|
| 8 이상(기본 8) | 시군구 코로플레스(서울+경기도 경계·건수) |
| 7 이하 | 서울은 동 코로플레스, 경기도는 시군구 유지 |
| 5 이하 | 동 건수 라벨 표시 |
| 4 이하 | 개별 단지 핀 + 클러스터(경계선만 남김) |

- 경계: `kakao.maps.Polygon` (`data/sigungu.geojson`, `data/seoul_dong.geojson`)
- 라벨: `kakao.maps.CustomOverlay`
- 클러스터: `kakao.maps.MarkerClusterer` — `clustered` 이벤트에서 자식 마커의 거래 건수를 합산해 말풍선 숫자를 다시 계산합니다.
- 상세: 지도 위 고정 카드(`#detailCard`)라 상단 필터 바에 가려지지 않고 닫기 버튼이 항상 눌립니다.

## 수집기 (`main.py`)

GitHub Actions(`.github/workflows/dispatch.yml`)가 하루 한 번 국토부 실거래가와 서울시 토지거래허가를 수집해 `data/*.json`을 갱신합니다.

- 수집 계약월: **현재월 포함 4개월** (`target_deal_months`) → 90일 필터를 실제로 채웁니다. 실제 범위는 `covered_from` 메타에 기록.
- 해제 거래(`cdealType == 'O'`) 제외, 제외 건수는 `cancelled_deals` 메타에 기록.
- 고유키 기준 중복 건수를 `unique_keys` / `duplicate_rows` 메타에 기록.
- 서킷브레이커: 연속 타임아웃 20회면 실행 중단(`exit 1`). 재시도 3회, 백오프 최대 8초, 타임아웃 10초.
- 구 단위 병합 저장: 실패한 구는 이전 데이터 유지. 이번 결과가 기존 데이터의 80% 미만이면 저장 중단(`exit 1`).
- JSON 경량화: 공백 없는 JSON, 좌표 6자리, 프론트가 쓰지 않는 필드 제거(13.4MB → 8.6MB).
- 수집 상태(`status`, `failed_districts`, `last_success_at`, `latest_deal_date`)를 파일에 함께 저장해 화면 배지로 노출.

## 로컬 실행

```bash
cd work/apt-pin
python3 -m http.server 8000     # http://localhost:8000
```

카카오맵 JS 키에는 등록된 도메인에서만 동작하므로, 로컬 확인은 `localhost` 등록 여부를 확인하세요.

## 테스트

```bash
python3 -m pytest -q test_main.py      # 수집기 + 프론트 회귀 가드 (90개)
node test_pure.js                      # 프론트 순수 함수 단위 테스트 (23개)
python3 tools/run_pure_tests.py        # node가 없을 때 같은 테스트를 QuickJS로 실행
```

## 파일 구성

| 파일 | 역할 |
|---|---|
| `index.html` | 화면 구조(상단 필터·순위·상세 카드)와 카카오 SDK 로드 |
| `app.js` | 지도·클러스터·코로플레스·검색·순위·상세 카드 |
| `pure.js` | 기간/금액 필터, 집계, 초성 검색 등 순수 함수 (Node에서 테스트) |
| `style.css` | UI 스타일 |
| `sw.js` / `site.webmanifest` | PWA 캐시·설치 정보 |
| `main.py` / `test_main.py` | 실거래·허가 수집기와 테스트 |
| `data/*.json` | 수집 결과(프론트가 직접 읽음) |
