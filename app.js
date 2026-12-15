const map = L.map('map', {
    zoomControl: false,
    attributionControl: false
}).setView([37.5665, 126.9780], 11);

// CARTO 무료 베이스맵(basemaps.cartocdn.com)이 이제 API 키를 요구해 "api key required"로
// 타일이 안 뜨는 문제 → 키가 필요 없는 OpenStreetMap 기본 타일로 교체.
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
}).addTo(map);

L.control.attribution({ position: 'bottomright', prefix: false }).addTo(map);

const gpsLayer = L.layerGroup().addTo(map);

function keyOf(lat, lng) {
    return `${parseFloat(lat).toFixed(6)}|${parseFloat(lng).toFixed(6)}`;
}

// 줌 12 미만: 시군구 색칠 지도(서울+경기도 전부) / 12~15: 지역 단위 색칠 지도(서울은 동,
// 경기도는 동 경계 데이터가 없어 시군구를 계속 유지) / 15 이상: 서울·경기도 동일하게 개별 마커·클러스터.
// 마커 등장 줌을 두 지역 다 똑같이 맞춰서, 어느 지역이든 같은 축척에서 같은 종류의 화면이 보이게 한다.
const SIGUNGU_MAX_ZOOM = 12;
const MARKER_MIN_ZOOM = 15;
const DONG_COUNT_MIN_ZOOM = 14;
// 팝업이 상단 고정 바(모드 토글 + 기간 필터)에 가려져 닫기(×)를 누를 수 없던 문제를 막기 위한
// 상단 여백. 고정 바 높이는 화면마다 달라서 popupTopPadding()에서 실제 위치로 계산한다.
const POPUP_TOP_GAP = 8;
// 안내 토스트는 문장을 읽고 버튼을 누를 시간이 필요해서 10초 두고, 마우스를 올리면 사라지지 않는다.
const TOAST_DURATION_MS = 10000;
// 기본 화면(줌 11)보다 더 축소하면 라벨이 겹치기 시작하므로 단계적으로 정보를 줄인다:
// 건수부터 숨기고, 더 축소하면 이름도 숨겨서 색상만 남긴다.
const SIGUNGU_COUNT_MIN_ZOOM = 10;
const SIGUNGU_NAME_MIN_ZOOM = 8;
// 코로플레스 색은 지형이 잘 보이도록 이전보다 더 투명하게 하되, 완전 0은 클릭 히트테스트가
// 안 먹는 브라우저가 있어 최소값을 남겨둔다.
const CHORO_BASE_FILL_OPACITY = 0.42;
const CHORO_MIN_FILL_OPACITY = 0.04;
let sigunguChoroLayer = null;
let dongChoroLayer = null;
// LAWD 코드(sggCd) -> 시군구 표시 이름. sigungu.geojson 로드 시 채워지며 실거래/허가 둘 다 공유한다.
let LAWD_TO_SIGUNGU = {};

function sigunguKeyOf(item) {
    return LAWD_TO_SIGUNGU[item.sggCd] || '기타';
}

function choroColorScale(count, breaks) {
    if (count <= 0) return '#dfe6e9';
    if (count >= breaks[1]) return '#e74c3c';
    if (count >= breaks[0]) return '#f1c40f';
    return '#3498db';
}

function computeStatsBy(aggregated, keyFn) {
    const stats = {};
    aggregated.forEach(item => {
        const key = keyFn(item);
        stats[key] = (stats[key] || 0) + item.count;
    });
    return stats;
}

function computeSigunguStats(aggregated) {
    return computeStatsBy(aggregated, sigunguKeyOf);
}

function computeDongStats(aggregated) {
    return computeStatsBy(aggregated, item => {
        if (!item.sggCd || !item.sggCd.startsWith('11')) return '기타'; // 경기도는 동 경계 데이터 없음
        const parts = item.address ? item.address.split(' ') : [];
        // "서울특별시 종로구 무악동 82" -> parts[1]=종로구, parts[2]=무악동
        return parts.length >= 3 ? `${parts[1]} ${parts[2]}` : '기타';
    });
}

function createChoroLayer(geojson, getKey, getLabel, extraTooltipClass, zoomToMarkersOnClick) {
    const tooltipClass = extraTooltipClass ? `gu-tooltip ${extraTooltipClass}` : 'gu-tooltip';
    const group = L.geoJSON(geojson, {
        style: () => ({ color: '#fff', weight: 2, fillColor: '#dfe6e9', fillOpacity: 0.35 }),
        onEachFeature: (feature, layer) => {
            layer._statKey = getKey(feature);
            layer._labelName = getLabel(feature);
            layer.bindTooltip(
                `<span class="gu-name">${layer._labelName}</span><span class="gu-count">-<span class="gu-unit">건</span></span>`,
                { permanent: true, direction: 'center', className: tooltipClass, interactive: false }
            );
            layer.on('click', () => {
                const bounds = layer.getBounds();
                if (zoomToMarkersOnClick) {
                    // flyToBounds만 쓰면 면적이 큰 동은 오히려 축소되기도 해서, 마커가 보이는
                    // 줌보다 낮아지지 않게 최소값을 못박는다(작은 동은 더 확대해도 됨).
                    const fitZoom = map.getBoundsZoom(bounds, false);
                    map.flyTo(bounds.getCenter(), Math.max(fitZoom, MARKER_MIN_ZOOM));
                } else {
                    map.flyToBounds(bounds, { padding: [20, 20] });
                }
            });
            layer.on('mouseover', () => layer.setStyle({ weight: 3 }));
            layer.on('mouseout', () => layer.setStyle({ weight: 2 }));
        }
    });
    // hideEmpty로 개별 폴리곤을 껐다 켰다 하면 eachLayer로는 더 이상 안 잡히므로 따로 보관해둔다.
    // bounds도 뷰포트 판정마다 다시 계산하지 않게 한 번만 구해서 캐싱해둔다(도형은 안 바뀌므로).
    group._allLayers = [];
    group.eachLayer(featureLayer => {
        featureLayer._cachedBounds = featureLayer.getBounds();
        group._allLayers.push(featureLayer);
    });
    return group;
}

async function loadSigunguBoundaries() {
    const res = await fetch('./data/sigungu.geojson');
    const geojson = await res.json();
    geojson.features.forEach(f => {
        (f.properties.codes || []).forEach(code => { LAWD_TO_SIGUNGU[code] = f.properties.name; });
    });
    sigunguChoroLayer = createChoroLayer(geojson, f => f.properties.name, f => f.properties.name, 'sigungu-tooltip');
}

async function loadDongBoundaries() {
    const res = await fetch('./data/seoul_dong.geojson');
    const geojson = await res.json();
    dongChoroLayer = createChoroLayer(
        geojson,
        f => `${f.properties.gu} ${f.properties.EMD_KOR_NM}`,
        f => f.properties.EMD_KOR_NM,
        'dong-tooltip',
        true
    );
}

function updateChoropleth(layer, stats) {
    if (!layer) return;
    const values = Object.values(stats).filter(v => v > 0).sort((a, b) => a - b);
    const breaks = values.length
        ? [values[Math.floor(values.length / 3)], values[Math.floor(values.length * 2 / 3)] || values[values.length - 1]]
        : [1, 1];

    layer._allLayers.forEach(featureLayer => {
        const count = stats[featureLayer._statKey] || 0;
        if (!layer.hasLayer(featureLayer)) layer.addLayer(featureLayer);

        // 0건인 지역은 색 없이 경계선만 보여준다(마커 단계에서 테두리만 남길 때도 이 값을 씀).
        featureLayer._choroFillOpacity = count > 0 ? CHORO_BASE_FILL_OPACITY : CHORO_MIN_FILL_OPACITY;
        featureLayer.setStyle({ fillColor: choroColorScale(count, breaks), fillOpacity: featureLayer._choroFillOpacity });
        featureLayer.setTooltipContent(
            `<span class="gu-name">${featureLayer._labelName}</span><span class="gu-count">${count}<span class="gu-unit">건</span></span>`
        );
        // 동은 개수가 많아 0건까지 이름표를 다 띄우면 서로 겹치므로, 0건이면 라벨만 숨긴다(경계선은 유지).
        const tooltip = featureLayer.getTooltip();
        if (tooltip) tooltip.setOpacity(count > 0 ? 1 : 0);
    });
}

function updateChoropleths() {
    updateChoropleth(sigunguChoroLayer, computeSigunguStats(aggregatedCurrentData));
    updateChoropleth(dongChoroLayer, computeDongStats(aggregatedCurrentData));
}

