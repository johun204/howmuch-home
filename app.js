/**
 * 얼마집(howmuch-home) — 서울·경기 아파트 실거래가 / 토지거래허가 지도.
 *
 * 지도 엔진: 카카오맵 JS SDK 단일 사용
 *   - 카카오 레벨은 숫자가 작을수록 확대(1~14).
 *   - 레벨 8 이상: 시군구 코로플레스 / 7 이하: 서울은 동 코로플레스
 *   - 마커 전환은 화면 폭에 따라 다르다(P.getMarkerMaxLevel): 모바일(≤768px) 레벨 5 이하,
 *     태블릿·PC(>768px) 레벨 4 이하에서 개별 핀 + 클러스터.
 * 계산은 pure.js(순수 함수)에 있고, 여기서는 지도·DOM·상태만 다룬다.
 */
(function () {
    'use strict';

    const P = window.HowmuchPure;

    // -------------------- 상수 -------------------- //
    const INITIAL_CENTER = { lat: 37.5665, lng: 126.9780 };
    const INITIAL_LEVEL = 8;
    // 마커 전환 임계 레벨은 화면 폭마다 다르다(모바일 5 / 태블릿·PC 4).
    // 판정은 반드시 이 함수를 거친다: 폰 회전·창 크기 변경에도 그때그때 맞는 값이 나온다.
    function markerMaxLevel() {
        return P.getMarkerMaxLevel(window.innerWidth);
    }
    // 서울은 레벨 7까지 구 코로플레스(+구 이름·건수)를 유지하고, 한 단계 더 확대한 레벨 6 이하에서 동 경계로 넘어간다.
    const DONG_MAX_LEVEL = 6;
    // 라벨 임계치: 마커가 나오지 않는 코로플레스 축척 전체에서 이름+건수를 함께 보여준다.
    // (동은 레벨 5~6, 시군구는 레벨 7~12 전부 → 중간 축척에서 이름이 사라지던 문제 해결)
    const DONG_NAME_MAX_LEVEL = 6;
    const DONG_COUNT_MAX_LEVEL = 6;
    const SIGUNGU_COUNT_MAX_LEVEL = 12;
    const SIGUNGU_NAME_MAX_LEVEL = 12;
    const VIEWPORT_BUFFER_RATIO = 0.5;
    const TOAST_DURATION_MS = 10000;
    const CHORO_BASE_FILL_OPACITY = 0.42;
    const CHORO_MIN_FILL_OPACITY = 0.05;
    // 0건 구/동은 범례의 연한 회색(#e2e8f0)이 실제로 보이도록 채운다.
    const CHORO_ZERO_FILL_OPACITY = 0.55;
    const FOCUS_STROKE = '#f59e0b';      // 검색으로 이동한 구/동 강조 색
    const SEARCH_PAGE = 30;
    const STORAGE_KEY = 'howmuch-home.state.v1';

    // 시안 3(정보 강조형 핀) 색: 실거래=에메랄드, 토지거래허가=인디고
    const PIN_THEME = {
        trade: { head: '#ffffff', headText: '#0f172a', body: '#059669', bodyText: '#ffffff' },
        permit: { head: '#ffffff', headText: '#0f172a', body: '#4338ca', bodyText: '#ffffff' },
    };
    // 등락률 모드 핀: 몸통 색이 핀 등락 방향(상승 빨강 / 하락 파랑 / 보합 회색)을 말한다.
    // 머리(흰 박스)에는 등락률, 몸통에는 최근 실거래가를 쓴다.
    const CHANGE_PIN_THEME = {
        up: { head: '#ffffff', headText: '#dc2626', body: '#ef4444', bodyText: '#ffffff' },
        down: { head: '#ffffff', headText: '#2563eb', body: '#2563eb', bodyText: '#ffffff' },
        flat: { head: '#ffffff', headText: '#64748b', body: '#64748b', bodyText: '#ffffff' },
    };
    const AREA_LINE_COLORS = ['#0f766e', '#0f172a', '#0284c7', '#f59e0b', '#7c3aed', '#db2777', '#059669'];
    // 클러스터 카드 바디 색(시안 3 핀과 같은 팔레트): 실거래=에메랄드, 허가=인디고
    const CLUSTER_BODY_COLOR = { trade: '#059669', permit: '#4338ca' };

    // -------------------- 상태 -------------------- //
    let map = null;
    let currentMode = 'trade';          // 'trade' | 'permit'
    let currentView = 'count';          // 'count'(거래량) | 'change'(등락률) — 실거래가 모드 한정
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
    let searchPlaces = [];       // 구·행정동 검색 대상(경계 로드 후 만든다)
    let focusedFeature = null;   // 검색으로 이동한 구/동(잠깐 경계 강조)
    let focusTimer = null;
    const FOCUS_DURATION_MS = 6000;
    let geoLoaded = false;

    let clusterer = null;
    let clustererOnMap = false;
    const markerByKey = new Map();
    let markerPointsByKey = {};

    let currentTab = 'overall';
    let rankSort = 'volume';   // 'volume' | 'price' | 'change'
    let rankDir = 'desc';      // 'desc'(내림차순) | 'asc'(오름차순)
    let selectedDistrict = null;
    let detailKey = null;
    let searchLimit = SEARCH_PAGE;
    let areaMin = null;   // 면적(전용㎡) 필터: 금액 필터와 같은 패턴
    let areaMax = null;
    let legendCollapsed = false;   // 히트맵 범례를 옆으로 접었는지(기본 펼침, localStorage 저장)

    // 등락률 색인(단지·구·동)과 그 기준일. 금액·면적 필터가 바뀔 때만 다시 계산한다.
    let changeIndex = { complex: {}, gu: {}, dong: {} };
    let changeIndexKey = '';
    let tradeLatestDealDate = null;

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
        buildSearchPlaces();
        geoLoaded = true;
    }

    // 구·동 통합 검색 대상. label은 '마포구 아현동'처럼 구 이름으로도 찾을 수 있게 한다.
    function buildSearchPlaces() {
        searchPlaces = [];
        sigunguFeatures.forEach(feature => {
            const sido = feature.props.sido || '';
            searchPlaces.push({
                type: 'gu', name: feature.name, sub: sido,
                label: `${sido} ${feature.name}`.trim(),
                feature,
            });
        });
        dongFeatures.forEach(feature => {
            const gu = feature.props.gu || '';
            searchPlaces.push({
                type: 'dong', name: feature.name, sub: gu,
                label: `${gu} ${feature.name}`.trim(),
                feature,
            });
        });
    }

    function ensurePolygons(feature) {
        if (feature.polygons.length) return feature.polygons;
        // 동(3) > 시군구(2): 서울-경기 맞닿은 면에서 동 경계선이 위로 보이게 한다.
        const zIndex = feature.kind === 'dong' ? 3 : 2;
        feature.polygons = feature.rings.map(ring => {
            const polygon = new kakao.maps.Polygon({
                map: null,
                path: ring.map(([lat, lng]) => new kakao.maps.LatLng(lat, lng)),
                strokeWeight: 2, strokeColor: '#ffffff', strokeOpacity: 0.9, strokeStyle: 'solid',
                fillColor: '#dfe6e9', fillOpacity: CHORO_MIN_FILL_OPACITY, zIndex,
            });
            polygon.setZIndex(zIndex);
            kakao.maps.event.addListener(polygon, 'mouseover', () => hoverFeature(feature, true));
            kakao.maps.event.addListener(polygon, 'mouseout', () => hoverFeature(feature, false));
            kakao.maps.event.addListener(polygon, 'click', (mouseEvent) => {
                zoomToFeature(feature, mouseEvent && mouseEvent.latLng);
            });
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

    /**
     * 폴리곤·라벨 표시. labelMode: 'count' (이름+건수) / 'zero' (0건 · 이름만 연하게) / 'hide'
     * labelText: 넘기면 건수 대신 그 문구를 그대로 쓴다(등락률 모드의 ▲+2.1%).
     * tone: 라벨 둘째 줄 색(up/down/flat).
     * focused 면 동 단계가 아니어도 경계와 이름을 잠깐 강조해 보여준다.
     */
    function applyFeature(feature, show, style, count, labelMode, focused, labelText, tone) {
        if (show) {
            ensurePolygons(feature).forEach(polygon => {
                polygon.setOptions(style);
                if (polygon.getMap() !== map) polygon.setMap(map);
            });
            const overlay = ensureLabel(feature);
            const zero = labelMode === 'zero';
            const hide = labelMode === 'hide' && labelText == null;
            const countEl = feature.labelEl.querySelector('.area-count');
            if (countEl) {
                countEl.textContent = labelText != null
                    ? labelText
                    : ((hide || zero) ? '' : (count > 0 ? `${count}건` : ''));
            }
            if (labelText != null) feature.labelEl.dataset.tone = tone || 'flat';
            else delete feature.labelEl.dataset.tone;
            feature.labelEl.classList.toggle('zero', zero && !focused);
            feature.labelEl.classList.toggle('focus', !!focused);
            feature.labelEl.style.opacity = hide && !focused ? '0' : '1';
            if (overlay.getMap() !== map) overlay.setMap(map);
        } else {
            feature.polygons.forEach(polygon => polygon.setMap(null));
            if (feature.labelOverlay) feature.labelOverlay.setMap(null);
        }
        feature.shown = show;
        feature.currentStyle = style;
    }

    // 검색으로 이동한 구/동을 6초 동안 오렌지 테두리로 강조한다(지도 idle마다 다시 칠해진다).
    function focusFeature(feature) {
        focusedFeature = feature || null;
        if (focusTimer) { clearTimeout(focusTimer); focusTimer = null; }
        if (!focusedFeature) return;
        focusTimer = setTimeout(() => {
            focusedFeature = null;
            focusTimer = null;
            updateChoropleth();
        }, FOCUS_DURATION_MS);
    }

    function isFocused(feature) {
        return !!focusedFeature && feature === focusedFeature;
    }

    // 폴리곤을 누르면 구역 전체에 맞추지 않고 클릭한 지점 쪽으로 줌인한다.
    // 화성시·남양주시처럼 넓은 경기도 시를 눌렀을 때 setBounds가 오히려 줌아웃시키던 문제.
    function zoomToFeature(feature, latLng) {
        const level = map.getLevel();
        const target = latLng || new kakao.maps.LatLng(feature.centroid[0], feature.centroid[1]);
        // 현재 레벨보다 2단계 확대(레벨 2 이하에서는 더 이상 확대하지 않는다), 절대 줌아웃 금지.
        // 확대인지 헷갈리지 않게 220ms의 빠른 애니메이션으로 줌인한다.
        const targetLevel = Math.min(level, Math.max(2, level - 2));
        map.setLevel(targetLevel, { anchor: target, animate: { duration: 220 } });
    }

    // 카카오 레벨은 작을수록 확대다. 멀리서(레벨 큼)는 색을 진하게, 확대할수록 옅게 해서
    // 개별 핀 화면으로 넘어갈 때 색이 갑자기 사라지지 않게 한다.
    function choroFadeFactor(level) {
        if (level >= DONG_MAX_LEVEL) return 1;
        const maxLevel = markerMaxLevel();
        if (level <= maxLevel) return 0;
        return (level - maxLevel) / (DONG_MAX_LEVEL - maxLevel);
    }

    function updateChoropleth() {
        if (!geoLoaded) return;
        const level = map.getLevel();
        const dongTier = level <= DONG_MAX_LEVEL;
        const markerTier = level <= markerMaxLevel();
        const isPermit = currentMode === 'permit';
        const changeView = isChangeView();
        const fade = choroFadeFactor(level);
        const view = padViewBounds();

        const statsSgg = P.sigunguStats(aggregatedCurrentData, LAWD_TO_SIGUNGU);
        const statsDong = P.dongStats(aggregatedCurrentData);
        const breaksSgg = P.computeHeatBreaks(Object.values(statsSgg));
        const breaksDong = P.computeHeatBreaks(Object.values(statsDong));

        const opacityFor = (base) => Math.max(
            CHORO_MIN_FILL_OPACITY,
            CHORO_MIN_FILL_OPACITY + (base - CHORO_MIN_FILL_OPACITY) * (markerTier ? 0 : fade));

        sigunguFeatures.forEach(feature => {
            const focused = isFocused(feature);
            const show = (focused || ((feature.isSeoul ? !dongTier : true) && boundsIntersect(feature.bounds, view)));
            // 허가 데이터는 서울 25개 구만 수집한다: 경기도는 회색으로 두고 숫자를 숨긴다.
            const permitOnlySeoul = isPermit && !feature.isSeoul;
            const count = permitOnlySeoul ? 0 : (statsSgg[feature.statKey] || 0);
            let fillColor;
            let baseFill;
            let labelMode;
            let labelText = null;
            let tone = 'flat';
            if (changeView) {
                // 등락률 모드: 건수 대신 30일 대비 등락률을 모든 축척에서 이름 밑에 보여준다.
                const pct = P.changeValue(changeIndex.gu[feature.statKey]);
                fillColor = P.changeColorScale(pct);
                baseFill = 0.58;
                labelMode = 'count';
                labelText = P.formatChangePct(pct);
                tone = P.changeDirection(pct);
            } else {
                fillColor = permitOnlySeoul ? '#e3e7ea' : P.choroColorScale(count, breaksSgg, currentMode);
                baseFill = permitOnlySeoul ? 0.5 : (count > 0 ? CHORO_BASE_FILL_OPACITY : CHORO_ZERO_FILL_OPACITY);
                labelMode = (permitOnlySeoul || count <= 0) ? 'hide' : 'count';
            }
            const style = {
                fillColor,
                fillOpacity: opacityFor(baseFill),
                strokeColor: focused ? FOCUS_STROKE : (markerTier ? '#95a5a6' : '#ffffff'),
                strokeWeight: focused ? 4 : (markerTier ? 2.5 : 2),
                strokeOpacity: focused ? 1 : 0.9,
            };
            if (focused) style.fillOpacity = Math.max(style.fillOpacity, 0.16);
            applyFeature(feature, show, style, count, labelMode, focused, labelText, tone);
        });

        dongFeatures.forEach(feature => {
            const focused = isFocused(feature);
            const show = (dongTier || focused) && boundsIntersect(feature.bounds, view);
            const count = statsDong[feature.statKey] || 0;
            let fillColor;
            let baseFill;
            let labelMode;
            let labelText = null;
            let tone = 'flat';
            if (changeView) {
                const pct = P.changeValue(changeIndex.dong[feature.statKey]);
                fillColor = P.changeColorScale(pct);
                baseFill = 0.58;
                labelMode = 'count';
                labelText = P.formatChangePct(pct);
                tone = P.changeDirection(pct);
            } else {
                fillColor = P.choroColorScale(count, breaksDong, currentMode);
                baseFill = count > 0 ? CHORO_BASE_FILL_OPACITY : CHORO_ZERO_FILL_OPACITY;
                labelMode = count > 0 ? 'count' : 'zero';
            }
            const style = {
                fillColor,
                fillOpacity: opacityFor(baseFill),
                strokeColor: focused ? FOCUS_STROKE : (markerTier ? '#95a5a6' : '#ffffff'),
                strokeWeight: focused ? 4 : (markerTier ? 2.5 : 1.5),
                strokeOpacity: focused ? 1 : 0.9,
            };
            if (focused) style.fillOpacity = Math.max(style.fillOpacity, 0.2);
            // 동은 개수가 많아 0건까지 건수까지 띄우면 겹친다: 0건은 건수 없이 이름만 연하게 남긴다.
            applyFeature(feature, show, style, count, labelMode, focused, labelText, tone);
        });

        renderChoroLegend(dongTier ? breaksDong : breaksSgg, dongTier);
    }

    // 색상 단계 범례(현재 모드·현재 단계 기준)
    function renderChoroLegend(breaks, dongTier) {
        const el = $('choroLegend');
        if (!el) return;
        if (isChangeView()) {
            // 등락률 모드: 7개 구간 칩 대신 -5% ~ 0% ~ +5% 연속 그라데이션 바 하나 + 보합(0%) 칩.
            const legend = P.changeLegend();
            el.innerHTML = `<span class="cl-title">가격변동률 · 최근 30일 vs 직전 30일</span>`
                + `<span class="cl-scale"><i class="cl-bar" style="background:${legend.gradient}"></i>`
                + `<span class="cl-ticks">${legend.ticks.map(tick => `<span>${escapeHtml(tick)}</span>`).join('')}</span></span>`
                + `<span class="cl-flat"><i style="background:${legend.flat}"></i>${escapeHtml(legend.flatLabel)}</span>`;
            el.hidden = false;
            el.dataset.mode = 'change';
            updateBottomStackHeight();
            return;
        }
        const unit = dongTier ? '동 단위' : '구 단위';
        const title = currentMode === 'permit' ? `토지허가 ${unit}` : `실거래 ${unit}`;
        const items = P.choroLegend(currentMode, breaks);
        el.innerHTML = `<span class="cl-title">${escapeHtml(title)}</span>`
            + items.map(item => `<span class="cl-item"><i style="background:${item.color}"></i>${escapeHtml(item.label)}</span>`).join('');
        el.hidden = false;
        el.dataset.mode = currentMode;
        updateBottomStackHeight();
    }

    // 범례 높이만큼 토스트를 위로 올려 겹치지 않게 한다.
    function updateBottomStackHeight() {
        const stack = $('mapStatus');
        if (!stack) return;
        const height = stack.offsetHeight || 0;
        document.body.style.setProperty('--bottom-stack-height', `${height}px`);
        // 범례가 펼쳐진 동안에는 하단 중앙 업데이트 배지를 범례 위로 올린다(글자 겹침 방지).
        const legend = $('choroLegend');
        const lift = (legend && !legend.hidden && !legendCollapsed) ? (legend.offsetHeight || 0) + 6 : 0;
        document.body.style.setProperty('--badge-lift', `${lift}px`);
    }

    // 범례 접기/펄치기: 접으면 '범례' 칩만 남고, 펄치면 가로로 스르륵 열린다(상태는 저장).
    function applyLegendCollapsed(collapsed, { persist = false } = {}) {
        legendCollapsed = !!collapsed;
        const stack = $('mapStatus');
        const btn = $('legendToggle');
        if (stack) stack.classList.toggle('legend-collapsed', legendCollapsed);
        if (btn) {
            btn.setAttribute('aria-expanded', legendCollapsed ? 'false' : 'true');
            btn.setAttribute('aria-label', legendCollapsed ? '범례 펄치기' : '범례 접기');
            const arrow = btn.querySelector('.lt-arrow');
            if (arrow) arrow.textContent = legendCollapsed ? '▶' : '◀';
        }
        updateBottomStackHeight();
        if (persist) saveState();
    }

    // -------------------- 마커 / 클러스터 -------------------- //
    const pinImageCache = new Map();
    // 시안 3 핀(슬림형): 위 흰 박스(대표 전용면적) + 아래 색 박스(실거래가) + 단지명 배지.
    // 132×96이 지도를 많이 가려 84×58로 줄였다(면적 기준 약 63% 축소, 앵커는 꼬리 끝).
    const PIN_WIDTH = 84;
    const PIN_HEIGHT = 58;
    const PIN_TIP_Y = 48;   // 좌표에 꽂히는 꼬리 끝
    // 단지명 라벨: 투명 글자 대신 흰 배경 + 마커 색 테두리 알약 배지로 지도 위에서도 선명하게.
    const LABEL_HEIGHT = 17;
    const LABEL_GAP = 4;
    const LABEL_PAD_X = 8;
    const LABEL_FONT_SIZE = 9.5;
    const LABEL_MAX_WIDTH = 168;
    const LABEL_FONT = "800 9.5px 'Pretendard','Malgun Gothic','Apple SD Gothic Neo',sans-serif";
    let labelMeasureCtx = null;

    function measureLabelWidth(text) {
        if (!labelMeasureCtx) labelMeasureCtx = document.createElement('canvas').getContext('2d');
        labelMeasureCtx.font = LABEL_FONT;
        return labelMeasureCtx.measureText(String(text || '')).width;
    }

    function labelBadgeWidth(text) {
        return Math.max(PIN_WIDTH, Math.min(LABEL_MAX_WIDTH, Math.ceil(measureLabelWidth(text)) + LABEL_PAD_X * 2));
    }

    function markerLabel(pt) {
        return P.pinContent(pt, currentMode, currentView).name || P.buildDisplayName(pt);
    }

    function pinImage(pt) {
        const content = P.pinContent(pt, currentMode, currentView);
        const theme = content.kind === 'change'
            ? (CHANGE_PIN_THEME[content.tone] || CHANGE_PIN_THEME.flat)
            : (PIN_THEME[content.kind] || PIN_THEME.trade);
        const signature = `${content.kind}|${content.tone || ''}|${content.top}|${content.main}|${content.name}`;
        if (pinImageCache.has(signature)) return pinImageCache.get(signature);

        const label = content.name || '';
        const width = label ? labelBadgeWidth(label) : PIN_WIDTH;
        const height = label ? PIN_TIP_Y + LABEL_GAP + LABEL_HEIGHT + 2 : PIN_HEIGHT;
        const left = (width - PIN_WIDTH) / 2;
        const cx = width / 2;
        const fontAttr = `font-family="'Pretendard','Malgun Gothic','Apple SD Gothic Neo',sans-serif"`;
        const badgeY = PIN_TIP_Y + LABEL_GAP;
        const badge = label
            ? `<rect x="0.9" y="${badgeY}" width="${width - 1.8}" height="${LABEL_HEIGHT - 1.8}" `
                + `rx="${(LABEL_HEIGHT - 1.8) / 2}" fill="#ffffff" stroke="${theme.body}" stroke-width="1.6" filter="url(#labelShadow)"/>`
                + `<text x="${cx}" y="${badgeY + LABEL_HEIGHT / 2 + 3.2}" text-anchor="middle" font-size="${LABEL_FONT_SIZE}" `
                + `font-weight="800" fill="#0f172a" ${fontAttr}>${escapeXml(label)}</text>`
            : '';

        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
            + `<defs><filter id="labelShadow" x="-30%" y="-60%" width="160%" height="260%">`
            + `<feDropShadow dx="0" dy="1" stdDeviation="1.1" flood-color="#0f172a" flood-opacity="0.32"/></filter></defs>`
            + `<g transform="translate(${left} 0)">`
            // 꼬리는 몸통에 가려지도록 먼저 그린다.
            + `<path d="M33 36 H51 L42 ${PIN_TIP_Y} Z" fill="${theme.body}" stroke="#ffffff" stroke-width="2" stroke-linejoin="round"/>`
            + `<path d="M11 3 H73 A6 6 0 0 1 79 9 V30 A6 6 0 0 1 73 36 H11 A6 6 0 0 1 5 30 V9 A6 6 0 0 1 11 3 Z" fill="${theme.body}" stroke="#ffffff" stroke-width="2"/>`
            + `<path d="M10 4 H74 A4.5 4.5 0 0 1 78.5 8.5 V18 H5.5 V8.5 A4.5 4.5 0 0 1 10 4 Z" fill="${theme.head}"/>`
            + `<text x="42" y="15.5" text-anchor="middle" font-size="10.5" font-weight="800" fill="${theme.headText}" ${fontAttr}>${escapeXml(content.top)}</text>`
            + `<text x="42" y="32.5" text-anchor="middle" font-size="12.5" font-weight="800" fill="${theme.bodyText}" ${fontAttr}>${escapeXml(content.main)}</text>`
            + `</g>`
            + badge
            + '</svg>';

        const image = new kakao.maps.MarkerImage(
            `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
            new kakao.maps.Size(width, height),
            { offset: new kakao.maps.Point(cx, PIN_TIP_Y), alt: `${P.buildDisplayName(pt)} ${content.top} ${content.main}` }
        );
        pinImageCache.set(signature, image);
        return image;
    }

    function decorateClusters(clusters) {
        const changeView = isChangeView();
        (clusters || []).forEach(cluster => {
            const markers = cluster.getMarkers ? (cluster.getMarkers() || []) : [];
            let total = 0;
            for (const marker of markers) total += (marker.__count || 0);
            const shown = total || markers.length;
            const overlay = cluster.getClusterMarker ? cluster.getClusterMarker() : null;
            const el = overlay && overlay.getContent ? overlay.getContent() : null;
            if (!el) return;
            if (el.dataset.total === String(shown) && el.dataset.mode === currentMode
                && el.dataset.view === currentView) return;   // 같으면 다시 그리지 않는다
            el.dataset.total = String(shown);
            el.dataset.mode = currentMode;
            el.dataset.view = currentView;

            // 등락률 모드: 속한 단지들의 거래량 가중 평균 등락률과 색(빨강/파랑/회색)
            let weightedPct = null;
            if (changeView) {
                let sum = 0;
                let weights = 0;
                markers.forEach(marker => {
                    // 비교 쌍이 없는('-') 단지는 평균에서 빼고, 모두 없으면 '-'로 보인다.
                    const pct = P.changeValue(marker.__changePct);
                    if (pct == null) return;
                    const weight = marker.__count || 1;
                    sum += pct * weight;
                    weights += weight;
                });
                weightedPct = weights ? sum / weights : null;
            }

            // 클러스터 말풍선은 SDK가 만든 오버레이 요소 자체를 카드로 만든다.
            // (별도 div를 absolute로 얹으면 기준 요소가 없어 위치가 어긋난다)
            // 시안 3 핀과 패밀리 룩: 위 흰 미니 라벨(N단지) + 아래 색 바디(거래 건수) + 꼬리.
            const tier = P.clusterTier(shown);
            const body = changeView
                ? P.changePinColor(weightedPct)
                : (CLUSTER_BODY_COLOR[currentMode] || CLUSTER_BODY_COLOR.trade);
            const size = tier === 'large' ? { w: 68, h: 46, label: 10, count: 14 }
                : (tier === 'medium' ? { w: 60, h: 42, label: 9.5, count: 13 }
                : { w: 52, h: 38, label: 9, count: 12 });
            const style = el.style;
            el.innerHTML = `<span class="cl-gu">${markers.length}개 단지</span>`
                + `<span class="cl-count">${changeView ? escapeHtml(P.formatChangePct(weightedPct)) : shown + '건'}</span>`
                + `<i class="cl-tail"></i>`;
            style.width = `${size.w}px`;
            style.height = `${size.h}px`;
            style.boxSizing = 'border-box';
            style.borderRadius = '10px';
            style.border = '2px solid #ffffff';
            style.display = 'flex';
            style.flexDirection = 'column';
            style.alignItems = 'stretch';
            style.justifyContent = 'center';
            style.fontWeight = '800';
            style.lineHeight = '1';
            style.background = body;
            style.color = '#ffffff';
            style.boxShadow = '0 6px 16px rgba(15, 23, 42, 0.28)';
            style.position = 'relative';
            style.overflow = 'visible';
            const labelEl = el.querySelector('.cl-gu');
            const countEl = el.querySelector('.cl-count');
            const tailEl = el.querySelector('.cl-tail');
            if (labelEl) {
                labelEl.style.fontSize = `${size.label}px`;
                labelEl.style.padding = '2px 3px 3px';
                labelEl.style.whiteSpace = 'nowrap';
            }
            if (countEl) {
                // '▲+1.5%'는 '12건'보다 길어 한 단계 작게 그린다.
                countEl.style.fontSize = `${changeView ? size.count - 1.5 : size.count}px`;
            }
            if (tailEl) tailEl.style.background = body;
            el.setAttribute('aria-label', changeView
                ? `클러스터: 단지 ${markers.length}곳, 평균 등락률 ${P.formatChangePct(weightedPct)}`
                : `클러스터: 단지 ${markers.length}곳, 거래 ${shown}건`);
        });
    }

    function ensureClusterer() {
        if (clusterer) return clusterer;
        clusterer = new kakao.maps.MarkerClusterer({
            map: null,
            averageCenter: true,
            minClusterSize: 2,
            gridSize: 90,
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
        marker.__changePct = pt.changePct == null ? null : Number(pt.changePct);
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
        if (!map || map.getLevel() > markerMaxLevel()) return;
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
        const maxMarkerLevel = markerMaxLevel();
        appliedMarkerMaxLevel = maxMarkerLevel;   // 폭 변경 감지 기준값(지금 적용된 임계)
        const markerTier = level <= maxMarkerLevel;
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

    // 화면 폭이 바뀌면(폰 회전·PC 창 크기 조절) 마커 전환 임계가 5↔4로 달라진다.
    // 카카오맵은 폭이 바뀌어도 idle을 보내지 않으므로, 임계가 실제로 달라졌을 때만 레이어를 다시 칠한다.
    let appliedMarkerMaxLevel = null;
    let breakpointTimer = null;
    function bindMarkerBreakpointResize() {
        window.addEventListener('resize', () => {
            if (breakpointTimer) clearTimeout(breakpointTimer);
            breakpointTimer = setTimeout(() => {
                breakpointTimer = null;
                if (!map) return;
                if (P.getMarkerMaxLevel(window.innerWidth) === appliedMarkerMaxLevel) return;
                updateLayers();
            }, 150);
        });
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
        aggregatedTradeData = P.aggregateData(
            P.filterByArea(P.filterByPrice(tradeRecords, priceMin, priceMax), areaMin, areaMax));
        const permitPeriod = P.effectivePermitPeriod(currentPeriod, permitSafeDays);
        aggregatedPermitData = P.aggregateData(P.filterByPeriod(allPermitData, permitLastUpdated, permitPeriod));
        tradeByKey = indexByKey(aggregatedTradeData);
        permitByKey = indexByKey(aggregatedPermitData);
    }

    // -------------------- 등락률 색인 -------------------- //
    function isChangeView() {
        return currentMode === 'trade' && currentView === 'change';
    }

    // 기준일: 데이터 최신 거래일(json.latest_deal_date가 있으면 그것, 없으면 실제 최신 거래일).
    function tradeReferenceDate() {
        if (tradeLatestDealDate) return tradeLatestDealDate;
        const metaDate = P.parseDateString(tradeMeta.latestDate);
        if (metaDate) {
            tradeLatestDealDate = metaDate;
            return tradeLatestDealDate;
        }
        let newest = null;
        allTradeData.forEach(item => {
            if (item.dateObj && (!newest || item.dateObj > newest)) newest = item.dateObj;
        });
        tradeLatestDealDate = newest || tradeLastUpdated;
        return tradeLatestDealDate;
    }

    /**
     * 단지·구·동 등락률 색인. 기간 버튼과는 무관하게 항상 '최근 30일 vs 직전 30일'로 비교한다
     * (7일 보기에서도 등락률이 0%로 주저앉지 않게). 금액·면적 필터만 반영한다.
     */
    function refreshChangeIndex() {
        if (!allTradeData.length) {
            changeIndex = { complex: {}, gu: {}, dong: {} };
            changeIndexKey = '';
            return;
        }
        const key = `${priceMin}|${priceMax}|${areaMin}|${areaMax}`;
        if (key === changeIndexKey) return;
        const base = P.aggregateData(P.filterByArea(P.filterByPrice(allTradeData, priceMin, priceMax), areaMin, areaMax));
        changeIndex = P.computeChangeIndex(base, tradeReferenceDate(), LAWD_TO_SIGUNGU);
        changeIndexKey = key;
    }

    // 필터를 통과한 단지들에 등락률을 붙인다(마커·클러스터·순위 행이 같은 값을 쓴다).
    function applyChangePcts() {
        const trade = currentMode === 'trade';
        aggregatedCurrentData.forEach(item => {
            if (!trade) { item.changePct = null; return; }
            // 비교 쌍이 없는 단지는 null로 둔다: 표시는 '-', 가격변동률순에선 맨 뒤.
            item.changePct = P.changeValue(changeIndex.complex[P.keyOf(item.lat, item.lng)]);
        });
    }

    function panelOpen(id) {
        const el = $(id);
        return !!el && el.classList.contains('show');
    }

    // -------------------- 단일 활성 패널 매니저 -------------------- //
    // 순위 · 검색 · 금액 팝오버 · 단지 상세는 한 번에 하나만 열린다.
    // (예전에는 서로를 닫지 않아 레이어가 겹치고 닫기 버튼이 가려졌다)
    const PANEL_IDS = { ranking: 'rankingPanel', search: 'searchResults', price: 'pricePanel', area: 'areaPanel', detail: 'detailCard' };

    function searchUiOpen() {
        return $('searchGroup').style.display === 'flex';
    }

    function closePanel(name) {
        if (name === 'ranking') {
            const panel = $('rankingPanel');
            if (panel) panel.classList.remove('show');
        } else if (name === 'price') {
            closePricePanel();
        } else if (name === 'area') {
            closeAreaPanel();
        } else if (name === 'search') {
            if (searchUiOpen()) closeSearchUI();
            else $('searchResults').style.display = 'none';
        } else if (name === 'detail') {
            closeDetail();
        }
    }

    /**
     * 지금 열 패널 하나만 남기고 나머지를 모두 닫는다.
     * keepRanking이면 랭킹 패널은 열린 채로 둔다 — 랭킹 목록에서 상세를 열 때
     * (상세 카드는 z 1200으로 랭킹 위에 얹힌다) ×로 상세만 닫으면 보던 순위가 그대로 남는다.
     */
    function activatePanel(name, { keepRanking = false } = {}) {
        Object.keys(PANEL_IDS).forEach(other => {
            if (other === name) return;
            if (keepRanking && other === 'ranking') return;
            closePanel(other);
        });
    }

    function closeMapPopovers() {
        // 지도 빈 곳을 눌렀을 때: 검색 결과·금액·면적 팝오버만 닫는다(상세 카드는 ×로 닫는다).
        closePanel('search');
        closePanel('price');
        closePanel('area');
        const panel = $('rankingPanel');
        if (panel) panel.classList.remove('show');
    }

    function refreshAfterFilterChange() {
        closeDetail();
        recomputeAggregates();
        aggregatedCurrentData = currentMode === 'trade' ? aggregatedTradeData : aggregatedPermitData;
        if (currentMode === 'trade') refreshChangeIndex();
        applyChangePcts();

        markerPointsByKey = {};
        aggregatedCurrentData.forEach(pt => { markerPointsByKey[P.keyOf(pt.lat, pt.lng)] = pt; });
        // 필터가 바뀌면 클러스터 숫자도 즉시 다시 계산돼야 한다(마커를 새로 만들고 clear).
        resetMarkers();

        applyViewUi();
        updateLastUpdatedLabel();
        updatePriceTrigger();
        updateAreaTrigger();
        updateNoticeBanner();
        updateLayers();
        if (panelOpen('rankingPanel')) {
            resetRankingPaging();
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
        // 허가 모드로 바뀌면 금액·등락률 정렬을 쓸 수 없다: 거래량순 내림차순으로 되돌린다.
        if (mode === 'permit') {
            rankSort = 'volume';
            rankDir = 'desc';
        }
        $('modeTrade').classList.toggle('active', mode === 'trade');
        $('modePermit').classList.toggle('active', mode === 'permit');
        $('modeTrade').setAttribute('aria-pressed', mode === 'trade' ? 'true' : 'false');
        $('modePermit').setAttribute('aria-pressed', mode === 'permit' ? 'true' : 'false');
        selectedDistrict = null;

        if (mode === 'permit' && P.priceFilterActive(priceMin, priceMax)) {
            showToast({ message: '토지거래허가 데이터에는 금액 정보가 없어 금액 필터를 적용하지 않습니다.' });
        }
        if (mode === 'permit' && P.areaFilterActive(areaMin, areaMax)) {
            showToast({ message: '토지거래허가 데이터에는 면적 정보가 없어 면적 필터를 적용하지 않습니다.' });
        }
        refreshAfterFilterChange();
        updateRankingTabsForMode();
        showUpdateBadge();
        return true;
    }

    // -------------------- 거래량 ↔ 등락률 전환 -------------------- //
    function applyViewUi() {
        const trade = currentMode === 'trade';
        const toggle = $('viewToggle');
        if (toggle) toggle.hidden = !trade;   // 허가 모드에는 등락률이 없다
        document.body.classList.toggle('has-view-toggle', trade);
        document.body.classList.toggle('view-mode-change', trade && currentView === 'change');
        document.querySelectorAll('#viewToggle .view-btn').forEach(btn => {
            const active = btn.dataset.view === currentView;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
    }

    function setView(view) {
        if (currentMode !== 'trade') {
            showToast({ message: '등락률은 실거래가 모드에서만 볼 수 있습니다.' });
            return;
        }
        const next = view === 'change' ? 'change' : 'count';
        if (next === currentView) return;
        currentView = next;
        refreshAfterFilterChange();
        showUpdateBadge();
        saveState();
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
        activatePanel('price');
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

    // -------------------- 면적(전용㎡) 필터 -------------------- //
    function updateAreaInputs() {
        const minEl = $('areaMinInput');
        const maxEl = $('areaMaxInput');
        if (!minEl || !maxEl) return;
        minEl.value = areaMin == null ? '' : areaMin;
        maxEl.value = areaMax == null ? '' : areaMax;
    }

    function updateAreaTrigger() {
        const btn = $('areaTrigger');
        const label = $('areaTriggerLabel');
        if (!btn || !label) return;
        const range = P.areaRangeLabel(areaMin, areaMax);
        label.textContent = range || '면적';
        btn.classList.toggle('active', !!range);
        btn.classList.toggle('not-applicable', currentMode === 'permit');
        btn.setAttribute('aria-expanded', panelOpen('areaPanel') ? 'true' : 'false');
        btn.title = currentMode === 'permit'
            ? '토지거래허가 데이터에는 면적 정보가 없습니다'
            : (range ? `${range} 거래만 표시 중 · 눌러서 변경` : '면적 범위 설정');
    }

    function openAreaPanel() {
        if (currentMode === 'permit') {
            showToast({ message: '토지거래허가 데이터에는 면적 정보가 없어 면적 필터를 적용할 수 없습니다.' });
            return;
        }
        if (panelOpen('areaPanel')) { closeAreaPanel(); return; }
        activatePanel('area');
        updateAreaInputs();
        $('areaPanel').classList.add('show');
        updateAreaTrigger();
    }

    function closeAreaPanel() {
        const panel = $('areaPanel');
        if (panel) panel.classList.remove('show');
        updateAreaTrigger();
    }

    function setAreaRange(min, max) {
        let lo = (typeof min === 'number' && isFinite(min) && min >= 0) ? min : null;
        let hi = (typeof max === 'number' && isFinite(max) && max > 0) ? max : null;
        if (lo != null && hi != null && lo > hi) { const tmp = lo; lo = hi; hi = tmp; }
        areaMin = lo;
        areaMax = hi;
        updateAreaInputs();
        closeAreaPanel();
        refreshAfterFilterChange();
        updateAreaTrigger();
    }

    function resetAreaFilter() {
        setAreaRange(null, null);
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
        activatePanel('search');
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

        // 단지 + 구 + 행정동을 한 목록에서 관련도순으로 찾는다.
        const results = P.searchEverything(activeRawData(), searchPlaces, query, searchLimit + 1);
        const counts = countsByKey();
        const statsSgg = P.sigunguStats(aggregatedCurrentData, LAWD_TO_SIGUNGU);
        const statsDong = P.dongStats(aggregatedCurrentData);
        container.innerHTML = '';

        if (!results.length) {
            container.innerHTML = `<div class="search-empty">'${escapeHtml(query)}' 검색 결과가 없습니다.</div>`;
            container.style.display = 'block';
            return;
        }

        results.slice(0, searchLimit).forEach(result => {
            const row = document.createElement('div');
            row.className = 'search-item';
            row.setAttribute('role', 'option');
            row.tabIndex = 0;

            if (result.type === 'complex') {
                const item = result.item;
                const count = counts[result.key] || 0;
                const aggregated = (currentMode === 'trade' ? tradeByKey : permitByKey)[result.key];
                const summary = aggregated ? P.pointSummary(aggregated) : null;
                const priceHtml = summary && summary.recentUk != null
                    ? `<span class="item-price">${escapeHtml(P.formatUk(summary.recentUk))}</span>`
                    : '';
                row.innerHTML = `
                    ${typeBadgeHtml('complex')}
                    <span class="item-text">
                        <span class="item-name">${escapeHtml(P.buildDisplayName(item))}</span>
                        <span class="item-addr">${escapeHtml(item.address)}</span>
                    </span>
                    <span class="item-value">
                        ${priceHtml}
                        <span class="item-count${count ? '' : ' zero'}">${currentPeriod}일 ${count}건</span>
                    </span>`;
                const go = () => moveToPoint(item);
                row.addEventListener('click', go);
                row.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
                container.appendChild(row);
                return;
            }

            const place = result.place;
            const isDong = result.type === 'dong';
            const count = isDong
                ? (statsDong[place.feature.statKey] || 0)
                : (statsSgg[place.feature.statKey] || 0);
            row.innerHTML = `
                ${typeBadgeHtml(result.type)}
                <span class="item-text">
                    <span class="item-name">${escapeHtml(place.name)}</span>
                    <span class="item-addr">${escapeHtml(place.sub || '')}${isDong ? ' 행정동' : ''}</span>
                </span>
                <span class="item-value">
                    <span class="item-count${count ? '' : ' zero'}">${currentPeriod}일 ${count}건</span>
                </span>`;
            const go = () => moveToArea(place.feature);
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

    function typeBadgeHtml(type) {
        const label = type === 'gu' ? '구' : (type === 'dong' ? '동' : '단지');
        return `<span class="type-badge ${type}" aria-label="${label} 단위">${label}</span>`;
    }

    /**
     * 구: 구 전체가 보이는 선에서 동 경계가 남는 레벨로 이동 + 경계 강조
     * 동: 동 중심으로 이동해 마커·동 라벨이 보이는 레벨로 줌인 + 경계 강조
     * 다른 레이어와 겹치지 않게 검색 결과·상세·순위 패널은 매니저 규칙대로 정리한다.
     */
    function moveToArea(feature) {
        if (!feature) return;
        closeSearchUI();
        focusFeature(feature);

        if (feature.kind === 'sigungu') {
            const b = feature.bounds;
            map.setBounds(new kakao.maps.LatLngBounds(
                new kakao.maps.LatLng(b.minLat, b.minLng),
                new kakao.maps.LatLng(b.maxLat, b.maxLng)));
            // 구 전체를 담으면 레벨이 멀어져 동 경계가 사라진다: 동 경계가 보이는 레벨까지만 준다.
            if (map.getLevel() > DONG_MAX_LEVEL) {
                map.setLevel(DONG_MAX_LEVEL, { animate: { duration: 220 } });
            }
            map.panTo(new kakao.maps.LatLng(feature.centroid[0], feature.centroid[1]), { animate: true });
        } else {
            const point = new kakao.maps.LatLng(feature.centroid[0], feature.centroid[1]);
            // 레벨을 먼저 확정하고(애니메이션 없이) 목표 지점으로 팬한다.
            // 두 동작을 동시에 애니메이션하면 서로 엇갈려 엉뚱한 곳에 내려놓는다
            // (예: 레벨 4에서 레벨 5로 줌아웃하며 다른 구로 이동).
            map.setLevel(markerMaxLevel());
            map.panTo(point, { animate: true });
        }
        updateLayers();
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
        focusFeature(null);   // 구/동을 강조해 둔 상태면 함께 끝낸다
        closeSearchUI();
        map.setLevel(markerMaxLevel(), { anchor: target });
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

        const areaActive = currentMode === 'trade' && P.areaFilterActive(areaMin, areaMax);
        const areaRange = P.areaRangeLabel(areaMin, areaMax);
        const inArea = P.filterByArea(inPeriod, areaMin, areaMax);
        if (areaActive && inPeriod.length && !inArea.length) {
            showToast({
                message: `${namePart}${areaRange} 범위 밖 거래만 있습니다 (기간 내 ${inPeriod.length}건${info.dateText ? ' · 최근 ' + info.dateText : ''})`,
                actions: [{ label: '면적 필터 초기화', onClick: () => { resetAreaFilter(); openDetail(key); } }],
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
        if (areaActive) {
            actions.push({ label: '면적 필터 초기화', onClick: () => { resetAreaFilter(); openDetail(key); } });
        }
        showToast({
            message: `${namePart}선택한 ${periodBefore}일${priceActive ? '·' + range : ''}${areaActive ? '·' + areaRange : ''} 조건에 거래가 없습니다`
                + (info.dateText ? ` (마지막 ${info.dateText})` : ''),
            actions,
        });
    }

    // -------------------- 순위 -------------------- //
    // 무한 스크롤: 처음 50개를 그리고, 스크롤이 바닥에 가까워지면 50개씩 이어 붙인다(누르는 버튼 없음).
    const RANK_PAGE = 50;
    const RANK_LOAD_MORE_OFFSET = 120;   // 바닥에서 120px 이내로 오면 다음 묶음을 붙인다
    let rankRowCache = { rows: [], rendered: 0 };
    let rankListEl = null;

    function resetRankingPaging() {
        rankRowCache = { rows: [], rendered: 0 };
        rankListEl = null;
    }

    function syncRankingTabsUi() {
        document.querySelectorAll('.ranking-tab').forEach(tab => {
            const active = tab.dataset.tab === currentTab;
            tab.classList.toggle('active', active);
            tab.setAttribute('aria-selected', active ? 'true' : 'false');
        });
    }

    function switchRankingTab(tabName) {
        currentTab = tabName;
        selectedDistrict = null;
        resetRankingPaging();
        syncRankingTabsUi();
        renderRankingContent();
    }

    // 토지거래허가는 서울 25개 구만 수집하므로 허가 모드에서는 경기도 탭을 숨긴다.
    function updateRankingTabsForMode() {
        const gyeonggiTab = document.querySelector('.ranking-tab[data-tab="district2"]');
        const hide = currentMode === 'permit';
        if (gyeonggiTab) {
            gyeonggiTab.style.display = hide ? 'none' : '';
            gyeonggiTab.setAttribute('aria-hidden', hide ? 'true' : 'false');
            gyeonggiTab.tabIndex = hide ? -1 : 0;
        }
        // 경기도 탭을 보다가 허가 모드로 오면 전체 순위로 되돌린다.
        if (hide && currentTab === 'district2') {
            currentTab = 'overall';
            selectedDistrict = null;
            syncRankingTabsUi();
            if (panelOpen('rankingPanel')) {
                resetRankingPaging();
                renderRankingContent();
            }
        }
    }

    function toggleRankingPanel(force) {
        const panel = $('rankingPanel');
        const shouldOpen = force != null ? force : !panel.classList.contains('show');
        if (shouldOpen) {
            activatePanel('ranking');
            panel.classList.add('show');
            $('rankingContent').scrollTop = 0;
            renderRankingContent();
        } else {
            panel.classList.remove('show');
        }
    }

    // 같은 버튼을 다시 누르면 내림차순 ↔ 오름차순을 전환하고,
    // 다른 버튼으로 바꿀 때는 항상 내림차순(많은 순/비싼 순/상승 순)부터 보여준다.
    function setRankSort(sort) {
        if (rankSort === sort) {
            rankDir = rankDir === 'desc' ? 'asc' : 'desc';
        } else {
            rankSort = sort;
            rankDir = 'desc';
        }
        resetRankingPaging();
        renderRankingContent();
        saveState();
    }

    function syncRankSortUi() {
        const bar = $('rankSort');
        if (!bar) return;
        const permitMode = currentMode === 'permit';
        // 허가 데이터에는 금액·등락률이 없다: 거래량순만 남긴다.
        if (permitMode && rankSort !== 'volume') {
            rankSort = 'volume';
            rankDir = 'desc';
        }
        bar.classList.toggle('permit-mode', permitMode);
        bar.dataset.dir = rankDir;
        bar.querySelectorAll('.rank-sort-btn').forEach(btn => {
            const active = btn.dataset.sort === rankSort;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
            const arrow = btn.querySelector('.sort-arrow');
            if (arrow) arrow.textContent = active ? (rankDir === 'asc' ? '▲' : '▼') : '';
            const label = btn.querySelector('span');
            if (label) {
                btn.setAttribute('aria-label', `${label.textContent}${active ? (rankDir === 'asc' ? ' 오름차순' : ' 내림차순') : ''} 정렬`);
            }
        });
    }

    // 순위·검색 행에 쓰는 우측 값(가격 / 건수·면적 / 등락률) HTML
    function rankValueHtml(item) {
        const summary = P.pointSummary(item);
        if (currentMode === 'permit') {
            return `<span class="rank-price permit">${item.count}건</span>`
                + `<span class="rank-sub">${summary.recentDate ? '최근 ' + escapeHtml(P.formatDate(summary.recentDate)) : ''}</span>`;
        }
        // 가격순에서는 행에 보이는 가격도 정렬 기준과 맞춘다(보이는 값과 순서가 어긋나지 않게).
        const priceSort = rankSort === 'price';
        const useMax = priceSort && rankDir !== 'asc' && summary.maxUk != null && summary.maxUk !== summary.recentUk;
        const useMin = priceSort && rankDir === 'asc' && summary.minUk != null && summary.minUk !== summary.recentUk;
        const uk = useMax ? summary.maxUk : (useMin ? summary.minUk : summary.recentUk);
        const price = uk != null ? P.formatUk(uk) : '—';
        const flag = useMax ? '<i class="rank-flag">최고</i>' : (useMin ? '<i class="rank-flag">최저</i>' : '');
        const sub = [summary.count + '건', summary.recentBandLabel].filter(Boolean).join(' · ');
        // 등락률이 없으면(비교 불가) '0%' 대신 '-'를 보인다.
        const changeText = P.formatChangePct(item.changePct);
        const changeHtml = `<span class="rank-change ${P.changeDirection(item.changePct)}">${escapeHtml(changeText)}</span>`;
        return `<span class="rank-price">${flag}${escapeHtml(price)}</span>`
            + `<span class="rank-sub">${escapeHtml(sub)}</span>`
            + changeHtml;
    }

    // 단지(좌표) 순위 행
    function buildPointRankRow(item, index, { top3 = true } = {}) {
        const li = document.createElement('li');
        li.className = 'rank-item';
        li.addEventListener('click', () => {
            // 랭킹 패널은 닫지 않는다: 상세 카드를 닫으면 보던 순위·스크롤로 그대로 돌아온다.
            const key = P.keyOf(item.lat, item.lng);
            map.setLevel(markerMaxLevel());
            map.panTo(latlng(item));
            openDetail(key, { fromRanking: true });
        });
        li.innerHTML = `
            <span class="rank-num ${top3 && index < 3 ? 'top3' : ''}">${index + 1}</span>
            <div class="rank-info">
                <span class="rank-name">${escapeHtml(P.buildDisplayName(item))}</span>
                <span class="rank-addr">${escapeHtml(item.address)}</span>
            </div>
            <div class="rank-value">${rankValueHtml(item)}</div>`;
        return li;
    }

    // 구(시군구) 순위 행: 고른 정렬 기준의 값을 우측에 보인다.
    //  · 거래량순: N건 + 등락률 / 가격순: 84㎡ 환산가 '32.4억' + '84건 · 평당 12,762만'
    //  · 가격변동률순: ▲+2.1%·▼-1.4%·-
    function buildDistrictRankRow(row, index) {
        const li = document.createElement('li');
        li.className = 'rank-item';
        li.addEventListener('click', () => {
            selectedDistrict = row.name;
            resetRankingPaging();
            renderRankingContent();
        });
        const countHtml = `<span class="rank-count">${row.count}건</span>`;
        // 허가 모드에는 등락률이 없다: 배지를 붙이지 않는다.
        const changePct = currentMode === 'trade' ? P.changeValue(row.changePct) : null;
        const changeHtml = `<span class="rank-change ${P.changeDirection(changePct)}">${escapeHtml(P.formatChangePct(changePct))}</span>`;
        let valueHtml;
        if (rankSort === 'price' && currentMode === 'trade') {
            // 주 표시는 국민평형(84㎡) 환산가, 보조줄에 건수와 평당가를 같이 보여준다.
            const priceSub = row.price84Uk == null
                ? `${row.count}건`
                : `${row.count}건 · ${escapeHtml(P.formatPyeongPrice(row.pyeongPrice))}`;
            valueHtml = `<span class="rank-value"><span class="rank-price">${escapeHtml(P.format84Price(row.price84Uk))}</span>`
                + `<span class="rank-sub">${priceSub}</span></span>`;
        } else if (rankSort === 'change' && currentMode === 'trade') {
            valueHtml = `<span class="rank-value">${changeHtml}<span class="rank-sub">${row.count}건</span></span>`;
        } else {
            valueHtml = countHtml + (currentMode === 'trade' ? changeHtml : '');
        }
        li.innerHTML = `
            <span class="rank-num ${index < 3 ? 'top3' : ''}">${index + 1}</span>
            <div class="rank-info"><span class="rank-name" style="font-size:16px;">${escapeHtml(row.name)}</span></div>
            ${valueHtml}`;
        return li;
    }

    // 현재 탭·정렬 기준의 행 전체(50개씩 잘라 그린다)
    function buildRankingRows() {
        if (currentTab === 'overall') {
            return P.sortPoints(aggregatedCurrentData, rankSort, rankDir).map((item, i) => buildPointRankRow(item, i));
        }
        const sidoPrefix = currentTab === 'district1' ? '11' : '41';
        if (selectedDistrict) {
            const districtData = P.sortPoints(aggregatedCurrentData.filter(item =>
                item.sggCd && String(item.sggCd).startsWith(sidoPrefix)
                && (LAWD_TO_SIGUNGU[item.sggCd] || '기타') === selectedDistrict), rankSort, rankDir);
            return districtData.map((item, i) => buildPointRankRow(item, i, { top3: false }));
        }
        // 구/시군구 목록 화면에서도 세 가지 정렬(거래량순·가격순·가격변동률순)과 ▼/▲가 작동한다.
        const districtPoints = aggregatedCurrentData.filter(item =>
            item.sggCd && String(item.sggCd).startsWith(sidoPrefix));
        const rows = P.districtRows(
            districtPoints,
            item => LAWD_TO_SIGUNGU[item.sggCd] || '기타',
            currentMode === 'trade' ? changeIndex.gu : null);
        return P.sortDistricts(rows, rankSort, rankDir)
            .map((row, idx) => buildDistrictRankRow(row, idx));
    }

    // 아직 그리지 않은 다음 50개를 목록 끝에 붙인다(스크롤 위치 유지).
    function appendRankRows() {
        if (!rankListEl) return 0;
        const rows = rankRowCache.rows;
        const from = rankRowCache.rendered;
        const to = Math.min(rows.length, from + RANK_PAGE);
        if (to <= from) return 0;
        const frag = document.createDocumentFragment();
        for (let i = from; i < to; i++) frag.appendChild(rows[i]);
        rankListEl.appendChild(frag);
        rankRowCache.rendered = to;
        return to - from;
    }

    function loadMoreRankRows() {
        if (!rankRowCache.rows.length) return false;
        if (rankRowCache.rendered >= rankRowCache.rows.length) return false;
        appendRankRows();
        renderRankFooter();
        return true;
    }

    // 구 상세는 모두 그렸을 때만 '전체 N곳'을 남긴다(끝을 알 수 있게).
    function renderRankFooter() {
        const container = $('rankingContent');
        if (!container) return;
        const existing = container.querySelector('.rank-footer');
        if (existing) existing.remove();
        if (currentTab === 'overall' || !selectedDistrict) return;
        if (rankRowCache.rendered < rankRowCache.rows.length) return;
        const note = document.createElement('div');
        note.className = 'detail-more-note rank-footer';
        note.textContent = `전체 ${rankRowCache.rows.length}곳`;
        container.appendChild(note);
    }

    // 스크롤이 바닥 120px 이내에 닿으면 다음 50개를 자동으로 붙인다.
    function onRankingScroll() {
        const container = $('rankingContent');
        const panel = $('rankingPanel');
        if (!container || !panel || !panel.classList.contains('show')) return;
        if (rankRowCache.rendered >= rankRowCache.rows.length) return;
        const nearBottom = container.scrollTop + container.clientHeight >= container.scrollHeight - RANK_LOAD_MORE_OFFSET;
        if (!nearBottom) return;
        loadMoreRankRows();
    }

    function renderRankingContent() {
        const container = $('rankingContent');
        container.innerHTML = '';
        resetRankingPaging();
        syncRankSortUi();

        if (!aggregatedCurrentData.length) {
            const empty = document.createElement('div');
            empty.className = 'ranking-empty';
            const conditions = [`${escapeHtml(currentPeriod)}일`];
            if (currentMode === 'trade' && P.priceFilterActive(priceMin, priceMax)) conditions.push(escapeHtml(P.priceRangeLabel(priceMin, priceMax)));
            if (currentMode === 'trade' && P.areaFilterActive(areaMin, areaMax)) conditions.push(escapeHtml(P.areaRangeLabel(areaMin, areaMax)));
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

        // 허가 모드에는 경기도 데이터가 없다: 탭이 숨겨진 상태로 남지 않게 전체 순위로 되돌린다.
        if (currentMode === 'permit' && currentTab === 'district2') {
            currentTab = 'overall';
            selectedDistrict = null;
            syncRankingTabsUi();
        }

        if (selectedDistrict && currentTab !== 'overall') {
            const header = document.createElement('div');
            header.className = 'back-btn-area';
            header.innerHTML = `<span style="margin-right:5px;">←</span> ${escapeHtml(selectedDistrict)} 전체 목록`;
            header.addEventListener('click', () => {
                selectedDistrict = null;
                resetRankingPaging();
                renderRankingContent();
            });
            container.appendChild(header);
        }

        rankListEl = document.createElement('ul');
        rankListEl.className = 'rank-list';
        container.appendChild(rankListEl);

        // 행을 전부 만들어 두고 50개씩 잘라 그린다(같은 조건의 스크롤은 이어 붙이기만 한다).
        rankRowCache = { rows: buildRankingRows(), rendered: 0 };
        appendRankRows();
        renderRankFooter();
        // 탭·정렬·필터가 바뀌면 목록은 처음부터 보여준다(이전 스크롤 위치가 남지 않게).
        container.scrollTop = 0;
    }

    // -------------------- 상세 카드 -------------------- //
    let detailArea = null;   // null = 전체, 숫자 = 평형대(묶기 ON이면 그룹 중심, OFF면 전용면적 구간)
    let clusterAreasOn = true;   // 비슷한 평형 묶기(기본 ON): 59.87/59.99/60㎡를 59㎡대 하나로

    // 선택한 평형(그룹 중심 또는 면적 구간)의 거래 내역만 남긴다.
    function historyForDetail(trade) {
        if (!trade) return [];
        if (clusterAreasOn) {
            const groups = P.clusterAreaGroups(trade.history.map(h => P.recordArea(h)));
            return P.filterHistoryByAreaGroup(trade.history, P.areaGroupByCenter(groups, detailArea));
        }
        return P.filterHistoryByArea(trade.history, detailArea);
    }

    // 선택한 평형의 표시명: 묶기 ON이면 그룹 라벨('60㎡대'), OFF면 면적 구간('60㎡').
    function detailAreaLabel(trade) {
        if (detailArea == null) return '';
        if (clusterAreasOn && trade) {
            const group = P.areaGroupByCenter(
                P.clusterAreaGroups(trade.history.map(h => P.recordArea(h))), detailArea);
            if (group) return group.label;
        }
        return P.formatBand(detailArea);
    }

    // fromRanking: 랭킹 목록의 단지 행에서 연 경우. 이때는 랭킹 패널을 닫지 않고
    // 상세 카드(z 1200)만 위에 얹는다 → ×로 상세를 닫으면 보던 탭·구·정렬·스크롤 그대로.
    // 지도 마커 클릭·검색 결과에서 열 때는 기존과 같이 랭킹 패널을 닫는다.
    function openDetail(key, { fromRanking = false } = {}) {
        const trade = tradeByKey[key];
        const permit = permitByKey[key];
        const source = trade || permit;
        if (!source) return;
        if (detailKey !== key) detailArea = null;
        detailKey = key;
        activatePanel('detail', { keepRanking: fromRanking });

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
        hideChartTip();
        detailKey = null;
        detailArea = null;
    }

    function renderDetailBody(key, trade, permit) {
        const sections = [];
        const note = (trade && P.priceFilterActive(priceMin, priceMax))
            ? `<div class="popup-filter-note">${escapeHtml(P.priceRangeLabel(priceMin, priceMax))} 거래만 표시</div>`
            : '';
        const areaNote = (trade && P.areaFilterActive(areaMin, areaMax))
            ? `<div class="popup-filter-note">${escapeHtml(P.areaRangeLabel(areaMin, areaMax))} 거래만 표시</div>`
            : '';
        const summary = buildDetailSummary(trade, permit);
        if (summary) sections.push(summary);
        const chips = buildAreaChips(trade);
        if (chips) sections.push(chips);
        const chart = buildPriceChart(trade, permit);
        if (chart) sections.push(chart);
        const history = buildCombinedHistorySection(trade, permit);
        if (history) sections.push(history);
        if (!sections.length) return `${note}${areaNote}<div class="detail-empty">이 기간에는 표시할 내역이 없습니다.</div>`;
        return note + areaNote + sections.join('');
    }

    function setDetailArea(value) {
        detailArea = (value == null || value === 'all') ? null : Number(value);
        if (!detailKey) return;
        $('detailBody').innerHTML = renderDetailBody(detailKey, tradeByKey[detailKey], permitByKey[detailKey]);
        hideChartTip();
    }

    // '비슷한 평형 묶기' 토글: 켜면 59㎡대·84㎡대처럼 묶고, 끄면 기존처럼 면적 구간별로
    function toggleClusterMode() {
        clusterAreasOn = !clusterAreasOn;
        detailArea = null;
        if (detailKey) {
            $('detailBody').innerHTML = renderDetailBody(detailKey, tradeByKey[detailKey], permitByKey[detailKey]);
        }
        saveState();
    }

    // 최근 실거래가 · 평당가 · 등락 · 기간 최고·최저 요약
    function buildDetailSummary(trade, permit) {
        if (trade) {
            const history = historyForDetail(trade);
            const s = P.summarizeTrades(history);
            if (!s.latest) return '<div class="detail-summary"><div class="ds-empty">이 기간에는 실거래가 없습니다.</div></div>';

            const bandLabel = P.formatBand(P.areaBand(s.latest.area));
            const delta = P.formatUkDelta(s.deltaUk);
            // 평형 탭을 고르면 요약 전체가 그 평형 기준으로 다시 계산된다.
            const areaScope = detailArea == null ? '' : `${detailAreaLabel(trade)} `;
            const prevLabel = detailArea != null
                ? '직전 동일 평형 대비'
                : (s.prev ? `직전 ${P.formatBand(P.areaBand(s.prev.area))} 대비` : '직전 거래 대비');
            const deltaHtml = delta
                ? `<b class="ds-delta ${s.deltaUk > 0 ? 'up' : 'down'}">${s.deltaUk > 0 ? '▲' : '▼'} ${escapeHtml(delta)}</b>`
                : '<b class="ds-delta flat">비교 거래 없음</b>';
            const meta = [
                P.formatDate(s.latest.date),
                s.latest.floor ? `${s.latest.floor}층` : '',
                `전용 ${P.formatArea(s.latest.area)}`,
            ].filter(Boolean).join(' · ');

            return `
                <div class="detail-summary" data-area-scope="${detailArea == null ? 'all' : escapeHtml(String(detailArea))}">
                    <div class="ds-head">
                        <span class="ds-label">최근 실거래${areaScope ? ` · ${escapeHtml(areaScope)}기준` : ''}</span>
                        <strong class="ds-price">${escapeHtml(P.formatUk(s.latest.uk))}</strong>
                        <span class="ds-band">${escapeHtml(bandLabel)}형</span>
                    </div>
                    <div class="ds-meta">${escapeHtml(meta)}</div>
                    <div class="ds-grid">
                        <div class="ds-stat"><span>전용 3.3㎡당</span><b>${escapeHtml(P.formatManwon(s.perPyeong))}</b></div>
                        <div class="ds-stat"><span>${escapeHtml(prevLabel)}</span>${deltaHtml}</div>
                        <div class="ds-stat"><span>기간 최고</span><b>${escapeHtml(P.formatUk(s.maxUk))}</b></div>
                        <div class="ds-stat"><span>기간 최저</span><b>${escapeHtml(P.formatUk(s.minUk))}</b></div>
                    </div>
                </div>`;
        }

        if (permit) {
            const latest = permit.history.map(h => P.parseDateString(h.date)).filter(Boolean).sort((a, b) => b - a)[0];
            const meta = latest
                ? `최근 허가 ${latest.getFullYear()}.${String(latest.getMonth() + 1).padStart(2, '0')}.${String(latest.getDate()).padStart(2, '0')}`
                : '허가 내역';
            return `
                <div class="detail-summary">
                    <div class="ds-head">
                        <span class="ds-label">토지거래허가</span>
                        <strong class="ds-price permit">${permit.count}건</strong>
                    </div>
                    <div class="ds-meta">${escapeHtml(meta)}</div>
                </div>`;
        }
        return '';
    }

    // 전용면적(평형)별 필터 탭
    function buildAreaChips(trade) {
        if (!trade) return '';
        const chips = [{ value: null, label: '전체', count: trade.count }];
        if (clusterAreasOn) {
            // 비슷한 평형끼리 묶는다: 59.87/59.99/60㎡ → '59㎡대' 탭 하나
            P.clusterAreaGroups(trade.history.map(h => P.recordArea(h))).forEach(group => {
                chips.push({
                    value: group.center,
                    label: group.label,
                    count: P.filterHistoryByAreaGroup(trade.history, group).length,
                });
            });
        } else {
            P.summarizeTrades(trade.history).areaBands.forEach(b => {
                chips.push({ value: b.band, label: b.label, count: b.count });
            });
        }
        if (chips.length < 2) return '';
        const html = chips.map(chip => {
            const active = (chip.value == null && detailArea == null)
                || (chip.value != null && detailArea != null && Math.abs(chip.value - detailArea) < 0.005);
            const value = chip.value == null ? 'all' : String(chip.value);
            return `<button type="button" class="area-chip${active ? ' active' : ''}" data-area="${value}" aria-pressed="${active ? 'true' : 'false'}">`
                + `${escapeHtml(chip.label)}<span>${chip.count}</span></button>`;
        }).join('');
        const toggle = `<button type="button" class="area-cluster-toggle${clusterAreasOn ? ' on' : ''}" id="clusterToggle" aria-pressed="${clusterAreasOn ? 'true' : 'false'}" title="3㎡ 이내 면적을 하나의 평형대로 묶거나 풉니다">`
            + `비슷한 평형 묶기 ${clusterAreasOn ? 'ON' : 'OFF'}</button>`;
        // 평형 칩은 요약 카드 바로 아래 첫 줄에 바로 보이게 두고, 묶기 토글은 그 아래 별도 줄에 둔다.
        // (토글을 같은 가로 스크롤 줄에 넣으면 100% 폭을 차지해 칩이 화면 밖으로 밀린다)
        return `<div class="detail-area-block">`
            + `<div class="detail-area-chips" role="group" aria-label="전용면적 필터">${html}</div>`
            + `<div class="area-cluster-row">${toggle}</div>`
            + `</div>`;
    }

    function buildCombinedHistorySection(trade, permit) {
        const tradeHistory = historyForDetail(trade);
        const permitHistory = detailArea == null && permit ? permit.history : [];
        const rows = [
            ...tradeHistory.map(h => ({ type: 'trade', date: h.date, h })),
            ...permitHistory.map(h => ({ type: 'permit', date: h.date, h })),
        ].sort((a, b) => String(b.date).localeCompare(String(a.date)));
        if (!rows.length) return '';

        const rowsHtml = rows.map(row => {
            if (row.type === 'trade') {
                const perPyeong = P.pricePerPyeong(row.h);
                return `
                    <li class="history-item">
                        <span class="history-icon history-icon-trade">₩</span>
                        <span class="history-detail">
                            <span class="history-main">${escapeHtml(P.formatUk(P.recordPriceUk(row.h)))}</span>
                            <span class="history-sub">${escapeHtml(row.h.excluUseAr)}㎡ · ${escapeHtml(row.h.floor)}층${perPyeong ? ' · 평당 ' + escapeHtml(P.formatManwon(perPyeong)) : ''}</span>
                        </span>
                        <span class="history-date">${P.formatDate(row.date)}</span>
                    </li>`;
            }
            return `
                <li class="history-item">
                    <span class="history-icon history-icon-permit">✓</span>
                    <span class="history-detail">
                        <span class="history-main">토지거래허가</span>
                        <span class="history-sub">허가 완료</span>
                    </span>
                    <span class="history-date">${P.formatDate(row.date)}</span>
                </li>`;
        }).join('');

        const tradeCount = tradeHistory.length;
        const permitCount = permitHistory.length;
        const title = detailArea == null
            ? `📋 전체 내역 ${tradeCount + permitCount}건 (실거래 ${tradeCount}건 · 허가 ${permitCount}건)`
            : `📋 ${detailAreaLabel(trade)} 내역 ${tradeCount}건`;
        return `
            <div class="popup-section">
                <div class="popup-section-title">${escapeHtml(title)}</div>
                <ul class="history-list">${rowsHtml}</ul>
            </div>`;
    }

    function groupTradePointsByArea(history) {
        const groups = {};
        history.forEach(h => {
            const d = P.parseDateString(h.date);
            if (!d) return;
            const area = h.excluUseAr || '기타';
            (groups[area] = groups[area] || []).push({ d, price: P.dealAmountToUk(h.dealAmount), h });
        });
        return Object.keys(groups)
            .sort((a, b) => parseFloat(a) - parseFloat(b))
            .map(area => ({ area, label: P.formatArea(parseFloat(area)), points: groups[area].sort((a, b) => a.d - b.d) }));
    }

    // '비슷한 평형 묶기'가 켜졌을 때: 평형대 그룹 하나가 그래프 선 하나로 합쳐진다.
    function clusterPointsByArea(history) {
        const groups = P.clusterAreaGroups((history || []).map(h => P.recordArea(h)));
        return groups
            .map(group => ({
                area: String(group.min),
                label: group.label,
                points: (history || [])
                    .filter(h => {
                        const a = P.recordArea(h);
                        return a != null && group.areas.some(v => Math.abs(v - a) < 0.005);
                    })
                    .map(h => ({ d: P.parseDateString(h.date), price: P.dealAmountToUk(h.dealAmount), h }))
                    .filter(p => p.d)
                    .sort((a, b) => a.d - b.d),
            }))
            .filter(group => group.points.length)
            .sort((a, b) => parseFloat(a.area) - parseFloat(b.area));
    }

    function buildTimeTicks(startDate, endDate) {
        const spanDays = Math.max(1, P.getDaysDiff(endDate, startDate));
        if (spanDays <= 50) {
            const ticks = [];
            const steps = 4;
            for (let i = 0; i <= steps; i++) {
                const t = new Date(startDate.getTime() + (spanDays * i / steps) * 86400000);
                ticks.push({ date: t, label: `${t.getMonth() + 1}/${t.getDate()}` });
            }
            return ticks;
        }
        const ticks = [];
        const cur = new Date(startDate.getFullYear(), startDate.getMonth(), 1);
        while (cur <= endDate) {
            if (cur >= startDate) ticks.push({ date: new Date(cur), label: `${cur.getMonth() + 1}월` });
            cur.setMonth(cur.getMonth() + 1);
        }
        return ticks.length ? ticks : [{ date: new Date(startDate), label: `${startDate.getMonth() + 1}월` }];
    }

    // 선택한 기간·면적의 실거래가는 꺾은선, 허가 건수는 막대로 겹쳐 보여준다.
    // 카드 너비에 꽉 차도록 viewBox + CSS width:100%로 그린다(예전 width=290 고정).
    const CHART_W = 320;
    const CHART_H = 172;
    const CHART_PAD = { left: 40, right: 30, top: 16, bottom: 26 };

    function buildPriceChart(trade, permit) {
        const chartLeft = CHART_PAD.left, chartRight = CHART_W - CHART_PAD.right;
        const chartTop = CHART_PAD.top, chartBottom = CHART_H - CHART_PAD.bottom;

        const now = tradeLastUpdatedText ? tradeLastUpdated : permitLastUpdated;
        const tradeHistory = historyForDetail(trade);
        const showPermit = !!permit && detailArea == null;

        let startDate;
        if (currentPeriod === 'all') {
            const allDates = [
                ...tradeHistory.map(h => P.parseDateString(h.date)),
                ...(showPermit ? permit.history.map(h => P.parseDateString(h.date)) : []),
            ].filter(Boolean);
            startDate = allDates.length ? new Date(Math.min.apply(null, allDates)) : new Date(now.getTime() - 60 * 86400000);
        } else {
            startDate = new Date(now);
            startDate.setDate(startDate.getDate() - parseInt(currentPeriod, 10));
        }
        const span = Math.max(1, now.getTime() - startDate.getTime());
        const xScale = d => chartLeft + ((d.getTime() - startDate.getTime()) / span) * (chartRight - chartLeft);

        const areaGroups = clusterAreasOn ? clusterPointsByArea(tradeHistory) : groupTradePointsByArea(tradeHistory);
        const allTradePoints = areaGroups.reduce((acc, g) => acc.concat(g.points), []);

        const permitByDay = {};
        (showPermit ? permit.history : []).forEach(h => {
            if (!P.parseDateString(h.date)) return;
            permitByDay[h.date] = (permitByDay[h.date] || 0) + 1;
        });
        const permitEntries = Object.keys(permitByDay)
            .map(dateStr => ({ d: P.parseDateString(dateStr), count: permitByDay[dateStr], dateStr }));
        if (!allTradePoints.length && !permitEntries.length) return '';

        const rawMinPrice = allTradePoints.length ? Math.min.apply(null, allTradePoints.map(p => p.price)) : 0;
        const rawMaxPrice = allTradePoints.length ? Math.max.apply(null, allTradePoints.map(p => p.price)) : 1;
        const priceRange = rawMaxPrice - rawMinPrice;
        const pricePadding = priceRange > 0 ? priceRange * 0.18 : Math.max(rawMaxPrice * 0.08, 0.2);
        const minPrice = Math.max(0, rawMinPrice - pricePadding);
        const maxPrice = rawMaxPrice + pricePadding;
        const priceSpan = Math.max(0.01, maxPrice - minPrice);
        const yPrice = price => chartBottom - ((price - minPrice) / priceSpan) * (chartBottom - chartTop);

        const rawMaxPermitCount = Math.max(0, ...permitEntries.map(p => p.count));
        const maxPermitCount = rawMaxPermitCount + 1;
        const yCount = count => chartBottom - (count / maxPermitCount) * (chartBottom - chartTop);
        const barWidth = 6;

        const gridLines = [0, 0.5, 1].map(frac => ({
            y: chartBottom - frac * (chartBottom - chartTop),
            price: minPrice + frac * priceSpan,
            count: Math.round(frac * maxPermitCount),
        }));
        const gridHtml = gridLines.map(g => `
            <line x1="${chartLeft}" y1="${g.y.toFixed(1)}" x2="${chartRight}" y2="${g.y.toFixed(1)}" stroke="#eef2f7" stroke-width="1" />
            <text x="${chartLeft - 6}" y="${(g.y + 3.4).toFixed(1)}" text-anchor="end" font-size="10" font-weight="600" fill="#94a3b8">${allTradePoints.length ? escapeXml(P.formatUk(g.price)) : ''}</text>
            <text x="${chartRight + 6}" y="${(g.y + 3.4).toFixed(1)}" text-anchor="start" font-size="10" font-weight="600" fill="#94a3b8">${showPermit && permitEntries.length ? g.count + '건' : ''}</text>
        `).join('');

        const monthHtml = buildTimeTicks(startDate, now).map(t => `
            <text x="${Math.min(chartRight, Math.max(chartLeft, xScale(t.date))).toFixed(1)}" y="${CHART_H - 8}" text-anchor="middle" font-size="10" font-weight="600" fill="#94a3b8">${t.label}</text>
        `).join('');

        const bars = permitEntries.map(p => {
            const x = xScale(p.d);
            const barTop = yCount(p.count);
            return `<g class="chart-point" data-chart-point data-date="${escapeXml(P.formatDate(p.dateStr))}" data-detail="토지거래허가" data-price="${p.count}건">`
                + `<rect x="${(x - barWidth / 2).toFixed(1)}" y="${barTop.toFixed(1)}" width="${barWidth}" height="${(chartBottom - barTop).toFixed(1)}" fill="#6366f1" opacity="0.35" rx="2" />`
                + `<rect x="${(x - barWidth / 2 - 4).toFixed(1)}" y="${chartTop}" width="${barWidth + 8}" height="${chartBottom - chartTop}" fill="transparent" />`
                + '</g>';
        }).join('');

        const lineGroups = areaGroups.map((group, i) => {
            const color = AREA_LINE_COLORS[i % AREA_LINE_COLORS.length];
            const path = group.points.map((p, j) => `${j === 0 ? 'M' : 'L'} ${xScale(p.d).toFixed(1)} ${yPrice(p.price).toFixed(1)}`).join(' ');
            const dots = group.points.map(p => {
                const dateText = P.formatDate(p.h.date);
                const detail = [`전용 ${P.formatArea(P.recordArea(p.h))}`, p.h.floor ? `${p.h.floor}층` : ''].filter(Boolean).join(' · ');
                const cx = xScale(p.d).toFixed(1), cy = yPrice(p.price).toFixed(1);
                return `<g class="chart-point" data-chart-point data-date="${escapeXml(dateText)}" data-detail="${escapeXml(detail)}" data-price="${escapeXml(P.formatUk(p.price))}">`
                    + `<circle cx="${cx}" cy="${cy}" r="11" fill="transparent" />`
                    + `<circle cx="${cx}" cy="${cy}" r="3.2" fill="${color}" stroke="#ffffff" stroke-width="1.5" />`
                    + '</g>';
            }).join('');
            const line = group.points.length > 1
                ? `<path d="${path}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" opacity="0.9" />`
                : '';
            return { color, line, dots, area: group.area };
        });

        const legendItems = [
            ...lineGroups.map(g => {
                const label = g.label || (isFinite(parseFloat(g.area)) ? P.formatArea(parseFloat(g.area)) : g.area);
                return `<span><i class="legend-dot" style="background:${g.color}"></i>${escapeHtml(label)}</span>`;
            }),
            showPermit && permitEntries.length ? '<span><i class="legend-dot legend-bar"></i>허가 건수</span>' : '',
        ].join('');

        const title = detailArea == null
            ? '📈 기간 내 변동 추이'
            : `📈 ${detailAreaLabel(trade)} 변동 추이`;

        return `
            <div class="popup-section">
                <div class="popup-section-title">${escapeHtml(title)}<span class="section-hint">점을 누르면 상세</span></div>
                <div class="chart-wrap">
                    <svg class="popup-chart" viewBox="0 0 ${CHART_W} ${CHART_H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="기간 내 가격 변동 추이 그래프">
                        ${gridHtml}
                        ${bars}
                        ${lineGroups.map(g => g.line).join('')}
                        ${lineGroups.map(g => g.dots).join('')}
                        ${monthHtml}
                    </svg>
                    <div class="chart-tip" hidden></div>
                </div>
                <div class="popup-chart-legend">${legendItems}</div>
            </div>`;
    }

    // -------------------- 차트 툴팁 -------------------- //
    function showChartTip(pointEl) {
        const wrap = pointEl.closest ? pointEl.closest('.chart-wrap') : null;
        if (!wrap) return;
        const tip = wrap.querySelector('.chart-tip');
        if (!tip) return;
        const detail = pointEl.getAttribute('data-detail') || '';
        const date = pointEl.getAttribute('data-date') || '';
        const price = pointEl.getAttribute('data-price') || '';
        tip.innerHTML = `<b>${escapeHtml(date)}</b>`
            + (detail ? `<span>${escapeHtml(detail)}</span>` : '')
            + `<strong>${escapeHtml(price)}</strong>`;
        tip.hidden = false;
        const wrapBox = wrap.getBoundingClientRect();
        const pointBox = pointEl.getBoundingClientRect();
        const x = pointBox.left - wrapBox.left + pointBox.width / 2;
        const y = pointBox.top - wrapBox.top;
        const below = y < 64;   // 위쪽 여백이 좁으면 점 아래에 띄운다
        tip.classList.toggle('below', below);
        tip.style.left = `${Math.max(52, Math.min(wrapBox.width - 52, x))}px`;
        tip.style.top = below
            ? `${Math.min(wrapBox.height - 8, pointBox.bottom - wrapBox.top + 6)}px`
            : `${Math.max(2, y - 8)}px`;
    }

    function hideChartTip() {
        document.querySelectorAll('#detailBody .chart-tip').forEach(tip => { tip.hidden = true; });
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
            updateBottomStackHeight();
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

    // 업데이트 배지는 항상 띄워 두지 않는다: 최초 로드·모드 전환에만 범례 위에 잠깐 보여주고
    // 서서히 사라진다(범례는 상시 표시).
    const BADGE_SHOW_MS = 4000;
    let badgeHideTimer = null;
    let badgeGoneTimer = null;

    function showUpdateBadge(duration = BADGE_SHOW_MS) {
        const el = $('last-updated');
        if (!el || el.style.display === 'none') { updateBottomStackHeight(); return; }
        if (badgeGoneTimer) { clearTimeout(badgeGoneTimer); badgeGoneTimer = null; }
        if (badgeHideTimer) clearTimeout(badgeHideTimer);
        el.classList.remove('fading');
        el.classList.add('show');
        updateBottomStackHeight();
        badgeHideTimer = setTimeout(hideUpdateBadge, duration);
    }

    function hideUpdateBadge() {
        if (badgeHideTimer) { clearTimeout(badgeHideTimer); badgeHideTimer = null; }
        const el = $('last-updated');
        if (!el) return;
        el.classList.add('fading');
        if (badgeGoneTimer) clearTimeout(badgeGoneTimer);
        badgeGoneTimer = setTimeout(() => {
            el.classList.remove('show', 'fading');
            badgeGoneTimer = null;
            updateBottomStackHeight();
        }, 320);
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

    // -------------------- 지도 확대·축소(우측 하단 현위치 버튼 위) -------------------- //
    function zoomLevelRange() {
        const min = typeof map.getMinLevel === 'function' ? map.getMinLevel() : 1;
        const max = typeof map.getMaxLevel === 'function' ? map.getMaxLevel() : 12;
        return { min, max };
    }

    function updateZoomButtons() {
        if (!map) return;
        const { min, max } = zoomLevelRange();
        const level = map.getLevel();
        const inBtn = $('zoomIn');
        const outBtn = $('zoomOut');
        if (inBtn) inBtn.disabled = level <= min;
        if (outBtn) outBtn.disabled = level >= max;
    }

    // 카카오 레벨은 숫자가 작을수록 확대다.
    function zoomBy(delta) {
        if (!map) return;
        const { min, max } = zoomLevelRange();
        const next = Math.min(max, Math.max(min, map.getLevel() + delta));
        if (next === map.getLevel()) return;
        map.setLevel(next, { animate: { duration: 180 } });
        updateZoomButtons();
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
            map.setLevel(markerMaxLevel(), { anchor: point });   // 핀이 보이는 레벨(모바일 5 / PC 4)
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
                areaMin, areaMax, clusterAreasOn, legendCollapsed,
                view: currentView, rankSort, rankDir,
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
        document.querySelectorAll('#rankSort .rank-sort-btn').forEach(btn => {
            btn.addEventListener('click', () => setRankSort(btn.dataset.sort));
        });

        $('modeTrade').addEventListener('click', () => setMode('trade'));
        $('modePermit').addEventListener('click', () => setMode('permit'));
        document.querySelectorAll('#viewToggle .view-btn').forEach(btn => {
            btn.addEventListener('click', () => setView(btn.dataset.view));
        });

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
            // 금액 패널과 면적 패널이 같은 .price-chip 클래스를 쓴다: 소속 패널로 구분한다.
            const applyRange = chip.closest('#areaPanel') ? setAreaRange : setPriceRange;
            chip.addEventListener('click', () => {
                const min = chip.dataset.min === '' ? null : parseFloat(chip.dataset.min);
                const max = chip.dataset.max === '' ? null : parseFloat(chip.dataset.max);
                applyRange(min, max);
            });
        });
        ['priceMinInput', 'priceMaxInput', 'areaMinInput', 'areaMaxInput'].forEach(id => {
            const el = $(id);
            if (!el) return;
            el.addEventListener('keydown', e => {
                if (e.key === 'Enter') { e.preventDefault(); $(id.startsWith('area') ? 'areaApply' : 'priceApply').click(); }
            });
        });

        $('areaTrigger').addEventListener('click', openAreaPanel);
        $('areaApply').addEventListener('click', () => {
            const minEl = $('areaMinInput');
            const maxEl = $('areaMaxInput');
            const min = minEl && minEl.value.trim() !== '' ? parseFloat(minEl.value) : null;
            const max = maxEl && maxEl.value.trim() !== '' ? parseFloat(maxEl.value) : null;
            setAreaRange(min, max);
        });
        $('areaReset').addEventListener('click', resetAreaFilter);

        $('searchTrigger').addEventListener('click', openSearchUI);
        $('searchClose').addEventListener('click', closeSearchUI);
        $('searchInput').addEventListener('input', e => {
            searchLimit = SEARCH_PAGE;
            renderSearchResults(e.target.value.trim());
        });

        $('gpsBtn').addEventListener('click', moveToCurrentLocation);
        $('zoomIn').addEventListener('click', () => zoomBy(-1));
        $('zoomOut').addEventListener('click', () => zoomBy(1));
        $('detailClose').addEventListener('click', closeDetail);
        $('legendToggle').addEventListener('click', () => applyLegendCollapsed(!legendCollapsed, { persist: true }));
        // 순위 목록 무한 스크롤(바닥 근처에서 다음 50개)
        $('rankingContent').addEventListener('scroll', onRankingScroll, { passive: true });

        // 상세 카드 안: 면적 탭과 차트 툴팁(마우스·터치 모두)
        const detailBody = $('detailBody');
        detailBody.addEventListener('click', e => {
            const chip = e.target.closest('.area-chip');
            if (chip) { setDetailArea(chip.dataset.area); return; }
            const cluster = e.target.closest('.area-cluster-toggle');
            if (cluster) { toggleClusterMode(); return; }
            const point = e.target.closest('[data-chart-point]');
            if (point) { showChartTip(point); return; }
            hideChartTip();
        });
        detailBody.addEventListener('pointerover', e => {
            const point = e.target.closest('[data-chart-point]');
            if (point) showChartTip(point);
        });
        detailBody.addEventListener('pointerout', e => {
            const point = e.target.closest('[data-chart-point]');
            if (point) hideChartTip();
        });

        document.addEventListener('keydown', e => {
            if (e.key !== 'Escape') return;
            if (panelOpen('detailCard')) closeDetail();
            else if (panelOpen('rankingPanel')) toggleRankingPanel(false);
            else if (panelOpen('pricePanel')) closePricePanel();
            else if (panelOpen('areaPanel')) closeAreaPanel();
            else if (searchUiOpen()) closeSearchUI();
        });

        // 지도 클릭/드래그 중에는 열린 패널을 닫아 시야를 가리지 않게 한다.
        kakao.maps.event.addListener(map, 'dragstart', () => { closePricePanel(); closeAreaPanel(); });
        kakao.maps.event.addListener(map, 'click', closeMapPopovers);
        kakao.maps.event.addListener(map, 'idle', () => updateLayers());
        kakao.maps.event.addListener(map, 'zoom_changed', updateZoomButtons);

        // 폰 회전·창 크기 변경으로 마커 전환 임계(모바일 5 / PC 4)가 달라지면 그 레벨을 다시 칠한다.
        bindMarkerBreakpointResize();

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
        updateZoomButtons();   // 확대·축소 버튼은 우리가 우측 하단에 직접 둔다(카카오 기본 컨트롤 미사용)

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
            areaMin = typeof saved.areaMin === 'number' ? saved.areaMin : null;
            areaMax = typeof saved.areaMax === 'number' ? saved.areaMax : null;
            clusterAreasOn = saved.clusterAreasOn !== false;   // 기본 ON
            // 거래량/등락률 보기·순위 정렬도 마지막 상태를 이어 쓴다.
            currentView = saved.view === 'change' ? 'change' : 'count';
            if (['volume', 'price', 'change'].includes(String(saved.rankSort))) rankSort = String(saved.rankSort);
            rankDir = saved.rankDir === 'asc' ? 'asc' : 'desc';
            updatePriceInputs();
            updateAreaInputs();
        }
        const period = saved && ['90', '60', '30', '7'].includes(String(saved.period)) ? String(saved.period) : '60';
        const mode = saved && saved.mode === 'permit' ? 'permit' : 'trade';

        // 범례 접힘 상태 복원(기본 펼침)
        applyLegendCollapsed(saved ? saved.legendCollapsed === true : false);

        setPeriod(period);
        if (mode === 'permit') await setMode('permit', { silent: true });
        showUpdateBadge();   // 최초 로드: 업데이트 배지를 범례 위에 잠깐 보여준다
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
