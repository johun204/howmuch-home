/**
 * 얼마집(howmuch-home) — 서울·경기 아파트 실거래가 / 토지거래허가 지도.
 *
 * 지도 엔진: 카카오맵 JS SDK 단일 사용
 *   - 카카오 레벨은 숫자가 작을수록 확대(1~14).
 *   - 레벨 8 이상: 시군구 코로플레스 / 7 이하: 서울은 동 코로플레스 / 4 이하: 개별 핀 + 클러스터
 * 계산은 pure.js(순수 함수)에 있고, 여기서는 지도·DOM·상태만 다룬다.
 */
(function () {
    'use strict';

    const P = window.HowmuchPure;

    // -------------------- 상수 -------------------- //
    const INITIAL_CENTER = { lat: 37.5665, lng: 126.9780 };
    const INITIAL_LEVEL = 8;
    const MARKER_MAX_LEVEL = 4;        // 이 레벨 이하에서 개별 핀/클러스터
    const DONG_MAX_LEVEL = 7;          // 이 레벨 이하에서 서울은 동 경계
    const DONG_NAME_MAX_LEVEL = 6;
    const DONG_COUNT_MAX_LEVEL = 5;
    const SIGUNGU_COUNT_MAX_LEVEL = 9;
    const SIGUNGU_NAME_MAX_LEVEL = 11;
    const VIEWPORT_BUFFER_RATIO = 0.5;
    const TOAST_DURATION_MS = 10000;
    const CHORO_BASE_FILL_OPACITY = 0.34;
    const CHORO_MIN_FILL_OPACITY = 0.045;
    const SEARCH_PAGE = 30;
    const STORAGE_KEY = 'howmuch-home.state.v1';

    const PIN_COLORS = {
        trade: { low: '#4a90d9', mid: '#f5a623', high: '#e8555a' },
        permit: { low: '#8e5cd9', mid: '#f5a623', high: '#e8555a' },
    };
    const AREA_LINE_COLORS = ['#2c8ec9', '#e8555a', '#27ae60', '#f5a623', '#8e5cd9', '#16a2b8', '#d35400'];

    // -------------------- 상태 -------------------- //
    let map = null;
    let currentMode = 'trade';          // 'trade' | 'permit'
    let currentPeriod = '60';
    let priceMin = null;
    let priceMax = null;

    let allTradeData = [];
    let allPermitData = [];
    let tradeInitialized = false;
    let permitInitialized = false;
    let permitLoadPromise = null;

    let tradeLastUpdated = new Date();
    let permitLastUpdated = new Date();
    let tradeLastUpdatedText = '';
    let permitLastUpdatedText = '';
    let tradeMeta = {};
    let permitMeta = {};
    let tradeCoveredFrom = '';
    let permitCoveredFrom = '';
    let permitSafeDays = null;

    let aggregatedTradeData = [];
    let aggregatedPermitData = [];
    let aggregatedCurrentData = [];
    let tradeByKey = {};
    let permitByKey = {};

    let LAWD_TO_SIGUNGU = {};
    let sigunguFeatures = [];
    let dongFeatures = [];
    let geoLoaded = false;

    let clusterer = null;
    let clustererOnMap = false;
    const markerByKey = new Map();
    let markerPointsByKey = {};

    let currentTab = 'overall';
    let currentRankLimit = 10;
    let currentDistrictLimit = 20;
    let selectedDistrict = null;
    let detailKey = null;
    let searchLimit = SEARCH_PAGE;

    // -------------------- 유틸 -------------------- //
    function $(id) { return document.getElementById(id); }

    function escapeHtml(str) {
        const div = document.createElement('div');
        div.textContent = str == null ? '' : String(str);
        return div.innerHTML;
    }

    function escapeXml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
    }

    function latlng(item) {
        return new kakao.maps.LatLng(parseFloat(item.lat), parseFloat(item.lng));
    }

    function setLoading(show, text) {
        const el = $('loading');
        if (!el) return;
        if (text) el.innerHTML = `<span class="spinner" aria-hidden="true"></span> ${escapeHtml(text)}`;
        el.classList.toggle('show', !!show);
    }

    // -------------------- 안내 토스트 -------------------- //
    let toastTimer = null;

    function hideToast() {
        const el = $('toast');
        if (el) {
            el.classList.remove('show');
            el.setAttribute('aria-hidden', 'true');
        }
        if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
    }

    function showToast({ message, actionLabel, onAction, actions, duration = TOAST_DURATION_MS }) {
        hideToast();
        let el = $('toast');
        if (!el) {
            el = document.createElement('div');
            el.id = 'toast';
            el.className = 'toast';
            el.setAttribute('role', 'status');
            // 읽거나 버튼을 누르는 동안 사라지지 않게 한다.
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

        const buttons = (actions && actions.length) ? actions
            : (actionLabel && onAction ? [{ label: actionLabel, onClick: onAction }] : []);
        buttons.forEach(action => {
            const btn = document.createElement('button');
            btn.className = 'toast-action';
            btn.textContent = action.label;
            btn.addEventListener('click', () => { hideToast(); action.onClick(); });
            el.appendChild(btn);
        });

        el.removeAttribute('aria-hidden');
        el.classList.add('show');
        toastTimer = setTimeout(hideToast, duration);
    }

    // -------------------- 뷰포트 계산 -------------------- //
    function padViewBounds() {
        const b = map.getBounds();
        const sw = b.getSouthWest();
        const ne = b.getNorthEast();
        const latPad = (ne.getLat() - sw.getLat()) * VIEWPORT_BUFFER_RATIO;
        const lngPad = (ne.getLng() - sw.getLng()) * VIEWPORT_BUFFER_RATIO;
        return {
            minLat: sw.getLat() - latPad, maxLat: ne.getLat() + latPad,
            minLng: sw.getLng() - lngPad, maxLng: ne.getLng() + lngPad,
        };
    }

    function pointInBounds(pt, view) {
        const lat = parseFloat(pt.lat);
        const lng = parseFloat(pt.lng);
        return lat >= view.minLat && lat <= view.maxLat && lng >= view.minLng && lng <= view.maxLng;
    }

    function boundsIntersect(bounds, view) {
        return !(bounds.maxLat < view.minLat || bounds.minLat > view.maxLat
            || bounds.maxLng < view.minLng || bounds.minLng > view.maxLng);
    }

    function boundsFromRings(rings) {
        let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
        rings.forEach(ring => ring.forEach(([lat, lng]) => {
            if (lat < minLat) minLat = lat;
            if (lat > maxLat) maxLat = lat;
            if (lng < minLng) minLng = lng;
            if (lng > maxLng) maxLng = lng;
        }));
        return { minLat, maxLat, minLng, maxLng };
    }

    function centroidOfLargestRing(rings) {
        let best = rings[0];
        let bestSpan = -1;
        rings.forEach(ring => {
            const b = boundsFromRings([ring]);
            const span = (b.maxLat - b.minLat) * (b.maxLng - b.minLng);
            if (span > bestSpan) { bestSpan = span; best = ring; }
        });
        let lat = 0, lng = 0;
        best.forEach(([la, ln]) => { lat += la; lng += ln; });
        return [lat / best.length, lng / best.length];
    }

    // -------------------- 경계(GeoJSON) 로드 -------------------- //
    function extractRings(geometry) {
        if (!geometry) return [];
        let polygons = [];
        if (geometry.type === 'Polygon') polygons = [geometry.coordinates];
        else if (geometry.type === 'MultiPolygon') polygons = geometry.coordinates;
        const rings = [];
        polygons.forEach(poly => {
            if (!Array.isArray(poly) || !poly.length) return;
            const outer = poly[0];   // 구멍(내부 링)은 무시하고 외곽선만 쓴다
            if (!Array.isArray(outer) || outer.length < 3) return;
            const ring = outer
                .map(p => [Number(p[1]), Number(p[0])])
                .filter(p => isFinite(p[0]) && isFinite(p[1]));
            if (ring.length >= 3) rings.push(ring);
        });
        return rings;
    }

    function buildFeatures(geojson, kind) {
        return (geojson.features || []).map(feature => {
            const props = feature.properties || {};
            const rings = extractRings(feature.geometry);
            if (!rings.length) return null;
            const isSeoul = kind === 'dong' || props.sido === '서울특별시';
            const name = kind === 'dong' ? String(props.EMD_KOR_NM || '') : String(props.name || '');
            const statKey = kind === 'dong' ? `${props.gu} ${props.EMD_KOR_NM}` : name;
            return {
                kind, props, rings, name, statKey, isSeoul,
                bounds: boundsFromRings(rings),
                centroid: centroidOfLargestRing(rings),
                polygons: [], labelEl: null, labelOverlay: null,
                shown: false, currentStyle: null,
            };
        }).filter(Boolean);
    }

    async function loadBoundaries() {
        if (geoLoaded) return;
        const [sigunguRes, dongRes] = await Promise.all([
            fetch('./data/sigungu.geojson'),
            fetch('./data/seoul_dong.geojson'),
        ]);
        if (!sigunguRes.ok) throw new Error(`sigungu.geojson (HTTP ${sigunguRes.status})`);
        if (!dongRes.ok) throw new Error(`seoul_dong.geojson (HTTP ${dongRes.status})`);
        const sigungu = await sigunguRes.json();
        const dong = await dongRes.json();

        sigungu.features.forEach(f => {
            (f.properties.codes || []).forEach(code => { LAWD_TO_SIGUNGU[code] = f.properties.name; });
        });
        sigunguFeatures = buildFeatures(sigungu, 'sigungu');
        dongFeatures = buildFeatures(dong, 'dong');
        geoLoaded = true;
    }

    function ensurePolygons(feature) {
        if (feature.polygons.length) return feature.polygons;
        const zIndex = feature.kind === 'dong' ? 3 : 2;
        feature.polygons = feature.rings.map(ring => {
            const polygon = new kakao.maps.Polygon({
                map: null,
                path: ring.map(([lat, lng]) => new kakao.maps.LatLng(lat, lng)),
                strokeWeight: 2, strokeColor: '#ffffff', strokeOpacity: 0.9, strokeStyle: 'solid',
                fillColor: '#dfe6e9', fillOpacity: CHORO_MIN_FILL_OPACITY, zIndex,
            });
            kakao.maps.event.addListener(polygon, 'mouseover', () => hoverFeature(feature, true));
            kakao.maps.event.addListener(polygon, 'mouseout', () => hoverFeature(feature, false));
            kakao.maps.event.addListener(polygon, 'click', () => zoomToFeature(feature));
            return polygon;
        });
        return feature.polygons;
    }

    function ensureLabel(feature) {
        if (feature.labelOverlay) return feature.labelOverlay;
        const el = document.createElement('div');
        el.className = `area-label ${feature.kind}${feature.isSeoul ? '' : ' gyeonggi'}`;
        el.innerHTML = `<span class="area-name">${escapeHtml(feature.name)}</span>`
            + '<span class="area-count">-</span>';
        feature.labelEl = el;
        feature.labelOverlay = new kakao.maps.CustomOverlay({
            position: new kakao.maps.LatLng(feature.centroid[0], feature.centroid[1]),
            content: el, clickable: false, xAnchor: 0.5, yAnchor: 0.5, zIndex: 5,
        });
        return feature.labelOverlay;
    }

    function hoverFeature(feature, hovered) {
        if (!feature.shown) return;
        const base = feature.currentStyle || {};
        feature.polygons.forEach(polygon => polygon.setOptions(hovered ? {
            strokeWeight: 3,
            strokeColor: '#2c3e50',
            fillOpacity: Math.min(0.65, (base.fillOpacity || CHORO_MIN_FILL_OPACITY) + 0.14),
        } : base));
    }

    function applyFeature(feature, show, style, count, hideLabel) {
        if (show) {
            ensurePolygons(feature).forEach(polygon => {
                polygon.setOptions(style);
                if (polygon.getMap() !== map) polygon.setMap(map);
            });
            const overlay = ensureLabel(feature);
            const countEl = feature.labelEl.querySelector('.area-count');
            if (countEl) countEl.textContent = count > 0 ? `${count}건` : '';
            feature.labelEl.style.opacity = hideLabel ? '0' : '1';
            if (overlay.getMap() !== map) overlay.setMap(map);
        } else {
            feature.polygons.forEach(polygon => polygon.setMap(null));
            if (feature.labelOverlay) feature.labelOverlay.setMap(null);
        }
        feature.shown = show;
        feature.currentStyle = style;
    }

    function zoomToFeature(feature) {
        const b = feature.bounds;
        const bounds = new kakao.maps.LatLngBounds(
            new kakao.maps.LatLng(b.minLat, b.minLng),
            new kakao.maps.LatLng(b.maxLat, b.maxLng));
        map.setBounds(bounds);
        // 동을 눌렀을 때는 개별 핀이 보이는 레벨까지 확대해 준다.
        if (feature.kind === 'dong' && map.getLevel() > MARKER_MAX_LEVEL) {
            map.setLevel(MARKER_MAX_LEVEL);
        }
    }

    // 카카오 레벨은 작을수록 확대다. 멀리서(레벨 큼)는 색을 진하게, 확대할수록 옅게 해서
    // 개별 핀 화면으로 넘어갈 때 색이 갑자기 사라지지 않게 한다.
    function choroFadeFactor(level) {
        if (level >= DONG_MAX_LEVEL) return 1;
        if (level <= MARKER_MAX_LEVEL) return 0;
        return (level - MARKER_MAX_LEVEL) / (DONG_MAX_LEVEL - MARKER_MAX_LEVEL);
    }

    function updateChoropleth() {
        if (!geoLoaded) return;
        const level = map.getLevel();
        const dongTier = level <= DONG_MAX_LEVEL;
        const markerTier = level <= MARKER_MAX_LEVEL;
        const isPermit = currentMode === 'permit';
        const fade = choroFadeFactor(level);
        const view = padViewBounds();

        const statsSgg = P.sigunguStats(aggregatedCurrentData, LAWD_TO_SIGUNGU);
        const statsDong = P.dongStats(aggregatedCurrentData);
        const breaksSgg = P.computeBreaks(Object.values(statsSgg));
        const breaksDong = P.computeBreaks(Object.values(statsDong));

        const opacityFor = (base) => Math.max(
            CHORO_MIN_FILL_OPACITY,
            CHORO_MIN_FILL_OPACITY + (base - CHORO_MIN_FILL_OPACITY) * (markerTier ? 0 : fade));

        sigunguFeatures.forEach(feature => {
            const show = (feature.isSeoul ? !dongTier : true) && boundsIntersect(feature.bounds, view);
            // 허가 데이터는 서울 25개 구만 수집한다: 경기도는 회색으로 두고 숫자를 숨긴다.
            const permitOnlySeoul = isPermit && !feature.isSeoul;
            const count = permitOnlySeoul ? 0 : (statsSgg[feature.statKey] || 0);
            const style = {
                fillColor: permitOnlySeoul ? '#e3e7ea' : P.choroColorScale(count, breaksSgg),
                fillOpacity: opacityFor(permitOnlySeoul ? 0.5 : (count > 0 ? CHORO_BASE_FILL_OPACITY : CHORO_MIN_FILL_OPACITY)),
                strokeColor: markerTier ? '#95a5a6' : '#ffffff',
                strokeWeight: markerTier ? 2.5 : 2,
                strokeOpacity: 0.9,
            };
            applyFeature(feature, show, style, count, permitOnlySeoul || count <= 0);
        });

        dongFeatures.forEach(feature => {
            const show = dongTier && boundsIntersect(feature.bounds, view);
            const count = statsDong[feature.statKey] || 0;
            const style = {
                fillColor: P.choroColorScale(count, breaksDong),
                fillOpacity: opacityFor(count > 0 ? CHORO_BASE_FILL_OPACITY : CHORO_MIN_FILL_OPACITY),
                strokeColor: markerTier ? '#95a5a6' : '#ffffff',
                strokeWeight: markerTier ? 2.5 : 1.5,
                strokeOpacity: 0.9,
            };
            // 동은 개수가 많아 0건까지 라벨을 띄우면 겹친다: 0건은 라벨만 숨긴다.
            applyFeature(feature, show, style, count, count <= 0);
        });
    }

    // -------------------- 마커 / 클러스터 -------------------- //
    const pinImageCache = new Map();

    function markerLabel(pt) {
        const text = P.buildDisplayName(pt);
        return text.length > 16 ? `${text.slice(0, 15)}…` : text;
    }

    function pinImage(pt) {
        const tier = P.pinTier(pt.count);
        const color = (PIN_COLORS[currentMode] || PIN_COLORS.trade)[tier];
        const label = markerLabel(pt);
        const signature = `${color}|${pt.count}|${label}`;
        if (pinImageCache.has(signature)) return pinImageCache.get(signature);

        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="58" viewBox="0 0 120 58">`
            + (label ? `<text x="60" y="12" text-anchor="middle" font-size="11" font-weight="700" fill="#2c3e50" stroke="#ffffff" stroke-width="3" paint-order="stroke" font-family="sans-serif">${escapeXml(label)}</text>` : '')
            + '<g transform="translate(44,16)">'
            + `<path d="M16 3 L27 14 L27 29 L23 29 L16 38 L9 29 L5 29 L5 14 Z" fill="${color}" stroke="#ffffff" stroke-width="2"/>`
            + '<line x1="5" y1="14" x2="27" y2="14" stroke="#ffffff" stroke-width="1.5" opacity="0.85"/>'
            + '<rect x="13" y="24" width="6" height="5" rx="1" fill="#ffffff" opacity="0.9"/>'
            + `<text x="16" y="22.5" text-anchor="middle" font-size="10" font-weight="800" fill="#ffffff" font-family="sans-serif">${escapeXml(String(pt.count))}</text>`
            + '</g></svg>';

        const image = new kakao.maps.MarkerImage(
            `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
            new kakao.maps.Size(120, 58),
            { offset: new kakao.maps.Point(60, 54), alt: label || '단지' }
        );
        pinImageCache.set(signature, image);
        return image;
    }

    function decorateClusters(clusters) {
        (clusters || []).forEach(cluster => {
            const markers = cluster.getMarkers ? (cluster.getMarkers() || []) : [];
            let total = 0;
            for (const marker of markers) total += (marker.__count || 0);
            const shown = total || markers.length;
            const overlay = cluster.getClusterMarker ? cluster.getClusterMarker() : null;
            const el = overlay && overlay.getContent ? overlay.getContent() : null;
            if (!el) return;
            if (el.dataset.total === String(shown)) return;   // 같은 숫자면 다시 그리지 않는다
            el.dataset.total = String(shown);

            // 클러스터 말풍선은 SDK가 만든 오버레이 요소 자체를 원으로 만든다.
            // (별도 div를 absolute로 얹으면 기준 요소가 없어 위치가 어긋난다)
            const tier = P.clusterTier(shown);
            const size = tier === 'large' ? 62 : (tier === 'medium' ? 52 : 40);
            const style = el.style;
            style.width = `${size}px`;
            style.height = `${size}px`;
            style.boxSizing = 'border-box';
            style.borderRadius = '50%';
            style.border = '2px solid #ffffff';
            style.display = 'flex';
            style.alignItems = 'center';
            style.justifyContent = 'center';
            style.fontWeight = '800';
            style.fontSize = tier === 'large' ? '14px' : (tier === 'medium' ? '13px' : '12px');
            style.lineHeight = '1';
            style.background = tier === 'large' ? '#e74c3c' : (tier === 'medium' ? '#f1c40f' : '#2ecc71');
            style.color = tier === 'medium' ? '#333333' : '#ffffff';
            style.boxShadow = '0 4px 8px rgba(0, 0, 0, 0.28)';
            el.textContent = String(shown);
            el.setAttribute('aria-label', `클러스터: 단지 ${markers.length}곳, 거래 ${shown}건`);
        });
    }

    function ensureClusterer() {
        if (clusterer) return clusterer;
        clusterer = new kakao.maps.MarkerClusterer({
            map: null,
            averageCenter: true,
            minClusterSize: 2,
            gridSize: 60,
            disableClickZoom: true,
            texts: function () { return ''; },
            styles: [{
                width: '1px', height: '1px', background: 'transparent',
                color: 'transparent', textAlign: 'center', lineHeight: '1px',
            }],
        });
        kakao.maps.event.addListener(clusterer, 'clustered', decorateClusters);
        kakao.maps.event.addListener(clusterer, 'clusterclick', function (cluster) {
            const center = cluster.getCenter();
            map.setLevel(Math.max(1, map.getLevel() - 2), { anchor: center });
            map.panTo(center);
        });
        return clusterer;
    }

    function setClustererVisible(visible) {
        ensureClusterer();
        if (visible) {
            if (clusterer.getMap && clusterer.getMap() !== map) clusterer.setMap(map);
            else if (!clusterer.getMap) clusterer.setMap(map);
            clustererOnMap = true;
            return;
        }
        if (!clustererOnMap) return;
        // 레벨이 멀어지면 핀/클러스터를 지도에서 완전히 걷어낸다. setMap(null)만으로는
        // 남아 있는 마커가 있어 clear()까지 해야 잔상이 남지 않는다.
        resetMarkers();
        if (clusterer.getMap && clusterer.getMap() === map) clusterer.setMap(null);
        else if (!clusterer.getMap) clusterer.setMap(null);
        clustererOnMap = false;
    }

    function createMarker(pt) {
        const key = P.keyOf(pt.lat, pt.lng);
        const marker = new kakao.maps.Marker({
            position: latlng(pt),
            image: pinImage(pt),
            clickable: true,
            title: P.buildDisplayName(pt),
            zIndex: 10,
        });
        marker.__count = pt.count;
        marker.__key = key;
        kakao.maps.event.addListener(marker, 'click', () => openDetail(key));
        return marker;
    }

    function resetMarkers() {
        if (clusterer) clusterer.clear();
        markerByKey.clear();
    }

    /**
     * 지금 보이는 영역(+여유) 안의 단지 핀만 만든다. 코로플레스 단계에서도 6,000개를
     * 미리 만들지 않기 위한 장치다.
     */
    function syncMarkersInView() {
        if (!map || map.getLevel() > MARKER_MAX_LEVEL) return;
        ensureClusterer();
        const view = padViewBounds();
        const wanted = new Set();
        Object.keys(markerPointsByKey).forEach(key => {
            if (pointInBounds(markerPointsByKey[key], view)) wanted.add(key);
        });

        const remove = [];
        [...markerByKey.keys()].forEach(key => {
            if (!wanted.has(key)) { remove.push(markerByKey.get(key)); markerByKey.delete(key); }
        });
        if (remove.length) clusterer.removeMarkers(remove);

        const add = [];
        wanted.forEach(key => {
            if (markerByKey.has(key)) return;
            const marker = createMarker(markerPointsByKey[key]);
            markerByKey.set(key, marker);
            add.push(marker);
        });
        if (add.length) clusterer.addMarkers(add);
    }

    // -------------------- 레벨별 레이어 -------------------- //
    function updateLayers() {
        if (!map) return;
        const level = map.getLevel();
        const markerTier = level <= MARKER_MAX_LEVEL;
        const container = $('map');
        container.dataset.level = String(level);
        container.classList.toggle('map-hide-dong-name', level > DONG_NAME_MAX_LEVEL);
        container.classList.toggle('map-hide-dong-count', level > DONG_COUNT_MAX_LEVEL);
        container.classList.toggle('map-hide-sigungu-count', level > SIGUNGU_COUNT_MAX_LEVEL);
        container.classList.toggle('map-hide-sigungu-name', level > SIGUNGU_NAME_MAX_LEVEL);
        container.classList.toggle('map-outline-mode', markerTier);
        container.classList.toggle('map-permit-seoul-only', currentMode === 'permit');

        updateChoropleth();
        setClustererVisible(markerTier);
        if (markerTier) syncMarkersInView();
    }

    // -------------------- 데이터 -------------------- //
    async function loadDataset(url) {
        const res = await fetch(url, { cache: 'no-cache' });
        if (!res.ok) throw new Error(`${url} 데이터 파일을 찾을 수 없습니다 (HTTP ${res.status}).`);
        const json = await res.json();
        const rawData = (json.data || []).map(item => ({ ...item, dateObj: P.parseDateString(item.date) }));
        return {
            rawData,
            lastUpdated: json.last_updated ? new Date(String(json.last_updated).replace(' ', 'T') + '+09:00') : new Date(),
            lastUpdatedText: json.last_updated || '',
            coveredFrom: json.covered_from || '',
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

    async function loadTrades() {
        const trade = await loadDataset('./data/trades.json');
        allTradeData = trade.rawData;
        tradeLastUpdated = trade.lastUpdated;
        tradeLastUpdatedText = trade.lastUpdatedText;
        tradeCoveredFrom = trade.coveredFrom;
        tradeMeta = trade.meta;
        tradeInitialized = true;
    }

    function loadPermits() {
        if (!permitLoadPromise) {
            permitLoadPromise = loadDataset('./data/permits.json').then(permit => {
                allPermitData = permit.rawData;
                permitLastUpdated = permit.lastUpdated;
                permitLastUpdatedText = permit.lastUpdatedText;
                permitCoveredFrom = permit.coveredFrom;
                permitMeta = permit.meta;
                permitSafeDays = permit.safeDays;
                permitInitialized = true;
                return true;
            }).catch(err => {
                console.error(err);
                permitLoadPromise = null;   // 다음에 다시 시도할 수 있게 한다
                throw err;
            });
        }
        return permitLoadPromise;
    }

    // -------------------- 집계 / 필터 -------------------- //
    function indexByKey(aggregated) {
        const indexed = {};
        aggregated.forEach(item => { indexed[P.keyOf(item.lat, item.lng)] = item; });
        return indexed;
    }

    function recomputeAggregates() {
        const tradeRecords = P.filterByPeriod(allTradeData, tradeLastUpdated, currentPeriod);
        aggregatedTradeData = P.aggregateData(P.filterByPrice(tradeRecords, priceMin, priceMax));
        const permitPeriod = P.effectivePermitPeriod(currentPeriod, permitSafeDays);
        aggregatedPermitData = P.aggregateData(P.filterByPeriod(allPermitData, permitLastUpdated, permitPeriod));
        tradeByKey = indexByKey(aggregatedTradeData);
        permitByKey = indexByKey(aggregatedPermitData);
    }

    function panelOpen(id) {
        const el = $(id);
        return !!el && el.classList.contains('show');
    }

    function refreshAfterFilterChange() {
        closeDetail();
        recomputeAggregates();
        aggregatedCurrentData = currentMode === 'trade' ? aggregatedTradeData : aggregatedPermitData;

        markerPointsByKey = {};
        aggregatedCurrentData.forEach(pt => { markerPointsByKey[P.keyOf(pt.lat, pt.lng)] = pt; });
        // 필터가 바뀌면 클러스터 숫자도 즉시 다시 계산돼야 한다(마커를 새로 만들고 clear).
        resetMarkers();

        updateLastUpdatedLabel();
        updatePriceTrigger();
        updateNoticeBanner();
        updateLayers();
        if (panelOpen('rankingPanel')) {
            currentRankLimit = 10;
            currentDistrictLimit = 20;
            renderRankingContent();
        }
        if ($('searchGroup').style.display === 'flex') {
            renderSearchResults($('searchInput').value.trim());
        }
        saveState();
    }

    function setPeriod(period) {
        currentPeriod = String(period);
        document.querySelectorAll('.filter-btn').forEach(btn => {
            const active = btn.dataset.period === currentPeriod;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        refreshAfterFilterChange();
    }

    async function setMode(mode, { silent = false } = {}) {
        if (mode === 'permit') {
            setLoading(true, '토지거래허가 데이터 불러오는 중...');
            try {
                await loadPermits();
            } catch (err) {
                showToast({ message: '토지거래허가 데이터를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.' });
                if (!silent) setMode('trade', { silent: true });
                return false;
            } finally {
                setLoading(false);
            }
        }
        currentMode = mode;
        $('modeTrade').classList.toggle('active', mode === 'trade');
        $('modePermit').classList.toggle('active', mode === 'permit');
        $('modeTrade').setAttribute('aria-pressed', mode === 'trade' ? 'true' : 'false');
        $('modePermit').setAttribute('aria-pressed', mode === 'permit' ? 'true' : 'false');
        selectedDistrict = null;

        if (mode === 'permit' && P.priceFilterActive(priceMin, priceMax)) {
            showToast({ message: '토지거래허가 데이터에는 금액 정보가 없어 금액 필터를 적용하지 않습니다.' });
        }
        refreshAfterFilterChange();
        return true;
    }

    // -------------------- 금액 필터 -------------------- //
    function updatePriceInputs() {
        const minEl = $('priceMinInput');
        const maxEl = $('priceMaxInput');
        if (!minEl || !maxEl) return;
        minEl.value = priceMin == null ? '' : priceMin;
        maxEl.value = priceMax == null ? '' : priceMax;
    }

    function updatePriceTrigger() {
        const btn = $('priceTrigger');
        const label = $('priceTriggerLabel');
        if (!btn || !label) return;
        const range = P.priceRangeLabel(priceMin, priceMax);
        label.textContent = range || '금액';
        btn.classList.toggle('active', !!range);
        btn.classList.toggle('not-applicable', currentMode === 'permit');
        btn.setAttribute('aria-expanded', panelOpen('pricePanel') ? 'true' : 'false');
        btn.title = currentMode === 'permit'
            ? '토지거래허가 데이터에는 금액 정보가 없습니다'
            : (range ? `${range} 거래만 표시 중 · 눌러서 변경` : '금액 범위 설정');
    }

    function openPricePanel() {
        if (currentMode === 'permit') {
            showToast({ message: '토지거래허가 데이터에는 금액 정보가 없어 금액 필터를 적용할 수 없습니다.' });
            return;
        }
        if (panelOpen('pricePanel')) { closePricePanel(); return; }
        closeSearchUI();
        $('rankingPanel').classList.remove('show');
        updatePriceInputs();
        $('pricePanel').classList.add('show');
        updatePriceTrigger();
    }

    function closePricePanel() {
        const panel = $('pricePanel');
        if (panel) panel.classList.remove('show');
        updatePriceTrigger();
    }

    function setPriceRange(min, max) {
        let lo = (typeof min === 'number' && isFinite(min) && min >= 0) ? min : null;
        let hi = (typeof max === 'number' && isFinite(max) && max > 0) ? max : null;
        if (lo != null && hi != null && lo > hi) { const tmp = lo; lo = hi; hi = tmp; }
        priceMin = lo;
        priceMax = hi;
        updatePriceInputs();
        closePricePanel();
        refreshAfterFilterChange();
        updatePriceTrigger();
    }

    function resetPriceFilter() {
        setPriceRange(null, null);
    }

    // -------------------- 검색 -------------------- //
    function countsByKey() {
        const counts = {};
        aggregatedCurrentData.forEach(item => { counts[P.keyOf(item.lat, item.lng)] = item.count; });
        return counts;
    }

    function closeSearchUI() {
        $('searchGroup').style.display = 'none';
        $('filterGroup').style.display = 'flex';
        $('searchResults').style.display = 'none';
        $('searchInput').value = '';
        searchLimit = SEARCH_PAGE;
    }

    function openSearchUI() {
        $('rankingPanel').classList.remove('show');
        closePricePanel();
        $('filterGroup').style.display = 'none';
        $('searchGroup').style.display = 'flex';
        $('searchInput').focus();
    }

    function activeRawData() {
        return currentMode === 'trade' ? allTradeData : allPermitData;
    }

    function renderSearchResults(query) {
        const container = $('searchResults');
        if (!query) { container.style.display = 'none'; return; }

        const results = P.searchItems(activeRawData(), query, searchLimit + 1);
        const counts = countsByKey();
        container.innerHTML = '';

        if (!results.length) {
            container.innerHTML = `<div class="search-empty">'${escapeHtml(query)}' 검색 결과가 없습니다.</div>`;
            container.style.display = 'block';
            return;
        }

        results.slice(0, searchLimit).forEach(result => {
            const item = result.item;
            const count = counts[result.key] || 0;
            const row = document.createElement('div');
            row.className = 'search-item';
            row.setAttribute('role', 'option');
            row.tabIndex = 0;
            row.innerHTML = `
                <span class="item-text">
                    <span class="item-name">${escapeHtml(P.buildDisplayName(item))}</span>
                    <span class="item-addr">${escapeHtml(item.address)}</span>
                </span>
                <span class="item-count${count ? '' : ' zero'}">${currentPeriod}일 ${count}건</span>`;
            const go = () => moveToPoint(item);
            row.addEventListener('click', go);
            row.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
            container.appendChild(row);
        });

        if (results.length > searchLimit) {
            const more = document.createElement('button');
            more.className = 'search-more';
            more.textContent = `결과 더보기 (${results.length - searchLimit}건)`;
            more.addEventListener('click', () => { searchLimit += SEARCH_PAGE; renderSearchResults(query); });
            container.appendChild(more);
        }
        container.style.display = 'block';
    }

    function newestDateForKey(key) {
        const ref = currentMode === 'trade' ? tradeLastUpdated : permitLastUpdated;
        let newest = null;
        activeRawData().forEach(d => {
            if (!d.lat || !d.lng) return;
            if (P.keyOf(d.lat, d.lng) !== key) return;
            const dd = P.parseDateString(d.date);
            if (dd && (!newest || dd > newest)) newest = dd;
        });
        if (!newest) return { daysAgo: null, dateText: '' };
        const pad = n => String(n).padStart(2, '0');
        return {
            daysAgo: P.getDaysDiff(ref, newest),
            dateText: `${newest.getFullYear()}.${pad(newest.getMonth() + 1)}.${pad(newest.getDate())}`,
        };
    }

    function recordsInPeriodForKey(key) {
        const ref = currentMode === 'trade' ? tradeLastUpdated : permitLastUpdated;
        const period = currentMode === 'trade' ? currentPeriod : P.effectivePermitPeriod(currentPeriod, permitSafeDays);
        return P.filterByPeriod(activeRawData(), ref, period)
            .filter(d => d.lat && d.lng && P.keyOf(d.lat, d.lng) === key);
    }

    function moveToPoint(item) {
        const key = P.keyOf(item.lat, item.lng);
        const periodBefore = currentPeriod;
        const target = latlng(item);
        closeSearchUI();
        map.setLevel(MARKER_MAX_LEVEL, { anchor: target });
        map.panTo(target);

        if (markerPointsByKey[key]) {
            openDetail(key);
            return;
        }

        // 현재 기간/금액에 이 단지 거래가 없으면 빈 지도로 날아가지 않게 이유와 해결책을 알린다.
        const namePart = item.aptNm || item.place_name ? `${P.buildDisplayName(item)} · ` : '';
        const priceActive = currentMode === 'trade' && P.priceFilterActive(priceMin, priceMax);
        const range = P.priceRangeLabel(priceMin, priceMax);
        const inPeriod = recordsInPeriodForKey(key);
        const inRange = P.filterByPrice(inPeriod, priceMin, priceMax);
        const info = newestDateForKey(key);

        if (priceActive && inPeriod.length && !inRange.length) {
            showToast({
                message: `${namePart}${range} 범위 밖 거래만 있습니다 (기간 내 ${inPeriod.length}건${info.dateText ? ' · 최근 ' + info.dateText : ''})`,
                actions: [{ label: '금액 필터 초기화', onClick: () => { resetPriceFilter(); openDetail(key); } }],
            });
            return;
        }

        const actions = [];
        if (info.daysAgo != null && info.daysAgo <= 90) {
            actions.push({ label: '90일로 보기', onClick: () => { setPeriod('90'); openDetail(key); } });
        }
        if (priceActive) {
            actions.push({ label: '금액 필터 초기화', onClick: () => { resetPriceFilter(); openDetail(key); } });
        }
        showToast({
            message: `${namePart}선택한 ${periodBefore}일${priceActive ? '·' + range : ''} 조건에 거래가 없습니다`
                + (info.dateText ? ` (마지막 ${info.dateText})` : ''),
            actions,
        });
    }

    // -------------------- 순위 -------------------- //
    function switchRankingTab(tabName) {
        currentTab = tabName;
        selectedDistrict = null;
        currentRankLimit = 10;
        currentDistrictLimit = 20;
        document.querySelectorAll('.ranking-tab').forEach(tab => {
            const active = tab.dataset.tab === tabName;
            tab.classList.toggle('active', active);
            tab.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        renderRankingContent();
    }

    function toggleRankingPanel(force) {
        const panel = $('rankingPanel');
        const shouldOpen = force != null ? force : !panel.classList.contains('show');
        if (shouldOpen) {
            closeSearchUI();
            closePricePanel();
            panel.classList.add('show');
            renderRankingContent();
        } else {
            panel.classList.remove('show');
        }
    }

    function renderRankingContent() {
        const container = $('rankingContent');
        container.innerHTML = '';

        if (!aggregatedCurrentData.length) {
            const empty = document.createElement('div');
            empty.className = 'ranking-empty';
            const conditions = [`${escapeHtml(currentPeriod)}일`];
            if (currentMode === 'trade' && P.priceFilterActive(priceMin, priceMax)) conditions.push(escapeHtml(P.priceRangeLabel(priceMin, priceMax)));
            empty.innerHTML = `<p>${conditions.join(' · ')} 조건에 거래가 없습니다.</p>`;
            if (currentMode === 'trade' && P.priceFilterActive(priceMin, priceMax)) {
                const btn = document.createElement('button');
                btn.className = 'load-more-btn';
                btn.textContent = '금액 필터 초기화';
                btn.addEventListener('click', resetPriceFilter);
                empty.appendChild(btn);
            }
            container.appendChild(empty);
            return;
        }

        if (currentTab === 'overall') {
            renderOverallRanking(container);
            return;
        }
        const sidoPrefix = currentTab === 'district1' ? '11' : '41';
        if (selectedDistrict) renderDistrictDetail(container, selectedDistrict, sidoPrefix);
        else renderDistrictRanking(container, sidoPrefix);
    }

    function renderOverallRanking(container) {
        const sorted = [...aggregatedCurrentData].sort((a, b) => b.count - a.count);
        const ul = document.createElement('ul');
        ul.className = 'rank-list';
        const limit = Math.min(currentRankLimit, sorted.length);
        for (let i = 0; i < limit; i++) {
            const item = sorted[i];
            const li = document.createElement('li');
            li.className = 'rank-item';
            li.addEventListener('click', () => {
                toggleRankingPanel(false);
                const key = P.keyOf(item.lat, item.lng);
                map.setLevel(MARKER_MAX_LEVEL);
                map.panTo(latlng(item));
                openDetail(key);
            });
            li.innerHTML = `
                <span class="rank-num ${i < 3 ? 'top3' : ''}">${i + 1}</span>
                <div class="rank-info">
                    <span class="rank-name">${escapeHtml(P.buildDisplayName(item))}</span>
                    <span class="rank-addr">${escapeHtml(item.address)}</span>
                </div>
                <span class="rank-count">${item.count}건</span>`;
            ul.appendChild(li);
        }
        container.appendChild(ul);
        if (sorted.length > limit) {
            const more = document.createElement('button');
            more.className = 'load-more-btn';
            more.textContent = '더보기 👇';
            more.addEventListener('click', () => { currentRankLimit += 10; renderRankingContent(); });
            container.appendChild(more);
        }
    }

    function renderDistrictRanking(container, sidoPrefix) {
        const stats = {};
        aggregatedCurrentData.forEach(item => {
            if (!item.sggCd || !String(item.sggCd).startsWith(sidoPrefix)) return;
            const key = LAWD_TO_SIGUNGU[item.sggCd] || '기타';
            stats[key] = (stats[key] || 0) + item.count;
        });
        const sortedKeys = Object.keys(stats).sort((a, b) => stats[b] - stats[a]);
        const ul = document.createElement('ul');
        ul.className = 'rank-list';
        sortedKeys.forEach((name, idx) => {
            const li = document.createElement('li');
            li.className = 'rank-item';
            li.addEventListener('click', () => { selectedDistrict = name; currentDistrictLimit = 20; renderRankingContent(); });
            li.innerHTML = `
                <span class="rank-num ${idx < 3 ? 'top3' : ''}">${idx + 1}</span>
                <div class="rank-info"><span class="rank-name" style="font-size:16px;">${escapeHtml(name)}</span></div>
                <span class="rank-count">${stats[name]}건</span>`;
            ul.appendChild(li);
        });
        container.appendChild(ul);
    }

    function renderDistrictDetail(container, districtName, sidoPrefix) {
        const header = document.createElement('div');
        header.className = 'back-btn-area';
        header.innerHTML = `<span style="margin-right:5px;">←</span> ${escapeHtml(districtName)} 전체 목록`;
        header.addEventListener('click', () => { selectedDistrict = null; renderRankingContent(); });
        container.appendChild(header);

        const districtData = aggregatedCurrentData
            .filter(item => item.sggCd && String(item.sggCd).startsWith(sidoPrefix) && (LAWD_TO_SIGUNGU[item.sggCd] || '기타') === districtName)
            .sort((a, b) => b.count - a.count);

        const ul = document.createElement('ul');
        ul.className = 'rank-list';
        const limit = Math.min(currentDistrictLimit, districtData.length);
        for (let i = 0; i < limit; i++) {
            const item = districtData[i];
            const li = document.createElement('li');
            li.className = 'rank-item';
            li.addEventListener('click', () => {
                toggleRankingPanel(false);
                map.setLevel(MARKER_MAX_LEVEL);
                map.panTo(latlng(item));
                openDetail(P.keyOf(item.lat, item.lng));
            });
            li.innerHTML = `
                <span class="rank-num">${i + 1}</span>
                <div class="rank-info">
                    <span class="rank-name">${escapeHtml(P.buildDisplayName(item))}</span>
                    <span class="rank-addr">${escapeHtml(item.address)}</span>
                </div>
                <span class="rank-count">${item.count}건</span>`;
            ul.appendChild(li);
        }
        container.appendChild(ul);

        // 구 상세는 수백 행이 될 수 있어 20개 단위로 끊어 그린다.
        if (districtData.length > limit) {
            const more = document.createElement('button');
            more.className = 'load-more-btn';
            more.textContent = `20개 더보기 (${districtData.length - limit}건 남음)`;
            more.addEventListener('click', () => { currentDistrictLimit += 20; renderRankingContent(); });
            container.appendChild(more);
        } else {
            const note = document.createElement('div');
            note.className = 'detail-more-note';
            note.textContent = `전체 ${districtData.length}곳`;
            container.appendChild(note);
        }
    }

    // -------------------- 상세 카드 -------------------- //
    function openDetail(key) {
        const trade = tradeByKey[key];
        const permit = permitByKey[key];
        const source = trade || permit;
        if (!source) return;
        detailKey = key;

        $('detailTitle').textContent = P.buildDisplayName(source);
        $('detailAddr').textContent = source.address || '';
        $('detailBody').innerHTML = renderDetailBody(key, trade, permit);
        const card = $('detailCard');
        card.classList.add('show');
        card.setAttribute('aria-hidden', 'false');
    }

    function closeDetail() {
        const card = $('detailCard');
        if (!card) return;
        card.classList.remove('show');
        card.setAttribute('aria-hidden', 'true');
        detailKey = null;
    }

    function renderDetailBody(key, trade, permit) {
        const sections = [];
        const note = (trade && P.priceFilterActive(priceMin, priceMax))
            ? `<div class="popup-filter-note">${escapeHtml(P.priceRangeLabel(priceMin, priceMax))} 거래만 표시</div>`
            : '';
        const chart = buildPriceChart(trade, permit);
        if (chart) sections.push(chart);
        const history = buildCombinedHistorySection(trade, permit);
        if (history) sections.push(history);
        if (!sections.length) return `${note}<div class="detail-empty">이 기간에는 표시할 내역이 없습니다.</div>`;
        return note + sections.join('');
    }

    function buildCombinedHistorySection(trade, permit) {
        const rows = [
            ...(trade ? trade.history.map(h => ({ type: 'trade', date: h.date, h })) : []),
            ...(permit ? permit.history.map(h => ({ type: 'permit', date: h.date, h })) : []),
        ].sort((a, b) => String(b.date).localeCompare(String(a.date)));
        if (!rows.length) return '';

        const rowsHtml = rows.map(row => {
            if (row.type === 'trade') {
                return `
                    <li class="history-item">
                        <span class="history-icon history-icon-trade">₩</span>
                        <span class="history-detail">${escapeHtml(row.h.excluUseAr)}㎡ · ${escapeHtml(row.h.floor)}층 · ${P.formatToUk(row.h.dealAmount)}</span>
                        <span class="history-date">${P.formatDate(row.date)}</span>
                    </li>`;
            }
            return `
                <li class="history-item">
                    <span class="history-icon history-icon-permit">✓</span>
                    <span class="history-detail">토지거래허가</span>
                    <span class="history-date">${P.formatDate(row.date)}</span>
                </li>`;
        }).join('');

        const tradeCount = trade ? trade.count : 0;
        const permitCount = permit ? permit.count : 0;
        return `
            <div class="popup-section">
                <div class="popup-section-title">📋 전체 내역 ${tradeCount + permitCount}건 (실거래 ${tradeCount}건, 토지거래허가 ${permitCount}건)</div>
                <ul class="history-list">${rowsHtml}</ul>
            </div>`;
    }

    function groupTradePointsByArea(history) {
        const groups = {};
        history.forEach(h => {
            const d = P.parseDateString(h.date);
            if (!d) return;
            const area = h.excluUseAr || '기타';
            (groups[area] = groups[area] || []).push({ d, price: P.dealAmountToUk(h.dealAmount) });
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

    // 선택한 기간의 실거래가는 꺾은선, 허가 건수는 막대로 겹쳐 보여준다.
    function buildPriceChart(trade, permit) {
        const width = 290, height = 128;
        const padLeft = 26, padRight = 26, padTop = 8, padBottom = 14;
        const chartLeft = padLeft, chartRight = width - padRight;
        const chartTop = padTop, chartBottom = height - padBottom;

        const now = tradeLastUpdatedText ? tradeLastUpdated : permitLastUpdated;
        let startDate;
        if (currentPeriod === 'all') {
            const allDates = [
                ...(trade ? trade.history.map(h => P.parseDateString(h.date)) : []),
                ...(permit ? permit.history.map(h => P.parseDateString(h.date)) : []),
            ].filter(Boolean);
            startDate = allDates.length ? new Date(Math.min(...allDates)) : new Date(now.getTime() - 60 * 86400000);
        } else {
            startDate = new Date(now);
            startDate.setDate(startDate.getDate() - parseInt(currentPeriod, 10));
        }
        const span = Math.max(1, now.getTime() - startDate.getTime());
        const xScale = d => chartLeft + ((d.getTime() - startDate.getTime()) / span) * (chartRight - chartLeft);

        const areaGroups = trade ? groupTradePointsByArea(trade.history) : [];
        const allTradePoints = areaGroups.flatMap(g => g.points);

        const permitByDay = {};
        (permit ? permit.history : []).forEach(h => {
            if (!P.parseDateString(h.date)) return;
            permitByDay[h.date] = (permitByDay[h.date] || 0) + 1;
        });
        const permitEntries = Object.entries(permitByDay).map(([dateStr, count]) => ({ d: P.parseDateString(dateStr), count }));
        if (!allTradePoints.length && !permitEntries.length) return '';

        const rawMinPrice = allTradePoints.length ? Math.min(...allTradePoints.map(p => p.price)) : 0;
        const rawMaxPrice = allTradePoints.length ? Math.max(...allTradePoints.map(p => p.price)) : 1;
        const priceRange = rawMaxPrice - rawMinPrice;
        const pricePadding = priceRange > 0 ? priceRange * 0.15 : Math.max(rawMaxPrice * 0.1, 0.1);
        const minPrice = Math.max(0, rawMinPrice - pricePadding);
        const maxPrice = rawMaxPrice + pricePadding;
        const priceSpan = Math.max(0.01, maxPrice - minPrice);
        const yPrice = price => chartBottom - ((price - minPrice) / priceSpan) * (chartBottom - chartTop);

        const rawMaxPermitCount = Math.max(0, ...permitEntries.map(p => p.count));
        const maxPermitCount = rawMaxPermitCount + 1;
        const yCount = count => chartBottom - (count / maxPermitCount) * (chartBottom - chartTop);
        const barWidth = 5;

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
                <div class="popup-section-title">📈 기간 내 변동 추이</div>
                <svg class="popup-chart" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
                    ${gridHtml}
                    ${bars}
                    ${lineGroups.map(g => g.line).join('')}
                    ${lineGroups.map(g => g.dots).join('')}
                    ${monthHtml}
                </svg>
                <div class="popup-chart-legend">${legendItems}</div>
            </div>`;
    }

    // -------------------- 배지 / 배너 -------------------- //
    function updateLastUpdatedLabel() {
        const el = $('last-updated');
        const isTrade = currentMode === 'trade';
        const meta = (isTrade ? tradeMeta : permitMeta) || {};
        const updatedText = isTrade ? tradeLastUpdatedText : permitLastUpdatedText;
        const label = isTrade ? '실거래가' : '허가정보';

        let main = updatedText ? `${label} 업데이트: ${updatedText}` : '';
        let detail = { tone: '', sub: '', mainSuffix: '' };

        if (updatedText || meta.status) {
            detail = P.buildLastUpdatedStatus(meta, updatedText);
            if (meta.status === 'failed') main = `${label} 수집 실패${detail.mainSuffix || ''}`;
        }

        const subs = [];
        if (detail.sub) subs.push(detail.sub);

        // 실제 수집 범위가 선택한 기간보다 짧으면 그대로 알린다(빈 기간을 '거래 없음'으로 오해하지 않게).
        const coveredFrom = isTrade ? tradeCoveredFrom : permitCoveredFrom;
        const ref = isTrade ? tradeLastUpdated : permitLastUpdated;
        const actualDays = coveredFrom ? P.coveredDays(coveredFrom, ref) : null;
        const selected = parseInt(currentPeriod, 10);
        if (actualDays != null && currentPeriod !== 'all' && isFinite(selected) && actualDays < selected) {
            subs.push(`수집 범위 ${actualDays}일 (${P.formatDate(coveredFrom)}부터)`);
        }
        if (!isTrade && permitSafeDays != null && permitSafeDays > 0 && currentPeriod !== 'all' && selected > permitSafeDays) {
            subs.push(`지역 공정 비교를 위해 최근 ${permitSafeDays}일까지만 반영`);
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
            + (subs.length ? `<span class="lu-sub">${escapeHtml(subs.join(' · '))}</span>` : '');

        const failed = meta.failedDistricts || [];
        if (failed.length) el.title = failed.map(d => `${d.name || d.code}${d.reason ? ' (' + d.reason + ')' : ''}`).join(', ');
        else el.removeAttribute('title');
    }

    function updateNoticeBanner() {
        const el = $('noticeBanner');
        if (!el) return;
        const messages = [];
        if (currentMode === 'permit') {
            if (permitSafeDays == null || permitSafeDays <= 0) {
                messages.push('허가 조회 가능 기간을 확인하지 못해 선택한 기간을 그대로 표시합니다.');
            }
            messages.push('토지거래허가는 서울 25개 구만 제공합니다 (경기도는 회색 표시).');
        }
        el.hidden = messages.length === 0;
        el.textContent = messages.join(' ');
        // 배너가 떠 있는 동안에는 순위 버튼·패널·검색 결과를 배너 높이만큼 아래로 내려
        // 겹치지 않게 한다(겹치면 닫기 버튼이나 검색 결과를 누를 수 없다).
        const offset = messages.length ? el.offsetHeight + 10 : 0;
        document.body.style.setProperty('--notice-offset', `${offset}px`);
    }

    // -------------------- 위치 -------------------- //
    function moveToCurrentLocation() {
        if (!navigator.geolocation) {
            showToast({ message: '이 브라우저에서는 위치 기능을 지원하지 않습니다.' });
            return;
        }
        navigator.geolocation.getCurrentPosition(position => {
            const point = new kakao.maps.LatLng(position.coords.latitude, position.coords.longitude);
            drawGps(position.coords.accuracy, point);
            map.setLevel(MARKER_MAX_LEVEL, { anchor: point });   // 핀이 보이는 레벨
            map.panTo(point);
        }, () => {
            showToast({ message: '현재 위치를 가져오지 못했습니다. 위치 권한을 허용했는지 확인해 주세요.' });
        }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 });
    }

    let gpsCircle = null;
    let gpsDot = null;

    function drawGps(accuracy, point) {
        if (gpsCircle) gpsCircle.setMap(null);
        if (gpsDot) gpsDot.setMap(null);
        gpsCircle = new kakao.maps.Circle({
            center: point, radius: Math.max(20, accuracy / 2),
            strokeWeight: 1, strokeColor: '#2ecc71', strokeOpacity: 0.6,
            fillColor: '#2ecc71', fillOpacity: 0.12, zIndex: 20,
        });
        gpsCircle.setMap(map);
        const el = document.createElement('div');
        el.className = 'gps-dot';
        gpsDot = new kakao.maps.CustomOverlay({ position: point, content: el, xAnchor: 0.5, yAnchor: 0.5, zIndex: 21 });
        gpsDot.setMap(map);
    }

    // -------------------- 상태 저장 -------------------- //
    function saveState() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify({
                mode: currentMode, period: currentPeriod, priceMin, priceMax,
            }));
        } catch (err) { /* 저장 실패는 기능에 영향 없음 */ }
    }

    function loadSavedState() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            return raw ? JSON.parse(raw) : null;
        } catch (err) { return null; }
    }

    // -------------------- 초기화 -------------------- //
    function bindEvents() {
        $('rankingTrigger').addEventListener('click', () => toggleRankingPanel());
        $('rankingClose').addEventListener('click', () => toggleRankingPanel(false));
        document.querySelectorAll('.ranking-tab').forEach(tab => {
            tab.addEventListener('click', () => switchRankingTab(tab.dataset.tab));
            tab.addEventListener('keydown', e => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); switchRankingTab(tab.dataset.tab); }
            });
        });

        $('modeTrade').addEventListener('click', () => setMode('trade'));
        $('modePermit').addEventListener('click', () => setMode('permit'));

        document.querySelectorAll('.filter-btn').forEach(btn => {
            btn.addEventListener('click', () => setPeriod(btn.dataset.period));
        });

        $('priceTrigger').addEventListener('click', openPricePanel);
        $('priceApply').addEventListener('click', () => {
            const minEl = $('priceMinInput');
            const maxEl = $('priceMaxInput');
            const min = minEl && minEl.value.trim() !== '' ? parseFloat(minEl.value) : null;
            const max = maxEl && maxEl.value.trim() !== '' ? parseFloat(maxEl.value) : null;
            setPriceRange(min, max);
        });
        $('priceReset').addEventListener('click', resetPriceFilter);
        document.querySelectorAll('.price-chip').forEach(chip => {
            chip.addEventListener('click', () => {
                const min = chip.dataset.min === '' ? null : parseFloat(chip.dataset.min);
                const max = chip.dataset.max === '' ? null : parseFloat(chip.dataset.max);
                setPriceRange(min, max);
            });
        });
        ['priceMinInput', 'priceMaxInput'].forEach(id => {
            const el = $(id);
            if (!el) return;
            el.addEventListener('keydown', e => {
                if (e.key === 'Enter') { e.preventDefault(); $('priceApply').click(); }
            });
        });

        $('searchTrigger').addEventListener('click', openSearchUI);
        $('searchClose').addEventListener('click', closeSearchUI);
        $('searchInput').addEventListener('input', e => {
            searchLimit = SEARCH_PAGE;
            renderSearchResults(e.target.value.trim());
        });

        $('gpsBtn').addEventListener('click', moveToCurrentLocation);
        $('detailClose').addEventListener('click', closeDetail);

        document.addEventListener('keydown', e => {
            if (e.key !== 'Escape') return;
            if (panelOpen('pricePanel')) closePricePanel();
            else if (panelOpen('rankingPanel')) toggleRankingPanel(false);
            else if ($('searchGroup').style.display === 'flex') closeSearchUI();
            else closeDetail();
        });

        // 지도 클릭/드래그 중에는 열린 패널을 닫아 시야를 가리지 않게 한다.
        kakao.maps.event.addListener(map, 'dragstart', () => closePricePanel());
        kakao.maps.event.addListener(map, 'idle', () => updateLayers());

        window.addEventListener('beforeunload', saveState);
    }

    async function boot() {
        setLoading(true, '지도 준비 중...');
        map = new kakao.maps.Map($('map'), {
            center: new kakao.maps.LatLng(INITIAL_CENTER.lat, INITIAL_CENTER.lng),
            level: INITIAL_LEVEL,
            scrollwheel: true,
        });
        map.setMinLevel(1);
        map.setMaxLevel(12);
        map.addControl(new kakao.maps.ZoomControl(), kakao.maps.ControlPosition.RIGHT);

        bindEvents();

        try {
            await loadBoundaries();
        } catch (err) {
            console.error(err);
            showToast({ message: '지역 경계 데이터를 불러오지 못했습니다. 잠시 후 새로고침해 주세요.' });
        }

        try {
            await loadTrades();
        } catch (err) {
            console.error(err);
            setLoading(false);
            showToast({ message: '실거래 데이터를 불러오지 못했습니다. 잠시 후 새로고침해 주세요.' });
            return;
        }

        const saved = loadSavedState();
        if (saved) {
            priceMin = typeof saved.priceMin === 'number' ? saved.priceMin : null;
            priceMax = typeof saved.priceMax === 'number' ? saved.priceMax : null;
            updatePriceInputs();
        }
        const period = saved && ['90', '60', '30', '7'].includes(String(saved.period)) ? String(saved.period) : '60';
        const mode = saved && saved.mode === 'permit' ? 'permit' : 'trade';

        setPeriod(period);
        if (mode === 'permit') await setMode('permit', { silent: true });
        setLoading(false);
    }

    function registerServiceWorker() {
        if (!('serviceWorker' in navigator)) return;
        if (location.protocol !== 'https:' && location.hostname !== 'localhost') return;
        window.addEventListener('load', () => {
            navigator.serviceWorker.register('./sw.js').catch(err => console.warn('SW 등록 실패', err));
        });
    }

    // 카카오 SDK가 로드되지 않은 경우(차단·네트워크 오류)를 위한 안내
    if (typeof kakao === 'undefined' || !kakao.maps || !kakao.maps.load) {
        document.addEventListener('DOMContentLoaded', () => {
            setLoading(false);
            showToast({ message: '카카오맵을 불러오지 못했습니다. 네트워크를 확인하고 새로고침해 주세요.' });
        });
        return;
    }

    kakao.maps.load(() => {
        registerServiceWorker();
        boot().catch(err => {
            console.error(err);
            setLoading(false);
            showToast({ message: '지도를 초기화하지 못했습니다. 새로고침해 주세요.' });
        });
    });
})();