function toggleMapLayer(layer, shouldShow) {
    if (!layer) return;
    const isShown = map.hasLayer(layer);
    if (shouldShow && !isShown) map.addLayer(layer);
    if (!shouldShow && isShown) map.removeLayer(layer);
}

function toggleFeatureLayer(featureLayer, group, shouldShow) {
    const isShown = group.hasLayer(featureLayer);
    if (shouldShow && !isShown) group.addLayer(featureLayer);
    if (!shouldShow && isShown) group.removeLayer(featureLayer);
}

// 마커 단계(줌 >= MARKER_MIN_ZOOM)에서도 색칠은 빼고 구/동 경계선만 남겨서 보여준다.
// 줌 SIGUNGU_MAX_ZOOM ~ MARKER_MIN_ZOOM 구간에서 색을 한 번에 빼지 않고 점점 옅어지게 한다
// (기본 화면에서 마커 화면으로 넘어갈 때 갑자기 훅 사라지면 부자연스러워서).
function choroFadeFactor(zoom) {
    if (zoom <= SIGUNGU_MAX_ZOOM) return 1;
    if (zoom >= MARKER_MIN_ZOOM) return 0;
    return 1 - (zoom - SIGUNGU_MAX_ZOOM) / (MARKER_MIN_ZOOM - SIGUNGU_MAX_ZOOM);
}

function applyChoroFeatureStyle(featureLayer, zoom) {
    const base = featureLayer._choroFillOpacity ?? CHORO_MIN_FILL_OPACITY;
    const factor = choroFadeFactor(zoom);
    const isMarkerTier = zoom >= MARKER_MIN_ZOOM;
    featureLayer.setStyle({
        fillOpacity: Math.max(CHORO_MIN_FILL_OPACITY, CHORO_MIN_FILL_OPACITY + (base - CHORO_MIN_FILL_OPACITY) * factor),
        color: isMarkerTier ? '#95a5a6' : '#fff',
        weight: isMarkerTier ? 2.5 : 2,
    });
}

// 화면에 다 안 보이는 폴리곤까지 전부 그리면 모바일에서 부담이 커서, 현재 보이는 영역 +
// 여유 영역(화면 크기의 50%)에 걸치는 폴리곤만 실제로 지도에 올린다. 팬/줌이 끝날 때마다
// 다시 계산해서, 화면 경계에 걸쳐 있는 지역은 항상 포함되게 한다.
const VIEWPORT_BUFFER_RATIO = 0.5;

function getBufferedViewBounds() {
    return map.getBounds().pad(VIEWPORT_BUFFER_RATIO);
}

function updateZoomLayers() {
    const zoom = map.getZoom();
    const isMarkerTier = zoom >= MARKER_MIN_ZOOM;
    const viewBounds = getBufferedViewBounds();

    // 시군구 코로플레스: 서울은 줌 12부터 동 코로플레스로 넘어가며 숨고, 경기도는 동 경계
    // 데이터가 없어 계속 표시하되(마커 단계부터는 테두리만) - 같은 줌에서 지역별로 다르게
    // 보이지 않도록 한다. 뷰포트 밖 폴리곤은 조건을 만족해도 지도에 올리지 않는다.
    if (sigunguChoroLayer) {
        sigunguChoroLayer._allLayers.forEach(featureLayer => {
            const isSeoul = featureLayer.feature.properties.sido === '서울특별시';
            const zoomShouldShow = isSeoul ? zoom < SIGUNGU_MAX_ZOOM : true;
            const shouldShow = zoomShouldShow && viewBounds.intersects(featureLayer._cachedBounds);
            toggleFeatureLayer(featureLayer, sigunguChoroLayer, shouldShow);
            if (shouldShow) applyChoroFeatureStyle(featureLayer, zoom);
        });
        toggleMapLayer(sigunguChoroLayer, true);
    }

    toggleMapLayer(dongChoroLayer, zoom >= SIGUNGU_MAX_ZOOM);
    if (dongChoroLayer && zoom >= SIGUNGU_MAX_ZOOM) {
        dongChoroLayer._allLayers.forEach(featureLayer => {
            const shouldShow = viewBounds.intersects(featureLayer._cachedBounds);
            toggleFeatureLayer(featureLayer, dongChoroLayer, shouldShow);
            if (shouldShow) applyChoroFeatureStyle(featureLayer, zoom);
        });
    }

    map.getContainer().classList.toggle('map-hide-dong-count', zoom < DONG_COUNT_MIN_ZOOM);
    map.getContainer().classList.toggle('map-hide-sigungu-count', zoom < SIGUNGU_COUNT_MIN_ZOOM);
    map.getContainer().classList.toggle('map-hide-sigungu-name', zoom < SIGUNGU_NAME_MIN_ZOOM);
    map.getContainer().classList.toggle('map-outline-mode', isMarkerTier);

    // 서울·경기도 둘 다 같은 줌부터 개별 마커/클러스터로 전환한다
    Object.values(guClusterLayers).forEach(layer => {
        toggleMapLayer(layer, isMarkerTier);
    });

    // 마커는 좌표 집계(줌 11~14) 단계에서는 만들지 않고, 개별 핀이 실제로 보이는 이 단계에서
    // 화면에 걸치는 것만 만든다(초기에 6,000개 넘는 마커 DOM/SVG를 미리 만들지 않기 위해).
    if (isMarkerTier) syncMarkersInView();
}

// moveend는 팬/줌 등 지도 뷰가 바뀌는 모든 경우 끝에 한 번 발생한다(zoomend의 상위 이벤트라
// zoomend까지 같이 걸면 줌 할 때마다 두 번 실행된다).
map.on('moveend', updateZoomLayers);

let guClusterLayers = {};

function createClusterGroup() {
    return L.markerClusterGroup({
        chunkedLoading: true,
        // 핀끼리 실제로 겹칠 정도로 가까울 때만 뭉치도록 더 줄였다(30px도 여전히 너무 멀리서
        // 뭉쳐 보인다는 피드백 반영, 핀 폭 32px의 절반 수준).
        maxClusterRadius: 15,
        disableClusteringAtZoom: 18,
        iconCreateFunction: function(cluster) {
            const children = cluster.getAllChildMarkers();
            let total = 0;
            children.forEach(marker => {
                total += (marker.options.count || 0);
            });

            let c = 'custom-cluster-icon';
            let size = 40;
            if (total >= 50) { c += ' large'; size = 60; }
            else if (total >= 10) { c += ' medium'; size = 50; }

            return new L.DivIcon({
                html: `<div>${total}</div>`,
                className: c,
                iconSize: [size, size]
            });
        }
    });
}

// -------------------- 실거래가 / 토지거래허가 두 데이터셋 -------------------- //
let currentMode = 'trade'; // 'trade' | 'permit' - 어떤 데이터셋을 지도에 그릴지
let currentPeriod = '60';
// 금액 범위 필터(억원). null이면 제한 없음.
// 국토부 실거래 금액(dealAmount)은 만원 단위 문자열("90,000")이라 억으로 바꿔 비교한다.
// 토지거래허가 데이터에는 금액 정보가 없어 금액 필터를 적용하지 않는다.
let priceMin = null;
let priceMax = null;

let allTradeData = [];
let allPermitData = [];
let tradeLastUpdated = new Date();
let permitLastUpdated = new Date();
let tradeLastUpdatedText = '';
let permitLastUpdatedText = '';
// 수집 상태 메타(main.py가 trades.json/permits.json에 함께 저장).
// status('ok'|'partial'|'failed'), failed_districts, last_success_at, last_attempt_at,
// latest_deal_date, skipped_no_coord 같은 값이 들어있고, 예전 파일에는 없을 수 있다.
let tradeMeta = {};
let permitMeta = {};
// 허가는 구별로 실제 조회 가능한 최대 기간이 다를 수 있어(날짜마다도 바뀜), 코로플레스로
// 지역을 공정하게 비교하려면 모든 구가 공통으로 보장하는 기간까지만 써야 한다. main.py가
// 매 실행마다 계산해서 permits.json에 같이 저장해준다.
let permitSafeDays = null;

let aggregatedTradeData = [];
let aggregatedPermitData = [];
let tradeByKey = {};   // 팝업에서 실거래/허가를 함께 보여주기 위한 좌표 -> 집계 레코드
let permitByKey = {};
let aggregatedCurrentData = []; // 현재 모드의 aggregatedTradeData/aggregatedPermitData

let globalMarkers = {};

let currentRankLimit = 10;
let currentTab = 'overall';
let selectedDistrict = null;

// 서울/카카오 API에서 오는 값을 그대로 innerHTML에 넣으면 XSS 위험이 있어 이스케이프한다
function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str ?? '';
    return div.innerHTML;
}

function buildDisplayName(item) {
    if (!item.aptNm) return item.place_name || '';
    const apt = item.aptNm.replace('아파트', '');
    const place = (item.place_name || '').replace('아파트', '');
    return apt === place ? item.aptNm : `${item.aptNm}(${item.place_name})`;
}

function activeAggregatedData() {
    return currentMode === 'trade' ? aggregatedTradeData : aggregatedPermitData;
}

async function loadDataset(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url} 데이터 파일을 찾을 수 없습니다.`);
    const json = await res.json();
    const rawData = (json.data || []).map(item => ({ ...item, dateObj: parseDateString(item.date) }));
    return {
        rawData,
        lastUpdated: json.last_updated ? new Date(json.last_updated.replace(' ', 'T') + '+09:00') : new Date(),
        lastUpdatedText: json.last_updated || '',
        safeDays: typeof json.safe_days === 'number' ? json.safe_days : null,
        meta: {
            status: json.status || null,
            failedDistricts: Array.isArray(json.failed_districts) ? json.failed_districts : [],
            lastSuccessText: json.last_success_at || '',
            lastAttemptText: json.last_attempt_at || '',
            latestDate: json.latest_deal_date || '',
            skippedNoCoord: typeof json.skipped_no_coord === 'number' ? json.skipped_no_coord : null,
        },
    };
}

// 선택한 기간이 허가 데이터의 구별 공통 보장 기간(permitSafeDays)보다 길면 그 기간으로
// 줄인다 - 안 그러면 조회기간이 짧게 잡힌 구가 실제보다 활동이 적은 것처럼 보여서
// 코로플레스 지역 비교가 불공정해진다.
function effectivePermitPeriod(period) {
    if (period === 'all' || permitSafeDays == null) return period;
    return String(Math.min(parseInt(period), permitSafeDays));
}

// '2026-12-13 21:17:12' -> '12/13 21:17'
function shortDateTime(text) {
    if (!text || text.length < 16) return text || '';
    return `${text.slice(5, 7)}/${text.slice(8, 10)} ${text.slice(11, 16)}`;
}

function kstTextToDate(text) {
    if (!text) return null;
    const d = new Date(String(text).replace(' ', 'T') + '+09:00');
    return isNaN(d.getTime()) ? null : d;
}

function hoursSinceText(text) {
    const d = kstTextToDate(text);
    if (!d) return null;
    return Math.max(0, Math.floor((Date.now() - d.getTime()) / 3600000));
}

function daysSinceDateString(dateStr) {
    const d = parseDateString(dateStr);
    if (!d) return null;
    return Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000));
}

// #last-updated 배지: 마지막 갱신 시각만 보이면 수집이 실패해 2일 전 데이터가 최신인 것처럼
// 보인다. 수집 상태(ok/partial/failed)와 마지막 성공 시각, 최신 계약일을 함께 보여준다.
function buildLastUpdatedStatus(meta, updatedText) {
    const status = meta.status;
    const latestDays = meta.latestDate ? daysSinceDateString(meta.latestDate) : null;
    const latestNote = meta.latestDate ? `최신 계약 ${formatDate(meta.latestDate)}` : '';

    if (status === 'failed') {
        const attempt = meta.lastAttemptText ? `${shortDateTime(meta.lastAttemptText)} 시도` : '이번 수집';
        const success = meta.lastSuccessText || updatedText;
        return {
            tone: 'failed',
            sub: success ? `마지막 성공 ${shortDateTime(success)}` : '이전 데이터 표시 중',
            mainSuffix: ` · ${attempt}`,
        };
    }
    if (status === 'partial') {
        const failed = meta.failedDistricts || [];
        return {
            tone: 'warn',
            sub: [`일부 지역 수집 실패${failed.length ? ` (${failed.length}개 구)` : ''}`,
                latestNote].filter(Boolean).join(' · '),
        };
    }

    // 정상이어도 하루 넘게 새 수집이 없었거나(수집이 돌지 않은 날) 최신 계약일이 너무 뒤면 알린다.
    const attemptHours = hoursSinceText(meta.lastAttemptText || updatedText);
    if (attemptHours != null && attemptHours >= 30) {
        const days = Math.floor(attemptHours / 24);
        return { tone: 'warn', sub: `${days > 0 ? days + '일 넘게 ' : ''}새 수집 없음${latestNote ? ' · ' + latestNote : ''}` };
    }
    if (latestDays != null && latestDays > 10) {
        return { tone: 'warn', sub: `${latestNote} · ${latestDays}일 전` };
    }
    return { tone: '', sub: latestNote };
}

function updateLastUpdatedLabel() {
    const el = document.getElementById('last-updated');
    const isTrade = currentMode === 'trade';
    const meta = (isTrade ? tradeMeta : permitMeta) || {};
    const updatedText = isTrade ? tradeLastUpdatedText : permitLastUpdatedText;
    const label = isTrade ? '실거래가' : '허가정보';

    let main = updatedText ? `${label} 업데이트: ${updatedText}` : '';
    let detail = { tone: '', sub: '' };

    if (updatedText || meta.status) {
        detail = buildLastUpdatedStatus(meta, updatedText);
        if (meta.status === 'failed') {
            main = `${label} 수집 실패${detail.mainSuffix || ''}`;
        }
    }

    // 허가 모드: 지역 공정 비교를 위해 실제 반영 기간을 줄인 경우 알린다.
    if (!isTrade && currentPeriod !== 'all' && permitSafeDays != null && parseInt(currentPeriod) > permitSafeDays) {
        const note = `지역 공정 비교를 위해 최근 ${permitSafeDays}일까지만 반영`;
        detail.sub = detail.sub ? `${detail.sub} · ${note}` : note;
    }

    if (!main) {
        el.style.display = 'none';
        el.innerHTML = '';
        el.className = 'last-updated';
        return;
    }

    el.style.display = '';
    el.className = `last-updated${detail.tone ? ' lu-' + detail.tone : ''}`;
    el.innerHTML = `<span class="lu-main">${escapeHtml(main)}</span>`
        + (detail.sub ? `<span class="lu-sub">${escapeHtml(detail.sub)}</span>` : '');
    const failed = meta.failedDistricts || [];
    if (failed.length) {
        el.title = failed.map(d => `${d.name || d.code}${d.reason ? ' (' + d.reason + ')' : ''}`).join(', ');
    } else {
        el.removeAttribute('title');
    }
}

async function loadAllData() {
    const loadingEl = document.getElementById('loading');
    loadingEl.style.display = 'block';

    try {
        const [trade, permit] = await Promise.all([
            loadDataset('./data/trades.json'),
            loadDataset('./data/permits.json'),
        ]);

        allTradeData = trade.rawData;
        tradeLastUpdated = trade.lastUpdated;
        tradeLastUpdatedText = trade.lastUpdatedText;
        tradeMeta = trade.meta;

        allPermitData = permit.rawData;
        permitLastUpdated = permit.lastUpdated;
        permitLastUpdatedText = permit.lastUpdatedText;
        permitMeta = permit.meta;
        permitSafeDays = permit.safeDays;

        updateLastUpdatedLabel();
        updatePriceTrigger();
        setPeriod('60', document.getElementById('btn60'));

    } catch (err) {
        console.error(err);
        alert('데이터 로드 실패: ' + err.message);
    } finally {
        loadingEl.style.display = 'none';
    }
}

function setMode(mode) {
    if (mode === currentMode) return;
    currentMode = mode;

    document.getElementById('modeTrade').classList.toggle('active', mode === 'trade');
    document.getElementById('modePermit').classList.toggle('active', mode === 'permit');
    selectedDistrict = null;

    updatePriceTrigger();
    refreshAfterFilterChange();

    if (mode === 'permit' && priceFilterActive()) {
        showToast({ message: '토지거래허가 데이터에는 금액 정보가 없어 금액 필터를 적용하지 않습니다.' });
    }
}

function toggleRankingPanel() {
    const panel = document.getElementById('rankingPanel');
    if (panel.style.display === 'flex') {
        panel.style.display = 'none';
    } else {
        toggleSearchMode(false); // 검색 중이었다면 랭킹과 겹치지 않게 닫는다
        closePricePanel();
        panel.style.display = 'flex';
        renderRankingContent();
    }
}

function switchRankingTab(tabName) {
    currentTab = tabName;
    selectedDistrict = null;
    currentRankLimit = 10;

    document.querySelectorAll('.ranking-tab').forEach(el => el.classList.remove('active'));
    if(tabName === 'overall') {
        document.querySelectorAll('.ranking-tab')[0].classList.add('active');
    } else if(tabName === 'district1') {
        document.querySelectorAll('.ranking-tab')[1].classList.add('active');
    } else {
        document.querySelectorAll('.ranking-tab')[2].classList.add('active');
    }
    renderRankingContent();
}

function renderRankingContent() {
    const container = document.getElementById('rankingContent');
    container.innerHTML = '';

    // 필터 조건에 맞는 거래가 하나도 없으면 빈 목록 대신 이유와 푸는 방법을 보여준다.
    if (!aggregatedCurrentData.length) {
        const empty = document.createElement('div');
        empty.className = 'ranking-empty';
        const conditions = [`${escapeHtml(String(currentPeriod))}일`];
        if (currentMode === 'trade' && priceFilterActive()) conditions.push(escapeHtml(priceRangeLabel()));
        empty.innerHTML = `<p>${conditions.join(' · ')} 조건에 거래가 없습니다.</p>`;
        if (currentMode === 'trade' && priceFilterActive()) {
            const btn = document.createElement('button');
            btn.className = 'load-more-btn';
            btn.textContent = '금액 필터 초기화';
            btn.onclick = () => resetPriceFilter();
            empty.appendChild(btn);
        }
        container.appendChild(empty);
        return;
    }

    if (currentTab === 'overall') {
        renderOverallRanking(container);
    } else {
        const sidoPrefix = currentTab === 'district1' ? '11' : '41';
        if (selectedDistrict) {
            renderDistrictDetail(container, selectedDistrict, sidoPrefix);
        } else {
            renderDistrictRanking(sidoPrefix, container);
        }
    }
}

// 코로플레스 단계(마커 클러스터가 지도에서 빠진 상태)에서 검색/랭킹으로 위치 이동을 시도하면
// zoomToShowLayer가 지도에 붙어있지 않은 레이어에는 안 먹혀서 조용히 아무 일도 안 일어난다.
// 그래서 이동 전에 클러스터 레이어를 먼저 지도에 붙여둔다(최종 줌 결과는 zoomend가 다시 정리한다).
function focusMarker(lat, lng) {
    const key = keyOf(lat, lng);
    let entry = globalMarkers[key];
    if (!entry && markerPointsByKey[key]) {
        // 화면 밖이라 아직 만들지 않은 마커는 이 시점에 만든다(검색·순위에서 이동할 때).
        entry = createMarker(markerPointsByKey[key]);
    }

    if (entry) {
        if (!map.hasLayer(entry.clusterGroup)) map.addLayer(entry.clusterGroup);
        entry.clusterGroup.zoomToShowLayer(entry.marker, function() {
            entry.marker.openPopup();
        });
    } else {
        map.flyTo([lat, lng], 17, { duration: 1.5 });
    }
}

function goToMarker(item) {
    focusMarker(item.lat, item.lng);
}

function renderOverallRanking(container) {
    const sortedData = [...aggregatedCurrentData].sort((a, b) => b.count - a.count);
    const ul = document.createElement('ul');
    ul.className = 'rank-list';

    const limit = Math.min(currentRankLimit, sortedData.length);

    for (let i = 0; i < limit; i++) {
        const item = sortedData[i];
        const li = document.createElement('li');
        li.className = 'rank-item';
        li.onclick = () => {
            document.getElementById('rankingPanel').style.display = 'none';
            goToMarker(item);
        };

        const rankClass = (i < 3) ? 'top3' : '';
        li.innerHTML = `
            <span class="rank-num ${rankClass}">${i + 1}</span>
            <div class="rank-info">
                <span class="rank-name">${escapeHtml(buildDisplayName(item))}</span>
                <span class="rank-addr">${escapeHtml(item.address)}</span>
            </div>
            <span class="rank-count">${item.count}건</span>
        `;
        ul.appendChild(li);
    }
    container.appendChild(ul);

    if (sortedData.length > limit) {
        const moreBtn = document.createElement('button');
        moreBtn.className = 'load-more-btn';
        moreBtn.innerText = '더보기 👇';
        moreBtn.onclick = () => {
            currentRankLimit += 10;
            renderRankingContent();
        };
        container.appendChild(moreBtn);
    }
}

function renderDistrictRanking(sidoPrefix, container) {
    const stats = {};
    aggregatedCurrentData.forEach(item => {
        if (!item.sggCd || !item.sggCd.startsWith(sidoPrefix)) return;
        const key = sigunguKeyOf(item);
        stats[key] = (stats[key] || 0) + item.count;
    });

    const sortedKeys = Object.keys(stats).sort((a, b) => stats[b] - stats[a]);

    const ul = document.createElement('ul');
    ul.className = 'rank-list';

    sortedKeys.forEach((name, idx) => {
        const li = document.createElement('li');
        li.className = 'rank-item';
        li.onclick = () => {
            selectedDistrict = name;
            renderRankingContent();
        };

        const rankClass = (idx < 3) ? 'top3' : '';
        li.innerHTML = `
            <span class="rank-num ${rankClass}">${idx + 1}</span>
            <div class="rank-info">
                <span class="rank-name" style="font-size:16px;">${escapeHtml(name)}</span>
            </div>
            <span class="rank-count">${stats[name]}건</span>
            <i class="fa-solid fa-chevron-right" style="margin-left:10px; color:#ccc;"></i>
        `;
        ul.appendChild(li);
    });
    container.appendChild(ul);
}

function renderDistrictDetail(container, districtName, sidoPrefix) {
    const header = document.createElement('div');
    header.className = 'back-btn-area';
    header.innerHTML = `<i class="fa-solid fa-arrow-left" style="margin-right:5px;"></i> ${escapeHtml(districtName)} 전체 목록`;
    header.onclick = () => {
        selectedDistrict = null;
        renderRankingContent();
    };
    container.appendChild(header);

    const districtData = aggregatedCurrentData
        .filter(item => item.sggCd && item.sggCd.startsWith(sidoPrefix) && sigunguKeyOf(item) === districtName)
        .sort((a, b) => b.count - a.count);

    const ul = document.createElement('ul');
    ul.className = 'rank-list';

    districtData.forEach((item, idx) => {
        const li = document.createElement('li');
        li.className = 'rank-item';
        li.onclick = () => {
            document.getElementById('rankingPanel').style.display = 'none';
            goToMarker(item);
        };

        li.innerHTML = `
            <span class="rank-num">${idx + 1}</span>
            <div class="rank-info">
                <span class="rank-name">${escapeHtml(buildDisplayName(item))}</span>
                <span class="rank-addr">${escapeHtml(item.address)}</span>
            </div>
            <span class="rank-count">${item.count}건</span>
        `;
        ul.appendChild(li);
    });
    container.appendChild(ul);
}

function toggleSearchMode(isSearch) {
    const filterGroup = document.getElementById('filterGroup');
    const searchGroup = document.getElementById('searchGroup');
    const searchInput = document.getElementById('searchInput');
    const searchResults = document.getElementById('searchResults');

    if (isSearch) {
        document.getElementById('rankingPanel').style.display = 'none'; // 랭킹과 겹치지 않게 닫는다
        closePricePanel();
        filterGroup.style.display = 'none';
        searchGroup.style.display = 'flex';
        searchInput.focus();
    } else {
        searchGroup.style.display = 'none';
        filterGroup.style.display = 'flex';
        searchResults.style.display = 'none';
        searchInput.value = '';
    }
}

function filterByPeriod(data, referenceDate, period) {
    if (period === 'all') return data;
    const daysLimit = parseInt(period);
    return data.filter(item => {
        if (!item.dateObj) return false;
        const diff = getDaysDiff(referenceDate, item.dateObj);
        return diff >= 0 && diff <= daysLimit;
    });
}

// -------------------- 금액(억원) 범위 필터 -------------------- //
function priceFilterActive() {
    return priceMin != null || priceMax != null;
}

// 실거래 금액("90,000" = 9억)을 억 단위 실수로 바꿔준다. 금액이 없으면 null.
function recordPriceUk(item) {
    if (!item || item.dealAmount == null) return null;
    const num = Number(String(item.dealAmount).replace(/[^0-9.]/g, ''));
    if (!isFinite(num) || num <= 0) return null;
    return num / 10000;   // 만원 → 억
}

function filterByPrice(data) {
    if (!priceFilterActive()) return data;
    return data.filter(item => {
        const uk = recordPriceUk(item);
        if (uk == null) return false;   // 금액을 모르는 건은 금액 조건에서 제외
        if (priceMin != null && uk < priceMin) return false;
        if (priceMax != null && uk > priceMax) return false;
        return true;
    });
}

function formatEok(value) {
    return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function priceRangeLabel() {
    if (!priceFilterActive()) return '';
    if (priceMin != null && priceMax != null) return `${formatEok(priceMin)}~${formatEok(priceMax)}억`;
    if (priceMin != null) return `${formatEok(priceMin)}억 이상`;
    return `${formatEok(priceMax)}억 이하`;
}

function updatePriceInputs() {
    const minEl = document.getElementById('priceMinInput');
    const maxEl = document.getElementById('priceMaxInput');
    if (!minEl || !maxEl) return;
    minEl.value = priceMin == null ? '' : priceMin;
    maxEl.value = priceMax == null ? '' : priceMax;
}

function updatePriceTrigger() {
    const btn = document.getElementById('priceTrigger');
    const label = document.getElementById('priceTriggerLabel');
    if (!btn || !label) return;
    const range = priceRangeLabel();
    label.textContent = range || '금액';
    btn.classList.toggle('active', !!range);
    btn.classList.toggle('not-applicable', currentMode === 'permit');
    btn.title = currentMode === 'permit'
        ? '토지거래허가 데이터에는 금액 정보가 없습니다'
        : (range ? `${range} 거래만 표시 중 · 눌러서 변경` : '금액 범위 설정');
}

function togglePricePanel() {
    const panel = document.getElementById('pricePanel');
    if (!panel) return;
    if (currentMode === 'permit') {
        showToast({ message: '토지거래허가 데이터에는 금액 정보가 없어 금액 필터를 적용할 수 없습니다.' });
        return;
    }
    if (panel.classList.contains('show')) { closePricePanel(); return; }
    toggleSearchMode(false);
    document.getElementById('rankingPanel').style.display = 'none';
    updatePriceInputs();
    panel.classList.add('show');
}

function closePricePanel() {
    const panel = document.getElementById('pricePanel');
    if (panel) panel.classList.remove('show');
}

function setPriceRange(min, max) {
    let lo = (typeof min === 'number' && isFinite(min) && min >= 0) ? min : null;
    let hi = (typeof max === 'number' && isFinite(max) && max > 0) ? max : null;
    if (lo != null && hi != null && lo > hi) { const tmp = lo; lo = hi; hi = tmp; }  // 최소>최대면 바꿔준다
    priceMin = lo;
    priceMax = hi;

    updatePriceInputs();
    updatePriceTrigger();
    closePricePanel();
    refreshAfterFilterChange();
}

function applyPricePreset(min, max) {
    setPriceRange(min, max);
}

function applyPriceFromInputs() {
    const minEl = document.getElementById('priceMinInput');
    const maxEl = document.getElementById('priceMaxInput');
    const min = minEl && minEl.value.trim() !== '' ? parseFloat(minEl.value) : null;
    const max = maxEl && maxEl.value.trim() !== '' ? parseFloat(maxEl.value) : null;
    setPriceRange(min, max);
}

function resetPriceFilter() {
    setPriceRange(null, null);
}

function indexByKey(aggregated) {
    const map = {};
    aggregated.forEach(item => { map[keyOf(item.lat, item.lng)] = item; });
    return map;
}

function recomputeAggregates(period) {
    const tradeRecords = filterByPeriod(allTradeData, tradeLastUpdated, period);
    // 금액 필터는 금액 정보가 있는 실거래에만 적용한다(허가 데이터에는 금액이 없다).
    aggregatedTradeData = aggregateData(filterByPrice(tradeRecords));
    aggregatedPermitData = aggregateData(filterByPeriod(allPermitData, permitLastUpdated, effectivePermitPeriod(period)));
    tradeByKey = indexByKey(aggregatedTradeData);
    permitByKey = indexByKey(aggregatedPermitData);
}

// 기간·금액 필터나 모드가 바뀔 때 지도(클러스터·코로플레스)·랭킹·배지를 한 번에 다시 그린다.
function refreshAfterFilterChange() {
    map.closePopup();   // 열려 있던 팝업 내용은 이전 필터 기준이다
    recomputeAggregates(currentPeriod);
    aggregatedCurrentData = activeAggregatedData();
    renderMarkers(aggregatedCurrentData);
    updateChoropleths();
    updateZoomLayers();
    updateLastUpdatedLabel();

    if (document.getElementById('rankingPanel').style.display === 'flex') {
        currentRankLimit = 10;
        renderRankingContent();
    }
}

function setPeriod(period, btn) {
    if (btn) {
        document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
    }

    currentPeriod = period;
    refreshAfterFilterChange();
}

function aggregateData(points) {
    const mapData = {};

    points.forEach(pt => {
        if (!pt.lat || !pt.lng) return;
        const key = keyOf(pt.lat, pt.lng);

        if (!mapData[key]) {
            mapData[key] = {
                lat: pt.lat, lng: pt.lng,
                address: pt.address, place_name: pt.place_name,
                aptNm: pt.aptNm, sggCd: pt.sggCd,
                count: 0, history: []
            };
        }
        mapData[key].count += 1;
        mapData[key].history.push(pt);
    });

    Object.values(mapData).forEach(item => {
        item.history.sort((a, b) => b.date.localeCompare(a.date));
    });
    return Object.values(mapData);
}

// 모드별로 색 계열을 다르게 줘서(파랑=실거래, 보라=허가) 토글과 시각적으로 이어지게 한다.
const PIN_COLORS = {
    trade: { low: '#4a90d9', mid: '#f5a623', high: '#e8555a' },
    permit: { low: '#8e5cd9', mid: '#f5a623', high: '#e8555a' },
};

function markerLabelText(pt) {
    return pt.aptNm || pt.place_name || '';
}

function buildPinIcon(pt) {
    const tier = pt.count >= 10 ? 'high' : (pt.count >= 3 ? 'mid' : 'low');
    const pinColor = (PIN_COLORS[currentMode] || PIN_COLORS.trade)[tier];
    const label = escapeHtml(markerLabelText(pt));

    return L.divIcon({
        html: `
            ${label ? `<div class="pin-label">${label}</div>` : ''}
            <svg width="32" height="40" viewBox="0 0 32 40">
                <path d="M16 3 L27 14 L27 29 L23 29 L16 38 L9 29 L5 29 L5 14 Z" fill="${pinColor}" stroke="#fff" stroke-width="2"/>
                <line x1="5" y1="14" x2="27" y2="14" stroke="#fff" stroke-width="1.5" opacity="0.85"/>
                <rect x="13" y="24" width="6" height="5" rx="1" fill="#fff" opacity="0.9"/>
                <text x="16" y="22.5" text-anchor="middle" font-size="10" font-weight="800" fill="#fff">${pt.count}</text>
            </svg>
        `,
        className: 'pin-marker',
        iconSize: [32, 40],
        iconAnchor: [16, 38],
        popupAnchor: [0, -36]
    });
}

// 실거래/허가 이력을 종류 구분 없이 계약일(발생일) 내림차순 한 목록으로 합친다.
function buildCombinedHistorySection(trade, permit) {
    const rows = [
        ...(trade ? trade.history.map(h => ({ type: 'trade', date: h.date, h })) : []),
        ...(permit ? permit.history.map(h => ({ type: 'permit', date: h.date, h })) : []),
    ].sort((a, b) => b.date.localeCompare(a.date));

    if (!rows.length) return '';

    const rowsHtml = rows.map(r => {
        if (r.type === 'trade') {
            return `
                <li class="history-item">
                    <span class="history-icon history-icon-trade"><i class="fa-solid fa-won-sign"></i></span>
                    <span class="history-detail">${escapeHtml(r.h.excluUseAr)}㎡ · ${escapeHtml(r.h.floor)}층 · ${formatToUk(r.h.dealAmount)}</span>
                    <span class="history-date">${formatDate(r.date)}</span>
                </li>`;
        }
        return `
            <li class="history-item">
                <span class="history-icon history-icon-permit"><i class="fa-solid fa-stamp"></i></span>
                <span class="history-detail">토지거래허가</span>
                <span class="history-date">${formatDate(r.date)}</span>
            </li>`;
    }).join('');

    const tradeCount = trade ? trade.count : 0;
    const permitCount = permit ? permit.count : 0;
    const totalCount = tradeCount + permitCount;

    return `
        <div class="popup-section">
            <div class="popup-section-title"><i class="fa-solid fa-list"></i> 전체 내역 ${totalCount}건 (실거래 ${tradeCount}건, 토지거래허가 ${permitCount}건)</div>
            <ul class="history-list">${rowsHtml}</ul>
        </div>
    `;
}

// 선택된 기간(60/30/7일) x축 위에 실거래가는 꺾은선, 허가 건수는 막대로 겹쳐 보여준다.
const AREA_LINE_COLORS = ['#2c8ec9', '#e8555a', '#27ae60', '#f5a623', '#8e5cd9', '#16a2b8', '#d35400'];

function groupTradePointsByArea(history) {
    const groups = {};
    history.forEach(h => {
        const d = parseDateString(h.date);
        if (!d) return;
        const area = h.excluUseAr || '기타';
        (groups[area] = groups[area] || []).push({ d, price: dealAmountToUk(h.dealAmount) });
    });
    return Object.keys(groups)
        .sort((a, b) => parseFloat(a) - parseFloat(b))
        .map(area => ({ area, points: groups[area].sort((a, b) => a.d - b.d) }));
}

function buildMonthTicks(startDate, endDate) {
    const ticks = [];
    const cur = new Date(startDate.getFullYear(), startDate.getMonth(), 1);
    while (cur <= endDate) {
        if (cur >= startDate) ticks.push(new Date(cur));
        cur.setMonth(cur.getMonth() + 1);
    }
    return ticks.length ? ticks : [new Date(startDate)];
}

function buildPriceChart(trade, permit) {
    const width = 290, height = 128;
    const padLeft = 24, padRight = 24, padTop = 8, padBottom = 14;
    const chartLeft = padLeft, chartRight = width - padRight;
    const chartTop = padTop, chartBottom = height - padBottom;

    const now = tradeLastUpdatedText ? tradeLastUpdated : permitLastUpdated;
    let startDate;
    if (currentPeriod === 'all') {
        const allDates = [
            ...(trade ? trade.history.map(h => parseDateString(h.date)) : []),
            ...(permit ? permit.history.map(h => parseDateString(h.date)) : []),
        ].filter(Boolean);
        startDate = allDates.length ? new Date(Math.min(...allDates)) : new Date(now.getTime() - 60 * 86400000);
    } else {
        startDate = new Date(now);
        startDate.setDate(startDate.getDate() - parseInt(currentPeriod));
    }

    const span = Math.max(1, now.getTime() - startDate.getTime());
    const xScale = (d) => chartLeft + ((d.getTime() - startDate.getTime()) / span) * (chartRight - chartLeft);

    const areaGroups = trade ? groupTradePointsByArea(trade.history) : [];
    const allTradePoints = areaGroups.flatMap(g => g.points);

    const permitByDay = {};
    (permit ? permit.history : []).forEach(h => {
        if (!parseDateString(h.date)) return;
        permitByDay[h.date] = (permitByDay[h.date] || 0) + 1;
    });
    const permitEntries = Object.entries(permitByDay).map(([dateStr, count]) => ({ d: parseDateString(dateStr), count }));

    if (!allTradePoints.length && !permitEntries.length) return '';

    // 가격은 0원부터가 아니라 이 기간·이 단지의 실제 최저가부터 시작하고, 위아래 다 살짝
    // 여유를 둬서 선이 그래프 꽉 채우듯 위/아래에 딱 붙지 않게 한다.
    const rawMinPrice = allTradePoints.length ? Math.min(...allTradePoints.map(p => p.price)) : 0;
    const rawMaxPrice = allTradePoints.length ? Math.max(...allTradePoints.map(p => p.price)) : 1;
    const priceRange = rawMaxPrice - rawMinPrice;
    const pricePadding = priceRange > 0 ? priceRange * 0.15 : Math.max(rawMaxPrice * 0.1, 0.1);
    const minPrice = Math.max(0, rawMinPrice - pricePadding);
    const maxPrice = rawMaxPrice + pricePadding;
    const priceSpan = Math.max(0.01, maxPrice - minPrice);
    const yPrice = (price) => chartBottom - ((price - minPrice) / priceSpan) * (chartBottom - chartTop);

    // 허가 건수도 실제 최고 건수를 축의 끝에 딱 맞추지 않고 1건 정도 여유를 둔다(막대가 항상
    // 맨 위보다 낮게 그려진다).
    const rawMaxPermitCount = Math.max(0, ...permitEntries.map(p => p.count));
    const maxPermitCount = rawMaxPermitCount + 1;
    const yCount = (count) => chartBottom - (count / maxPermitCount) * (chartBottom - chartTop);
    const barWidth = 5;

    // 가로 기준선 3단: 각 단지/마커의 실제 가격·건수 범위에 맞춰 매번 새로 계산한다(고정 눈금 아님)
    const gridLines = [0, 0.5, 1].map(frac => {
        const y = chartBottom - frac * (chartBottom - chartTop);
        return { y, price: Math.round(minPrice + frac * priceSpan), count: Math.round(frac * maxPermitCount) };
    });
    const gridHtml = gridLines.map(g => `
        <line x1="${chartLeft}" y1="${g.y.toFixed(1)}" x2="${chartRight}" y2="${g.y.toFixed(1)}" stroke="#eee" stroke-width="1" />
        <text x="${chartLeft - 4}" y="${(g.y + 3).toFixed(1)}" text-anchor="end" font-size="8" fill="#999">${g.price}억</text>
        <text x="${chartRight + 4}" y="${(g.y + 3).toFixed(1)}" text-anchor="start" font-size="8" fill="#999">${g.count}건</text>
    `).join('');

    const monthTicks = buildMonthTicks(startDate, now);
    const monthHtml = monthTicks.map(t => `
        <text x="${xScale(t).toFixed(1)}" y="${height - 2}" text-anchor="middle" font-size="8" fill="#999">${t.getMonth() + 1}월</text>
    `).join('');

    const bars = permitEntries.map(p => {
        const x = xScale(p.d);
        const barTop = yCount(p.count);
        return `<rect x="${(x - barWidth / 2).toFixed(1)}" y="${barTop.toFixed(1)}" width="${barWidth}" height="${(chartBottom - barTop).toFixed(1)}" fill="#8e5cd9" opacity="0.4" rx="1.5" />`;
    }).join('');

    const lineGroups = areaGroups.map((group, i) => {
        const color = AREA_LINE_COLORS[i % AREA_LINE_COLORS.length];
        const path = group.points.map((p, j) => `${j === 0 ? 'M' : 'L'} ${xScale(p.d).toFixed(1)} ${yPrice(p.price).toFixed(1)}`).join(' ');
        const dots = group.points.map(p => `<circle cx="${xScale(p.d).toFixed(1)}" cy="${yPrice(p.price).toFixed(1)}" r="2.5" fill="${color}" />`).join('');
        const line = group.points.length > 1 ? `<path d="${path}" fill="none" stroke="${color}" stroke-width="2" />` : '';
        return { color, line, dots };
    });

    const legendItems = [
        ...areaGroups.map((g, i) => `<span><i class="legend-dot" style="background:${AREA_LINE_COLORS[i % AREA_LINE_COLORS.length]}"></i>${escapeHtml(g.area)}㎡</span>`),
        permitEntries.length ? '<span><i class="legend-dot legend-bar"></i>허가 건수</span>' : '',
    ].join('');

    return `
        <div class="popup-section">
            <div class="popup-section-title"><i class="fa-solid fa-chart-line"></i> 기간 내 변동 추이</div>
            <svg class="popup-chart" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
                ${gridHtml}
                ${bars}
                ${lineGroups.map(g => g.line).join('')}
                ${lineGroups.map(g => g.dots).join('')}
                ${monthHtml}
            </svg>
            <div class="popup-chart-legend">${legendItems}</div>
        </div>
    `;
}

// 현재 모드와 상관없이, 같은 좌표에 실거래/허가 데이터가 둘 다 있으면 둘 다 보여준다.
function buildPopupContent(key) {
    const trade = tradeByKey[key];
    const permit = permitByKey[key];
    const titleSource = trade || permit;
    if (!titleSource) return '';

    const sections = [];
    const chart = buildPriceChart(trade, permit);
    if (chart) sections.push(chart);
    const history = buildCombinedHistorySection(trade, permit);
    if (history) sections.push(history);

    // 금액 필터가 걸려 있으면 팝업의 건수·차트·내역이 모두 그 범위 기준임을 알린다.
    const filterNote = (trade && priceFilterActive())
        ? `<div class="popup-filter-note"><i class="fa-solid fa-filter"></i> ${escapeHtml(priceRangeLabel())} 거래만 표시</div>`
        : '';

    return `
        <div class="popup-header">
            <h3>${escapeHtml(buildDisplayName(titleSource))}</h3>
            <p>${escapeHtml(titleSource.address)}</p>
        </div>
        ${filterNote}
        <div class="popup-body">${sections.join('')}</div>
    `;
}

// 마커는 같은 좌표면 재사용하되, 팝업 내용(차트·통합 내역)은 클릭하는 순간에 만든다.
// 예전에는 기간 필터를 바꿀 때마다 6,600개 마커 전부의 팝업 HTML을 다시 만들어
// 전환 한 번에 270ms 넘게 막혔다.
// 마커 자체도 좌표 집계 단계(줌 11~14)에서는 만들지 않고, 개별 핀이 보이는 줌(15+)에서
// 화면에 걸치는 것만 만든다.
let markerPointsByKey = {};

function getClusterGroup(guName) {
    if (!guClusterLayers[guName]) guClusterLayers[guName] = createClusterGroup();
    return guClusterLayers[guName];
}

// 상단 고정 바(.mode-toggle + .top-container) 아래쪽 끝 좌표를 구해, 팝업이 그 밑에서 열리게 한다.
function popupTopPadding() {
    let bottom = 0;
    [document.getElementById('modeToggle'), document.querySelector('.top-container')].forEach(el => {
        if (!el) return;
        const rect = el.getBoundingClientRect();
        if (rect.height > 0 && rect.bottom > bottom) bottom = rect.bottom;
    });
    return Math.round(Math.max(72, bottom + POPUP_TOP_GAP));
}

// -------------------- 안내 토스트 -------------------- //
let toastTimer = null;

function hideToast() {
    const el = document.getElementById('toast');
    if (el) el.classList.remove('show');
    if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
}

function showToast({ message, actionLabel, onAction, actions, duration = TOAST_DURATION_MS }) {
    hideToast();
    let el = document.getElementById('toast');
    if (!el) {
        el = document.createElement('div');
        el.id = 'toast';
        el.className = 'toast';
        // 읽는 동안이나 버튼을 누라는데 사라지지 않게 한다.
        el.addEventListener('mouseenter', () => {
            if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
        });
        el.addEventListener('mouseleave', () => {
            if (!toastTimer && el.classList.contains('show')) toastTimer = setTimeout(hideToast, 2500);
        });
        document.body.appendChild(el);
    }
    el.innerHTML = '';
    const text = document.createElement('span');
    text.className = 'toast-text';
    text.textContent = message;
    el.appendChild(text);

    const buttons = (actions && actions.length)
        ? actions
        : (actionLabel && onAction ? [{ label: actionLabel, onClick: onAction }] : []);
    buttons.forEach(action => {
        const btn = document.createElement('button');
        btn.className = 'toast-action';
        btn.textContent = action.label;
        btn.addEventListener('click', () => { hideToast(); action.onClick(); });
        el.appendChild(btn);
    });

    el.classList.add('show');
    toastTimer = setTimeout(hideToast, duration);
}

// -------------------- 마커 생성 / 팝업 지연 생성 -------------------- //
function preparePopup(marker) {
    if (marker._popupStale) {
        marker.setPopupContent(buildPopupContent(marker._popupKey));
        marker._popupStale = false;
    }
    // Leaflet은 팝업을 열 때 이 값을 읽어 autoPan 범위를 정한다.
    const popup = marker.getPopup();
    if (popup) popup.options.autoPanPaddingTopLeft = L.point(12, popupTopPadding());
}

// autoPanPaddingTopLeft로 대부분 해결되지만, 화면 맨 위 단지의 팝업은 여전히 상단 바에 걸칠 수
// 있어 실제 위치를 한 번 더 확인해 필요하면 지도를 조금 내린다(팝업 닫기(×)가 항상 보이게).
function ensurePopupBelowTopBar(marker) {
    const popup = marker.getPopup();
    if (!popup) return;
    const el = popup.getElement();
    if (!el) return;
    const pad = popupTopPadding();
    const top = el.getBoundingClientRect().top;
    if (top >= pad) return;
    // 지도 내용을 아래로 (pad - top)px 내리면 팝업도 같이 내려간다.
    map.panBy([0, -(pad - top)], { animate: false });
}

function createMarker(pt) {
    const key = keyOf(pt.lat, pt.lng);
    const marker = L.marker([parseFloat(pt.lat), parseFloat(pt.lng)], {
        icon: buildPinIcon(pt),
        count: pt.count,
    });
    marker._popupKey = key;
    marker._popupStale = true;
    marker._iconMode = currentMode;

    // click 핸들러를 bindPopup보다 먼저 걸어야, 팝업이 열리기 전에 내용과 autoPan 여백이 준비된다.
    marker.on('click', () => { preparePopup(marker); });
    marker.bindPopup('', {
        maxWidth: 340,
        maxHeight: 460,
        autoPanPaddingTopLeft: L.point(12, popupTopPadding()),
        autoPanPaddingBottomRight: L.point(12, 16),
    });
    marker.on('popupopen', () => {
        preparePopup(marker);
        ensurePopupBelowTopBar(marker);
    });

    const clusterGroup = getClusterGroup(sigunguKeyOf(pt));
    // 마커 단계에서 새로 만든 구 그룹은 아직 지도에 없을 수 있다(updateZoomLayers가 이미 지나갔을 수 있음).
    if (map.getZoom() >= MARKER_MIN_ZOOM && !map.hasLayer(clusterGroup)) map.addLayer(clusterGroup);
    clusterGroup.addLayer(marker);
    globalMarkers[key] = { marker: marker, clusterGroup: clusterGroup };
    return globalMarkers[key];
}

function syncMarkersInView(changedGroups) {
    const bounds = getBufferedViewBounds();
    Object.keys(markerPointsByKey).forEach(key => {
        if (globalMarkers[key]) return;
        const pt = markerPointsByKey[key];
        if (!bounds.contains(L.latLng(parseFloat(pt.lat), parseFloat(pt.lng)))) return;
        const entry = createMarker(pt);
        if (changedGroups) changedGroups.add(entry.clusterGroup);
    });
}

// 클러스터 말풍선 숫자는 자식 마커가 추가/삭제되거나 count 값이 바뀔 때만 다시 계산된다.
// 바뀐 구 그룹에 refreshClusters()를 반드시 불러야 기간 필터 전환 뒤에도 숫자가 실제와 맞는다.
function refreshClusters(groups) {
    (groups || new Set()).forEach(group => {
        if (group && typeof group.refreshClusters === 'function') group.refreshClusters();
    });
}

// 필터(90/60/30/7일)나 모드 전환 시: 지금 기간에 없는 마커는 지우고, 남은 마커는 건수·색만
// 갱신하고, 새로 보여야 하는 마커는 화면에 걸치는 것만 추가한다.
function renderMarkers(points) {
    const nextPoints = {};
    points.forEach(pt => {
        if (!pt.lat || !pt.lng) return;
        nextPoints[keyOf(pt.lat, pt.lng)] = pt;
    });
    markerPointsByKey = nextPoints;

    const changedGroups = new Set();

    Object.keys(globalMarkers).forEach(key => {
        const entry = globalMarkers[key];
        const pt = nextPoints[key];
        if (!pt) {
            entry.clusterGroup.removeLayer(entry.marker);
            delete globalMarkers[key];
            changedGroups.add(entry.clusterGroup);
            return;
        }
        if (entry.marker.options.count !== pt.count) {
            entry.marker.options.count = pt.count;
            entry.marker.setIcon(buildPinIcon(pt));
            changedGroups.add(entry.clusterGroup);
        }
        if (entry.marker._iconMode !== currentMode) {
            entry.marker.setIcon(buildPinIcon(pt));
            entry.marker._iconMode = currentMode;
            changedGroups.add(entry.clusterGroup);
        }
        // 이미 만들어 둔 팝업 내용은 기간·모드가 바뀌었으니까 다음 열 때 새로 만든다.
        entry.marker._popupStale = true;
    });

    if (map.getZoom() >= MARKER_MIN_ZOOM) syncMarkersInView(changedGroups);
    refreshClusters(changedGroups);
}

function activeRawData() {
    return currentMode === 'trade' ? allTradeData : allPermitData;
}

// -------------------- 초성 검색 -------------------- //
const CHOSUNG_LIST = ['ㄱ','ㄲ','ㄴ','ㄷ','ㄸ','ㄹ','ㅁ','ㅂ','ㅃ','ㅅ','ㅆ','ㅇ','ㅈ','ㅉ','ㅊ','ㅋ','ㅌ','ㅍ','ㅎ'];
const CHOSUNG_SET = new Set(CHOSUNG_LIST);

function toChosung(str) {
    let result = '';
    for (const ch of str) {
        const code = ch.charCodeAt(0) - 0xAC00;
        result += (code >= 0 && code <= 11171) ? CHOSUNG_LIST[Math.floor(code / 588)] : ch;
    }
    return result;
}

function isChosungOnly(str) {
    return str.length > 0 && [...str].every(ch => CHOSUNG_SET.has(ch));
}

const searchInput = document.getElementById('searchInput');
const searchResults = document.getElementById('searchResults');

// 금액 입력창에서 Enter를 누르면 바로 적용
['priceMinInput', 'priceMaxInput'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); applyPriceFromInputs(); }
    });
});

searchInput.addEventListener('input', function(e) {
    const query = e.target.value.trim();
    if (query.length < 2) {
        searchResults.style.display = 'none';
        return;
    }

    const keywords = query.trim().split(/\s+/);

    const rawMatches = activeRawData().filter(d => {
        const address = d.address || '';
        const placeName = d.place_name || '';
        const aptNm = d.aptNm || '';

        return keywords.every(kw => {
            if (isChosungOnly(kw)) {
                return toChosung(address).includes(kw) ||
                       toChosung(placeName).includes(kw) ||
                       toChosung(aptNm).includes(kw);
            }
            const lowerKw = kw.toLowerCase();
            return address.toLowerCase().includes(lowerKw) ||
                   placeName.toLowerCase().includes(lowerKw) ||
                   aptNm.toLowerCase().includes(lowerKw);
        });
    });

    const seenAddresses = new Set();
    const uniqueMatches = [];
    rawMatches.forEach(item => {
        const uniqueKey = item.address;
        if (!seenAddresses.has(uniqueKey)) {
            seenAddresses.add(uniqueKey);
            uniqueMatches.push(item);
        }
    });

    const finalResults = uniqueMatches.slice(0, 15);

    if (finalResults.length > 0) {
        searchResults.innerHTML = '';
        finalResults.forEach(item => {
            const div = document.createElement('div');
            div.className = 'search-item';
            div.innerHTML = `
                <span class="item-name">${escapeHtml(buildDisplayName(item))}</span>
                <span class="item-addr">${escapeHtml(item.address)}</span>
            `;
            div.addEventListener('click', () => moveToPoint(item.lat, item.lng, buildDisplayName(item)));
            searchResults.appendChild(div);
        });
        searchResults.style.display = 'block';
    } else {
        searchResults.style.display = 'none';
    }
});

function moveToPoint(lat, lng, label) {
    const key = keyOf(lat, lng);
    const periodBefore = currentPeriod;
    setPeriod(currentPeriod, document.getElementById(`btn${currentPeriod}`));
    toggleSearchMode(false);

    if (markerPointsByKey[key]) {
        focusMarker(lat, lng);
        return;
    }

    // 현재 기간·금액 필터에 이 단지의 거래가 없으면 예전에는 팝업 없이 빈 지도로 날아가 버렸다.
    // 기간 때문인지 금액 때문인지 구분해 안내하고, 바로 풀 수 있는 방법을 버튼으로 준다.
    const namePart = label ? `${label} · ` : '';
    // 금액 필터는 실거래에만 적용되므로 허가 모드에서는 기간 안내만 한다.
    const priceActive = currentMode === 'trade' && priceFilterActive();
    const range = priceRangeLabel();
    const inPeriod = recordsInPeriodForKey(key);      // 기간만 적용(금액 무관)
    const inRange = filterByPrice(inPeriod);          // 기간 + 금액
    const info = newestDateForKey(key);
    focusMarker(lat, lng);

    if (priceActive && inPeriod.length && !inRange.length) {
        showToast({
            message: `${namePart}${range} 범위 밖 거래만 있습니다 (기간 내 ${inPeriod.length}건${info.dateText ? ' · 최근 ' + info.dateText : ''})`,
            actions: [{ label: '금액 필터 초기화', onClick: () => { resetPriceFilter(); focusMarker(lat, lng); } }],
        });
        return;
    }

    const actions = [];
    if (info.daysAgo != null && info.daysAgo <= 90) {
        actions.push({ label: '90일로 보기', onClick: () => { setPeriod('90', document.getElementById('btn90')); focusMarker(lat, lng); } });
    }
    if (priceActive) {
        actions.push({ label: '금액 필터 초기화', onClick: () => { resetPriceFilter(); focusMarker(lat, lng); } });
    }
    showToast({
        message: `${namePart}선택한 ${periodBefore}일${priceActive ? '·' + range : ''} 조건에 거래가 없습니다`
            + (info.dateText ? ` (마지막 ${info.dateText})` : ''),
        actions,
    });
}

// 검색 결과가 현재 기간에는 없을 때 어느 기간까지 볼 수 있는지 찾는다.
function newestDateForKey(key) {
    const ref = currentMode === 'trade' ? tradeLastUpdated : permitLastUpdated;
    let newest = null;
    activeRawData().forEach(d => {
        if (!d.lat || !d.lng) return;
        if (keyOf(d.lat, d.lng) !== key) return;
        const dd = parseDateString(d.date);
        if (dd && (!newest || dd > newest)) newest = dd;
    });
    if (!newest) return { daysAgo: null, dateText: '' };
    const pad = n => String(n).padStart(2, '0');
    return {
        daysAgo: getDaysDiff(ref, newest),
        dateText: `${newest.getFullYear()}.${pad(newest.getMonth() + 1)}.${pad(newest.getDate())}`,
    };
}

// 현재 기간 필터 안에서 이 좌표의 거래(금액 필터는 적용하지 않음)
function recordsInPeriodForKey(key) {
    const ref = currentMode === 'trade' ? tradeLastUpdated : permitLastUpdated;
    const period = currentMode === 'trade' ? currentPeriod : effectivePermitPeriod(currentPeriod);
    return filterByPeriod(activeRawData(), ref, period)
        .filter(d => d.lat && d.lng && keyOf(d.lat, d.lng) === key);
}

function parseDateString(dateStr) {
    if (!dateStr || dateStr.length !== 8) return null;
    const y = parseInt(dateStr.substring(0, 4));
    const m = parseInt(dateStr.substring(4, 6)) - 1;
    const d = parseInt(dateStr.substring(6, 8));
    return new Date(y, m, d);
}

function getDaysDiff(d1, d2) {
    const t1 = d1.getTime();
    const t2 = d2.getTime();
    return Math.floor((t1 - t2) / (24 * 60 * 60 * 1000));
}

function formatDate(str) {
    if(!str || str.length !== 8) return str;
    return `${str.substring(0,4)}.${str.substring(4,6)}.${str.substring(6,8)}`;
}

function dealAmountToUk(value) {
    const num = Number(value.toString().replace(/,/g, ''));
    return Number((num / 10000).toFixed(2));
}

function formatToUk(value) {
    return dealAmountToUk(value) + '억';
}

function moveToCurrentLocation() {
    // 마커는 줌 15부터 보인다. 예전 maxZoom 14로는 버튼을 눌렀을 때 마커가 하나도 없는
    // 동 색칠 화면에 도착해 "내 주변 단지"가 보이지 않았다.
    map.locate({ setView: true, maxZoom: MARKER_MIN_ZOOM + 1 });
}

map.on('locationfound', e => {
    gpsLayer.clearLayers();
    L.circle(e.latlng, { radius: e.accuracy / 2, color: '#2ecc71', fillColor: '#2ecc71', fillOpacity: 0.1 }).addTo(gpsLayer);
    L.circleMarker(e.latlng, { radius: 8, color: '#fff', fillColor: '#2ecc71', fillOpacity: 1 }).addTo(gpsLayer);
});

// 위치 권한 거부·시간 초과에도 아무 반응이 없던 문제
map.on('locationerror', () => {
    showToast({ message: '현재 위치를 가져오지 못했습니다. 위치 권한을 허용했는지 확인해 주세요.' });
});

async function init() {
    // sggCd -> 시군구 이름 매핑이 준비된 뒤에 데이터를 그려야 마커가 올바른 그룹으로 묶인다
    await Promise.all([loadSigunguBoundaries(), loadDongBoundaries()]);
    await loadAllData();
}

init();
