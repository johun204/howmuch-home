/**
 * 얼마집(howmuch-home) 순수 함수 모음.
 *
 * 지도·DOM과 무관한 계산(기간/금액 필터, 집계, 초성 검색, 코로플레스 색)만 여기에 모은다.
 * 브라우저에서는 window.HowmuchPure 로, Node 테스트에서는 require('./pure.js') 로 쓴다.
 */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.HowmuchPure = api;
})(typeof window !== 'undefined' ? window : null, function () {
    'use strict';

    // -------------------- 좌표 / 날짜 -------------------- //
    function keyOf(lat, lng) {
        return `${parseFloat(lat).toFixed(6)}|${parseFloat(lng).toFixed(6)}`;
    }

    function parseDateString(dateStr) {
        if (!dateStr || String(dateStr).length !== 8) return null;
        const text = String(dateStr);
        const y = parseInt(text.substring(0, 4), 10);
        const m = parseInt(text.substring(4, 6), 10) - 1;
        const d = parseInt(text.substring(6, 8), 10);
        if (!y || isNaN(m) || isNaN(d)) return null;
        return new Date(y, m, d);
    }

    function formatDate(str) {
        if (!str || String(str).length !== 8) return str;
        const text = String(str);
        return `${text.substring(0, 4)}.${text.substring(4, 6)}.${text.substring(6, 8)}`;
    }

    function getDaysDiff(d1, d2) {
        return Math.floor((d1.getTime() - d2.getTime()) / 86400000);
    }

    // '2026-12-13 21:17:12' (KST) -> '12/13 21:17'
    function shortDateTime(text) {
        if (!text || String(text).length < 16) return text || '';
        const t = String(text);
        return `${t.slice(5, 7)}/${t.slice(8, 10)} ${t.slice(11, 16)}`;
    }

    function kstTextToDate(text) {
        if (!text) return null;
        const d = new Date(String(text).replace(' ', 'T') + '+09:00');
        return isNaN(d.getTime()) ? null : d;
    }

    function hoursSinceText(text, nowMs) {
        const d = kstTextToDate(text);
        if (!d) return null;
        return Math.max(0, Math.floor(((nowMs || Date.now()) - d.getTime()) / 3600000));
    }

    function daysSinceDateString(dateStr, nowMs) {
        const d = parseDateString(dateStr);
        if (!d) return null;
        return Math.max(0, Math.floor(((nowMs || Date.now()) - d.getTime()) / 86400000));
    }

    // 선택한 기간(90/60/30/7일) 안의 레코드만 남긴다.
    function filterByPeriod(data, referenceDate, period) {
        if (period === 'all') return data;
        const daysLimit = parseInt(period, 10);
        if (!isFinite(daysLimit)) return data;
        return data.filter(item => {
            if (!item.dateObj) return false;
            const diff = getDaysDiff(referenceDate, item.dateObj);
            return diff >= 0 && diff <= daysLimit;
        });
    }

    // 수집 범위(covered_from) 안에서 실제로 확보된 일수. 90일을 골라도 데이터가 그만큼
    // 없으면 화면이 "거래 급감"처럼 보이므로, 실제 범위를 함께 표시하는 데 쓴다.
    function coveredDays(coveredFrom, referenceDate) {
        const start = parseDateString(coveredFrom);
        if (!start || !referenceDate) return null;
        return Math.max(0, getDaysDiff(referenceDate, start));
    }

    // -------------------- 금액(억원) -------------------- //
    function dealAmountToUk(value) {
        const num = Number(String(value == null ? '' : value).replace(/,/g, ''));
        if (!isFinite(num)) return 0;
        return Number((num / 10000).toFixed(2)); // 만원 -> 억
    }

    function formatToUk(value) {
        return dealAmountToUk(value) + '억';
    }

    function recordPriceUk(item) {
        if (!item || item.dealAmount == null) return null;
        const num = Number(String(item.dealAmount).replace(/[^0-9.]/g, ''));
        if (!isFinite(num) || num <= 0) return null;
        return num / 10000;
    }

    function priceFilterActive(min, max) {
        return min != null || max != null;
    }

    function filterByPrice(data, min, max) {
        if (!priceFilterActive(min, max)) return data;
        return data.filter(item => {
            const uk = recordPriceUk(item);
            if (uk == null) return false;   // 금액을 모르는 건은 금액 조건에서 제외
            if (min != null && uk < min) return false;
            if (max != null && uk > max) return false;
            return true;
        });
    }

    function formatEok(value) {
        return Number.isInteger(value) ? String(value) : Number(value).toFixed(1);
    }

    function priceRangeLabel(min, max) {
        if (!priceFilterActive(min, max)) return '';
        if (min != null && max != null) return `${formatEok(min)}~${formatEok(max)}억`;
        if (min != null) return `${formatEok(min)}억 이상`;
        return `${formatEok(max)}억 이하`;
    }

    // -------------------- 면적 / 가격 표기 -------------------- //
    const PYEONG_M2 = 3.305785;   // 1평 = 3.305785㎡

    function recordArea(item) {
        if (!item) return null;
        const n = Number(String(item.excluUseAr == null ? '' : item.excluUseAr).replace(/[^0-9.]/g, ''));
        return isFinite(n) && n > 0 ? n : null;
    }

    // 84.858 -> '84.86㎡' (정확한 전용면적 표기, 불필요한 0은 버린다)
    function formatArea(area) {
        if (area == null || !isFinite(area) || area <= 0) return '';
        const rounded = Math.round(area * 100) / 100;
        return `${Number.isInteger(rounded) ? rounded : String(rounded)}㎡`;
    }

    // 면적 탭·배지용 구간: 84.858㎡ -> 84, 59.97㎡ -> 59 (관행상 '84㎡형·59㎡형')
    function areaBand(area) {
        if (area == null || !isFinite(area) || area <= 0) return null;
        return Math.floor(area);
    }

    function formatBand(band) {
        return band == null || !isFinite(band) ? '' : `${band}㎡`;
    }

    function comma(n) {
        return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    }

    // 만원 단위 -> '6,116만'
    function formatManwon(value) {
        if (value == null || !isFinite(value)) return '-';
        return `${comma(value)}만`;
    }

    // 억 단위 -> '17.1억' / '9억'
    function formatUk(uk) {
        if (uk == null || !isFinite(uk)) return '-';
        const v = Math.round(uk * 10) / 10;
        return `${Number.isInteger(v) ? v : v.toFixed(1)}억`;
    }

    // 등락 표기: +1.2억 / -5,000만
    function formatUkDelta(delta) {
        if (delta == null || !isFinite(delta) || Math.abs(delta) < 0.005) return null;
        const sign = delta > 0 ? '+' : '-';
        const abs = Math.abs(delta);
        if (abs >= 0.995) {
            const v = Math.round(abs * 10) / 10;
            return `${sign}${Number.isInteger(v) ? v : v.toFixed(1)}억`;
        }
        return `${sign}${comma(Math.round(abs * 10000))}만`;
    }

    // 전용 3.3㎡(평)당 가격(만원). 157,000만원 / 84.858㎡ -> 6,116만
    function pricePerPyeong(item) {
        const area = recordArea(item);
        const uk = recordPriceUk(item);
        if (area == null || uk == null) return null;
        return Math.round((uk * 10000) / (area / PYEONG_M2));
    }

    /**
     * 한 단지의 거래 내역 요약: 최근 거래·직전 동일 면적 거래·등락·기간 최고/최저·면적 구간.
     * history는 aggregateData가 최신순으로 정렬해 둔다.
     */
    function summarizeTrades(history) {
        const rows = (history || [])
            .map(item => ({ item, date: parseDateString(item.date), area: recordArea(item), uk: recordPriceUk(item) }))
            .filter(row => row.date);
        rows.sort((a, b) => b.date - a.date || String(b.item.date).localeCompare(String(a.item.date)));

        const bands = {};
        rows.forEach(row => {
            const band = areaBand(row.area);
            if (band == null) return;
            bands[band] = (bands[band] || 0) + 1;
        });
        const areaBands = Object.keys(bands).map(Number).sort((a, b) => a - b)
            .map(band => ({ band, label: formatBand(band), count: bands[band] }));

        const priced = rows.filter(row => row.uk != null);
        if (!priced.length) {
            return { latest: null, prev: null, prevSameArea: null, deltaUk: null, minUk: null, maxUk: null, perPyeong: null, count: rows.length, areaBands };
        }
        const latest = priced[0];
        const prevSame = priced.slice(1).find(row => areaBand(row.area) === areaBand(latest.area)) || null;
        // 같은 면적 거래가 없으면 바로 직전 거래와 비교한다.
        const prev = prevSame || priced[1] || null;
        const prices = priced.map(row => row.uk);
        return {
            latest: { date: latest.item.date, area: latest.area, floor: latest.item.floor, uk: latest.uk },
            prev: prev ? { date: prev.item.date, area: prev.area, floor: prev.item.floor, uk: prev.uk, sameArea: !!prevSame } : null,
            prevSameArea: prevSame ? { date: prevSame.item.date, area: prevSame.area, floor: prevSame.item.floor, uk: prevSame.uk } : null,
            deltaUk: prev ? Number((latest.uk - prev.uk).toFixed(2)) : null,
            minUk: Math.min.apply(null, prices),
            maxUk: Math.max.apply(null, prices),
            perPyeong: pricePerPyeong(latest.item),
            count: rows.length,
            areaBands,
        };
    }

    // -------------------- 면적(전용㎡) 필터 -------------------- //
    function areaFilterActive(min, max) {
        return min != null || max != null;
    }

    // 전용면적(㎡) 범위로 거른다. 금액 필터처럼 면적을 모르는 건은 제외한다.
    function filterByArea(data, min, max) {
        if (!areaFilterActive(min, max)) return data;
        return data.filter(item => {
            const area = recordArea(item);
            if (area == null) return false;
            if (min != null && area < min) return false;
            if (max != null && area > max) return false;
            return true;
        });
    }

    function formatAreaNumber(value) {
        const n = Math.round(Number(value) * 10) / 10;
        return Number.isInteger(n) ? String(n) : n.toFixed(1);
    }

    function areaRangeLabel(min, max) {
        if (!areaFilterActive(min, max)) return '';
        if (min != null && max != null) return `${formatAreaNumber(min)}~${formatAreaNumber(max)}㎡`;
        if (min != null) return `${formatAreaNumber(min)}㎡ 이상`;
        return `${formatAreaNumber(max)}㎡ 이하`;
    }

    // -------------------- 평형대 클러스터링 -------------------- //
    // 59.87㎡·59.99㎡·60㎡처럼 소수점 차이가 같은 평형이 탭·그래프 선으로 쪼개지는 것을
    // 묶는다. 기준은 그룹 중심(최소~최대의 한가운데)에서 3㎡(약 1평) 이내.
    const AREA_CLUSTER_TOLERANCE = 3;

    /**
     * 전용면적 목록을 오름차순으로 묶어 평형대 그룹을 만든다.
     * 반환: [{ areas: [정확한 면적...], center, band, min, max, label }]
     * label은 한 면적이면 '84㎡', 여럿이면 '84㎡대'(58~61㎡ → 59㎡대, 82~86㎡ → 84㎡대).
     */
    function clusterAreaGroups(areas, tolerance) {
        const tol = tolerance == null ? AREA_CLUSTER_TOLERANCE : tolerance;
        const values = [...new Set((areas || [])
            .map(a => Number(a))
            .filter(a => isFinite(a) && a > 0))].sort((a, b) => a - b);
        const raw = [];
        let current = null;
        values.forEach(area => {
            if (!current) {
                current = { areas: [area] };
                raw.push(current);
                return;
            }
            const min = current.areas[0];
            const max = current.areas[current.areas.length - 1];
            const center = (Math.min(min, area) + Math.max(max, area)) / 2;
            const fits = current.areas.concat(area).every(a => Math.abs(a - center) <= tol + 1e-9);
            if (fits) current.areas.push(area);
            else {
                current = { areas: [area] };
                raw.push(current);
            }
        });
        return raw.map(group => {
            const center = group.areas.reduce((s, v) => s + v, 0) / group.areas.length;
            const band = Math.floor(center);
            return {
                areas: group.areas.slice(),
                center,
                band,
                min: group.areas[0],
                max: group.areas[group.areas.length - 1],
                label: group.areas.length === 1 ? formatBand(band) : `${formatBand(band)}대`,
            };
        });
    }

    // 면적이 속한 그룹을 찾는다(좌표·문자열 오차 없이 정확한 값 비교).
    function areaGroupOf(groups, area) {
        const value = Number(area);
        if (!isFinite(value)) return null;
        return (groups || []).find(group => group.areas.some(a => Math.abs(a - value) < 0.005)) || null;
    }

    // 탭이 들고 있는 그룹 식별자(center)로 그룹을 찾는다.
    // center는 그룹 면적의 평균이라 실제 면적 값이 아닐 수 있어 areaGroupOf로는 찾지 못한다.
    function areaGroupByCenter(groups, center) {
        const value = Number(center);
        if (!isFinite(value)) return null;
        return (groups || []).find(group => Math.abs(group.center - value) < 0.005) || null;
    }

    // 선택한 평형대 그룹의 거래만 남긴다(group은 clusterAreaGroups 결과).
    function filterHistoryByAreaGroup(history, group) {
        if (!group) return (history || []).slice();
        return (history || []).filter(item => {
            const area = recordArea(item);
            return area != null && group.areas.some(a => Math.abs(a - area) < 0.005);
        });
    }

    function filterHistoryByArea(history, band) {
        if (band == null) return history || [];
        return (history || []).filter(item => areaBand(recordArea(item)) === band);
    }

    function shorten(text, max) {
        const t = String(text == null ? '' : text);
        if (!max || t.length <= max) return t;
        return `${t.slice(0, max - 1)}…`;
    }

    // 지도 핀(시안 3: 정보 강조형)에 들어갈 문구
    function pinContent(point, mode, view) {
        const name = buildDisplayName(point);
        if (mode === 'permit') {
            return { kind: 'permit', top: '토지허가', main: `${point.count}건`, name: shorten(name, 11) };
        }
        const summary = summarizeTrades(point.history);
        const band = summary.latest ? areaBand(summary.latest.area) : null;
        // 등락률 모드: 핀 위 박스에만 ▲+2.1% / ▼-1.4% / - 를, 아래 배지는 거래량 모드와 같은 '단지명 (N건)'.
        if (view === 'change') {
            const pct = changeValue(point && point.changePct);
            const text = formatChangePct(pct);
            return {
                kind: 'change',
                tone: changeDirection(pct),
                top: text,
                main: summary.latest ? formatUk(summary.latest.uk) : `${point.count}건`,
                name: `${shorten(name, 10)} (${point.count}건)`,
            };
        }
        return {
            kind: 'trade',
            top: band != null ? formatBand(band) : '실거래',
            main: summary.latest ? formatUk(summary.latest.uk) : `${point.count}건`,
            name: `${shorten(name, 10)} (${point.count}건)`,
        };
    }

    // 순위·검색 행에 쓰는 요약(최근 거래가·최고가·최근 거래일)
    function pointSummary(point) {
        const summary = summarizeTrades(point && point.history);
        const history = (point && point.history) || [];
        // 허가 데이터는 금액이 없어 summarizeTrades가 최근 거래를 못 만든다: 날짜만 따로 찾는다.
        const dates = history.map(item => String(item.date == null ? '' : item.date))
            .filter(text => text.length === 8).sort();
        const recentDate = summary.latest ? summary.latest.date : (dates[dates.length - 1] || '');
        return {
            recentUk: summary.latest ? summary.latest.uk : null,
            recentAreaLabel: summary.latest && summary.latest.area != null ? formatArea(summary.latest.area) : '',
            recentBandLabel: summary.latest && summary.latest.area != null ? formatBand(areaBand(summary.latest.area)) : '',
            recentDate,
            maxUk: summary.maxUk,
            count: point ? point.count : 0,
        };
    }

    /**
     * 순위 정렬: volume(거래량순) / price(가격순) / change(가격변동률순) / recent(최근 거래 순).
     * dir은 'desc'(기본, 내림차순) 또는 'asc'(오름차순).
     * 값이 없는 항목(null)은 어느 방향에서든 뒤로 보낸다(가격변동률 '-' 항목은 항상 맨 아래).
     * 허가 데이터에는 금액·등락률이 없어 price/change는 건수 순으로 떨어진다.
     */
    function sortPoints(points, key, dir) {
        const list = (points || []).slice();
        const descending = dir !== 'asc';
        const summaries = new Map(list.map(point => [point, pointSummary(point)]));
        const countOf = point => Number(point && point.count) || 0;
        const priceOf = point => {
            const summary = summaries.get(point);
            return summary.maxUk == null ? null : summary.maxUk;
        };
        const changeOf = point => changeValue(point && point.changePct);
        const dateOf = point => summaries.get(point).recentDate || '';
        const byNumber = (a, b) => {
            if (a == null && b == null) return 0;
            if (a == null) return 1;
            if (b == null) return -1;
            return descending ? b - a : a - b;
        };
        list.sort((a, b) => {
            if (key === 'price') {
                const diff = byNumber(priceOf(a), priceOf(b));
                if (diff) return diff;
            } else if (key === 'change') {
                const diff = byNumber(changeOf(a), changeOf(b));
                if (diff) return diff;
            } else if (key === 'recent') {
                const diff = descending ? dateOf(b).localeCompare(dateOf(a)) : dateOf(a).localeCompare(dateOf(b));
                if (diff) return diff;
            } else {
                const diff = descending ? countOf(b) - countOf(a) : countOf(a) - countOf(b);
                if (diff) return diff;
            }
            return countOf(b) - countOf(a)
                || String(a.address || '').localeCompare(String(b.address || ''));
        });
        return list;
    }

    // -------------------- 구/시군구 목록 순위 -------------------- //
    /**
     * 구/시군구의 대표 평당가(만원): 기간 내 유효 거래의 평당가(거래가/전용면적*3.305785) 중앙값.
     * points는 이미 기간·금액·면적 필터를 통과한 단지들이다. 금액·면적이 없는 거래(허가 등)는 빼고,
     * 거래가 없으면 null(표시 '-'). 평균과 달리 거래 한두 건의 극단치(급매·프리미엄)에 흔들리지 않는다.
     */
    function medianPyeongPrice(points) {
        const values = [];
        (points || []).forEach(point => {
            (point && point.history || []).forEach(record => {
                const uk = recordPriceUk(record);
                const area = recordArea(record);
                if (uk == null || area == null) return;
                values.push((uk * 10000) / (area / PYEONG_M2));
            });
        });
        if (!values.length) return null;
        values.sort((a, b) => a - b);
        const mid = Math.floor(values.length / 2);
        const median = values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
        return Math.round(median);
    }

    /** 84㎡(국민평형) 환산가(억): 중앙 평당가 × (84 / 3.305785) → 만원 → 억 */
    function priceFor84Uk(pyeongPrice) {
        const num = Number(pyeongPrice);
        if (pyeongPrice == null || !isFinite(num) || num <= 0) return null;
        return Math.round((num * (84 / PYEONG_M2)) / 10000 * 100) / 100;
    }

    /** 평당가 표기: '평당 6,116만' (값이 없으면 '-') */
    function formatPyeongPrice(value) {
        const num = Number(value);
        if (value == null || !isFinite(num) || num <= 0) return '-';
        return `평당 ${formatManwon(num)}`;
    }

    /** 84㎡ 환산가 표기: '32.4억' (값이 없으면 '-') */
    function format84Price(uk) {
        const num = Number(uk);
        if (uk == null || !isFinite(num) || num <= 0) return '-';
        return `${(Math.round(num * 10) / 10).toFixed(1)}억`;
    }

    /**
     * 구/시군구 목록 한 줄: 거래 건수 · 중앙 평당가 · 84㎡ 환산가 · 등락률.
     * points는 지금 화면의 단지 목록(기간·금액·면적 필터 적용본),
     * nameOf는 단지 → 구 이름, changeByGu는 등락률 색인(구별)을 넘긴다.
     */
    function districtRows(points, nameOf, changeByGu) {
        const buckets = {};
        (points || []).forEach(point => {
            const name = typeof nameOf === 'function' ? nameOf(point) : null;
            if (!name) return;
            const bucket = buckets[name] || (buckets[name] = { name, count: 0, points: [] });
            bucket.count += Number(point && point.count) || 0;
            bucket.points.push(point);
        });
        return Object.keys(buckets).map(name => {
            const bucket = buckets[name];
            const pyeongPrice = medianPyeongPrice(bucket.points);
            return {
                name,
                count: bucket.count,
                pyeongPrice,
                price84Uk: priceFor84Uk(pyeongPrice),
                changePct: changeValue(changeByGu ? changeByGu[name] : null),
            };
        });
    }

    /**
     * 구/시군구 목록 정렬: volume(거래량) / price(중앙 평당가 = 84㎡ 환산가) / change(등락률).
     * 값이 없는 항목(null: 거래 없는 구의 평당가, 비교 불가 구의 '-')은
     * 내림·오름차순 모두 맨 뒤로 보낸다. 동률은 거래량 많은 순 → 이름 순.
     */
    function sortDistricts(rows, key, dir) {
        const list = (rows || []).slice();
        const descending = dir !== 'asc';
        const valueOf = row => {
            if (!row) return null;
            if (key === 'price') return row.pyeongPrice == null ? null : Number(row.pyeongPrice);
            if (key === 'change') return changeValue(row.changePct);
            return Number(row.count) || 0;
        };
        const byNumber = (a, b) => {
            if (a == null && b == null) return 0;
            if (a == null) return 1;
            if (b == null) return -1;
            return descending ? b - a : a - b;
        };
        list.sort((a, b) => {
            const diff = byNumber(valueOf(a), valueOf(b));
            if (diff) return diff;
            return (Number(b.count) || 0) - (Number(a.count) || 0)
                || String(a.name || '').localeCompare(String(b.name || ''));
        });
        return list;
    }
    // 허가 데이터의 구별 공통 조회기간(permitSafeDays)이 0/null이면 클램프하지 않는다.
    // 예전에는 Math.min(period, 0) = 0이 되어 지도가 하루치로 붕괴했다.
    function effectivePermitPeriod(period, safeDays) {
        if (period === 'all') return period;
        if (safeDays == null || !isFinite(safeDays) || safeDays <= 0) return period;
        const selected = parseInt(period, 10);
        if (!isFinite(selected)) return period;
        return String(Math.min(selected, safeDays));
    }

    // -------------------- 초성 검색 -------------------- //
    const CHOSUNG_LIST = ['ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ', 'ㅆ', 'ㅇ',
        'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
    const CHOSUNG_SET = new Set(CHOSUNG_LIST);

    function toChosung(str) {
        let result = '';
        for (const ch of String(str || '')) {
            const code = ch.charCodeAt(0) - 0xAC00;
            result += (code >= 0 && code <= 11171) ? CHOSUNG_LIST[Math.floor(code / 588)] : ch;
        }
        return result;
    }

    function isChosungOnly(str) {
        const text = String(str || '');
        return text.length > 0 && [...text].every(ch => CHOSUNG_SET.has(ch));
    }

    // -------------------- 검색: 정규화·질의 준비 -------------------- //
    // 공백·'아파트' 같은 표기 차이는 무시하고 비교한다('남가좌동 현대아파트' == '남가좌동현대').
    const SEARCH_SUFFIXES = ['아파트', '공동주택', '단지'];

    function compactSearchText(str) {
        let text = String(str || '').toLowerCase().replace(/\s+/g, '');
        for (const suffix of SEARCH_SUFFIXES) {
            if (text.length > suffix.length + 1 && text.endsWith(suffix)) {
                text = text.slice(0, -suffix.length);
                break;
            }
        }
        return text;
    }

    // 점수 띠(높을수록 정확). 구·동(place)과 단지(complex)가 같은 자를 쓰도록 한 곳에 모은다.
    const SEARCH_SCORE = {
        EXACT: 1000,          // 정규화 완전 일치
        PREFIX: 940,          // 접두사 일치
        NAME_SUB: 900,        // 단지명 연속 부분 일치(앞쪽일수록 가산)
        NAME_SPLIT: 830,      // 이름을 2~3조각으로 쪼개 모두 포함(어순 무관)
        COMBINED_SPLIT: 790,  // 단지명+주소를 합쳐 모든 조각 포함
        ADDRESS_SUB: 760,     // 주소(구·동) 연속 부분 일치
        WEAK_NAME: 460,       // 단지명 2글자 이상 부분 일치(긴 조각일수록 가산)
        WEAK_ADDRESS: 380,    // 주소 2글자 이상 부분 일치
        CHO_EXACT: 980,
        CHO_PREFIX: 940,
        CHO_SUB: 900,
        LABEL_PENALTY: 40,    // '마포구 아현동' 같은 전체 표기로만 걸린 경우
        SUB_PENALTY: 120,     // 상위 지역(시·도)으로만 걸린 경우
    };

    const SEARCH_QUERY_CACHE = new Map();

    /**
     * 질의를 한 번만 정규화해 둔다(타이핑할 때마다 단지 3만여 건을 훑기 때문).
     * splits: 띄어쓰기 없이 붙여 쓴 질의를 2~3조각으로 나눈 목록('상도힐스테이트' → ['상도','힐스테이트']).
     */
    function prepareQuery(raw) {
        const trimmed = String(raw || '').trim();
        const key = trimmed;
        const cached = SEARCH_QUERY_CACHE.get(key);
        if (cached) return cached;

        const chosung = isChosungOnly(trimmed);
        const compact = compactSearchText(trimmed);
        const splits = [];
        if (!chosung && compact.length >= 4) {
            for (let i = 2; i <= compact.length - 2; i++) {
                splits.push([compact.slice(0, i), compact.slice(i)]);
            }
            if (compact.length >= 6 && compact.length <= 11) {
                for (let i = 2; i <= compact.length - 4; i++) {
                    for (let j = i + 2; j <= compact.length - 2; j++) {
                        splits.push([compact.slice(0, i), compact.slice(i, j), compact.slice(j)]);
                    }
                }
            }
        }
        const prepared = { raw: trimmed, chosung, compact, splits: splits.slice(0, 48) };
        SEARCH_QUERY_CACHE.set(key, prepared);
        return prepared;
    }

    // 단지 하나의 비교용 문자열(단지명들 + 주소)은 항목별로 한 번만 만든다.
    const SEARCH_TARGET_CACHE = typeof WeakMap === 'function' ? new WeakMap() : new Map();

    function searchTargets(item) {
        const cached = SEARCH_TARGET_CACHE.get(item);
        if (cached) return cached;
        const names = [];
        [item.aptNm, item.place_name].forEach(raw => {
            const compacted = compactSearchText(raw);
            if (compacted && !names.includes(compacted)) names.push(compacted);
        });
        const address = compactSearchText(item.address);
        const target = { names, address, merged: names.join('') + address };
        SEARCH_TARGET_CACHE.set(item, target);
        return target;
    }

    // 연속 일치의 띠: 완전 일치 > 접두사 > 앞쪽 부분 일치(위치가 뒤로 갈수록 감점)
    function substringTier(target, needle) {
        if (!target || !needle) return -1;
        const at = target.indexOf(needle);
        if (at < 0) return -1;
        if (at === 0) return target.length === needle.length ? SEARCH_SCORE.EXACT : SEARCH_SCORE.PREFIX;
        return SEARCH_SCORE.NAME_SUB - Math.min(40, at * 4);
    }

    // 두 문자열의 최장 공통 연속 조각 길이(2글자 미만은 노이즈로 본다).
    function longestCommonRun(needle, target) {
        const n = String(needle || ''), t = String(target || '');
        const max = Math.min(n.length, t.length, 6);
        for (let len = max; len >= 2; len--) {
            for (let i = 0; i + len <= n.length; i++) {
                if (t.includes(n.slice(i, i + len))) return len;
            }
        }
        return 0;
    }

    // 붙여 쓴 질의를 조각내 모두 들어 있는지 본다('상도힐스테이트' → '힐스테이트'+'상도').
    function splitMatch(target, splits) {
        for (const parts of splits) {
            if (parts.every(part => target.includes(part))) return parts.length;
        }
        return 0;
    }

    // 단지명 일치 > 단지명 시작 > 단지명 포함 > 조각(어순 무관) 일치 > 주소 > 부분 일치 순.
    // 1글자만 우연히 겹치는 무관한 단지는 버리고, 같은 이름이면 짧은 쪽이 앞선다.
    function keywordScore(item, keyword) {
        const query = prepareQuery(keyword);
        if (!query.raw) return -1;
        const targets = searchTargets(item);

        if (query.chosung) {
            let best = -1;
            for (const name of targets.names) {
                const chosung = toChosung(name);
                if (chosung === query.raw) best = Math.max(best, SEARCH_SCORE.CHO_EXACT);
                else if (chosung.startsWith(query.raw)) best = Math.max(best, SEARCH_SCORE.CHO_PREFIX);
                else if (chosung.includes(query.raw)) best = Math.max(best, SEARCH_SCORE.CHO_SUB);
            }
            // 초성은 단지명에만 적용한다. 주소 초성까지 보면 '잠실로'의 ㅈㅅㄹ 때문에
            // 엉뚱한 단지(우장산롯데 등)가 섞인다.
            return best;
        }

        let best = -1;
        for (const name of targets.names) best = Math.max(best, substringTier(name, query.compact));
        if (best >= SEARCH_SCORE.PREFIX) return best;

        if (query.splits.length) {
            // 이름 안에서만 조각이 다 맞으면 더 정확한 일치로 본다.
            let nameParts = 0;
            for (const name of targets.names) nameParts = Math.max(nameParts, splitMatch(name, query.splits));
            if (nameParts) return Math.max(best, SEARCH_SCORE.NAME_SPLIT - (nameParts - 2) * 10);
            if (splitMatch(targets.merged, query.splits)) {
                return Math.max(best, SEARCH_SCORE.COMBINED_SPLIT);
            }
        }
        if (best >= 0) return best;

        if (targets.address) {
            const addressScore = substringTier(targets.address, query.compact);
            if (addressScore >= 0) {
                // 주소(구·동)로만 걸린 경우: 단지명 일치보다 낮게(최대 ADDRESS_SUB)
                return Math.max(SEARCH_SCORE.WEAK_ADDRESS,
                    Math.min(SEARCH_SCORE.ADDRESS_SUB, addressScore - 140));
            }
        }

        // 마지막 보루: 연속 일치만 인정한다(1~2글자 우연 일치는 노이즈).
        // 질의가 길수록 더 긴 조각을 요구해 '상도힐스테이트'에 '상도동삼성'이 끼지 않게 한다.
        const minRun = query.compact.length >= 5 ? 3 : 2;
        let run = 0;
        for (const name of targets.names) run = Math.max(run, longestCommonRun(query.compact, name));
        if (run >= minRun) return Math.max(best, SEARCH_SCORE.WEAK_NAME + run * 20);
        if (targets.address) {
            const addressRun = longestCommonRun(query.compact, targets.address);
            if (addressRun >= minRun) return Math.max(best, SEARCH_SCORE.WEAK_ADDRESS + addressRun * 10);
        }
        return best;
    }

    // 여러 낱말은 모두 만족해야 하고(AND), 점수는 합산한다.
    function searchScore(item, query) {
        const keywords = String(query || '').trim().split(/\s+/).filter(Boolean);
        if (!keywords.length) return -1;
        let total = 0;
        for (const kw of keywords) {
            const score = keywordScore(item, kw);
            if (score < 0) return -1;
            total += score;
        }
        return total;
    }

    /**
     * 검색 결과: 점수 높은 순 → 단지명이 짧은 순(정확한 이름 우선) → 주소 순.
     * 같은 좌표(단지)는 한 번만 남긴다.
     */
    function searchItems(data, query, limit) {
        const best = new Map();
        (data || []).forEach(item => {
            const score = searchScore(item, query);
            if (score < 0) return;
            if (!item.lat || !item.lng) return;
            const key = keyOf(item.lat, item.lng);
            const prev = best.get(key);
            const nameLength = buildDisplayName(item).length;
            if (!prev || score > prev.score || (score === prev.score && nameLength < prev.nameLength)) {
                best.set(key, { key, item, score, nameLength });
            }
        });
        const results = [...best.values()].sort((a, b) =>
            b.score - a.score ||
            a.nameLength - b.nameLength ||
            String(a.item.address).localeCompare(String(b.item.address)));
        return limit ? results.slice(0, limit) : results;
    }

    // -------------------- 행정동·구 통합 검색 -------------------- //
    // 검색 결과 행에 붙는 구분 배지 순서: 구 → 동 → 단지
    const TYPE_ORDER = { gu: 0, dong: 1, complex: 2 };

    function typeOrder(type) {
        return TYPE_ORDER[type] == null ? 9 : TYPE_ORDER[type];
    }

    // 구/동은 이름(마포구, 아현동)과 전체 표기(마포구 아현동)를 모두 본다.
    // 그래서 '마포구'로 검색하면 마포구 자체가 먼저, 이어서 마포구의 동들이 나온다.
    // 단지 검색과 같은 점수 띠(SEARCH_SCORE)를 쓰므로 '마포'에서 구와 단지가 동점이면
    // 구가 먼저 나온다(유형 순서).
    function placeKeywordScore(place, keyword) {
        const query = prepareQuery(keyword);
        if (!query.raw || !place) return -1;
        const name = compactSearchText(place.name);

        if (query.chosung) {
            const chosung = toChosung(name);
            if (chosung === query.raw) return SEARCH_SCORE.CHO_EXACT;
            if (chosung.startsWith(query.raw)) return SEARCH_SCORE.CHO_PREFIX;
            if (chosung.includes(query.raw)) return SEARCH_SCORE.CHO_SUB;
            return -1;
        }

        const direct = substringTier(name, query.compact);
        if (direct >= 0) return direct;

        const label = substringTier(compactSearchText(place.label), query.compact);
        if (label >= 0) return Math.max(1, Math.min(label, SEARCH_SCORE.PREFIX) - SEARCH_SCORE.LABEL_PENALTY);

        const sub = substringTier(compactSearchText(place.sub), query.compact);
        if (sub >= 0) return Math.max(1, Math.min(sub, SEARCH_SCORE.PREFIX) - SEARCH_SCORE.SUB_PENALTY);

        if (query.splits.length && splitMatch(compactSearchText(place.label) || name, query.splits)) {
            return SEARCH_SCORE.NAME_SPLIT - SEARCH_SCORE.SUB_PENALTY;
        }
        const run = longestCommonRun(query.compact, name);
        return run >= 2 ? SEARCH_SCORE.WEAK_NAME + run * 20 : -1;
    }

    function placeScore(place, query) {
        const keywords = String(query || '').trim().split(/\s+/).filter(Boolean);
        if (!keywords.length) return -1;
        let total = 0;
        for (const kw of keywords) {
            const score = placeKeywordScore(place, kw);
            if (score < 0) return -1;
            total += score;
        }
        return total;
    }

    function sortSearchRows(rows) {
        return rows.sort((a, b) =>
            b.score - a.score ||
            typeOrder(a.type) - typeOrder(b.type) ||
            a.nameLength - b.nameLength ||
            String(a.name).localeCompare(String(b.name)));
    }

    function searchPlaces(places, query, limit) {
        const rows = [];
        (places || []).forEach(place => {
            const score = placeScore(place, query);
            if (score < 0) return;
            rows.push({ type: place.type, score, place, name: place.name, nameLength: String(place.name || '').length });
        });
        const sorted = sortSearchRows(rows);
        return limit ? sorted.slice(0, limit) : sorted;
    }

    /**
     * 단지 + 구 + 행정동을 한 목록으로 검색한다(관련도 → 구·동 우선 → 짧은 이름 순).
     * 행 모양: {type:'complex', key, item} 또는 {type:'gu'|'dong', place}
     */
    function searchEverything(complexItems, places, query, limit) {
        const complexRows = searchItems(complexItems, query).map(row => ({
            type: 'complex', score: row.score, key: row.key, item: row.item,
            name: buildDisplayName(row.item), nameLength: row.nameLength,
        }));
        const placeRows = searchPlaces(places, query);
        const rows = sortSearchRows(complexRows.concat(placeRows));
        return limit ? rows.slice(0, limit) : rows;
    }

    // -------------------- 집계 -------------------- //
    function buildDisplayName(item) {
        if (!item) return '';
        if (!item.aptNm) return item.place_name || '';
        const apt = String(item.aptNm).replace('아파트', '');
        const place = String(item.place_name || '').replace('아파트', '');
        return apt === place ? item.aptNm : `${item.aptNm}(${item.place_name})`;
    }

    /**
     * 같은 좌표의 거래를 단지 하나로 묶는다.
     * name: 표시용 이름(단지명이 여럿 섞이면 가장 많이 나온 이름), names: 섞인 이름 목록.
     */
    function aggregateData(points) {
        const mapData = {};
        (points || []).forEach(pt => {
            if (!pt.lat || !pt.lng) return;
            const key = keyOf(pt.lat, pt.lng);
            if (!mapData[key]) {
                mapData[key] = {
                    lat: pt.lat, lng: pt.lng,
                    address: pt.address, place_name: pt.place_name,
                    aptNm: pt.aptNm, sggCd: pt.sggCd,
                    count: 0, history: [], nameCounts: {},
                };
            }
            const bucket = mapData[key];
            bucket.count += 1;
            bucket.history.push(pt);
            const label = pt.aptNm || pt.place_name || '';
            bucket.nameCounts[label] = (bucket.nameCounts[label] || 0) + 1;
        });

        Object.values(mapData).forEach(item => {
            item.history.sort((a, b) => String(b.date).localeCompare(String(a.date)));
            const names = Object.entries(item.nameCounts)
                .sort((a, b) => b[1] - a[1])
                .map(([name]) => name)
                .filter(Boolean);
            item.names = names;
            if (names.length) item.aptNm = names[0];
            delete item.nameCounts;
        });
        return Object.values(mapData);
    }

    function computeStatsBy(aggregated, keyFn) {
        const stats = {};
        (aggregated || []).forEach(item => {
            const key = keyFn(item);
            if (!key) return;
            stats[key] = (stats[key] || 0) + item.count;
        });
        return stats;
    }

    function sigunguStats(aggregated, nameByCode) {
        return computeStatsBy(aggregated, item => nameByCode[item.sggCd] || '기타');
    }

    // 서울만 동 경계 데이터가 있다. 경기도는 '기타'로 모아 시군구 지도에서만 쓴다.
    function dongStats(aggregated) {
        return computeStatsBy(aggregated, item => {
            if (!item.sggCd || !String(item.sggCd).startsWith('11')) return null;
            const parts = item.address ? String(item.address).split(' ') : [];
            return parts.length >= 3 ? `${parts[1]} ${parts[2]}` : null;
        });
    }

    // -------------------- 색 / 클러스터 등급 -------------------- //
    // 5단계 히트맵: 0건은 뉴트럴 그레이, 1단계 하늘 → 에메랄드 → 앰버 → 오렌지 → 코랄레드로
    // 건수가 많을수록 뜨거워진다. 허가 모드는 같은 온도계를 인디고 계열로 구분해 쓴다.
    const HEAT_ZERO_COLOR = '#e2e8f0';
    const HEAT_RAMP = {
        trade: ['#bae6fd', '#34d399', '#fbbf24', '#f97316', '#ef4444'],
        permit: ['#c7d2fe', '#818cf8', '#4f46e5', '#312e81', '#1e1b4b'],
    };

    function heatRamp(mode) {
        return HEAT_RAMP[mode] || HEAT_RAMP.trade;
    }

    /**
     * 건수 분포를 5단계로 나누는 구간 상한 4개(오름차순, 정수).
     * 예) [1..6] → [2, 3, 4, 5] → 1~2 / 3 / 4 / 5 / 6건 이상
     */
    function computeHeatBreaks(values) {
        const positive = [...new Set((values || [])
            .map(v => Math.floor(Number(v)))
            .filter(v => isFinite(v) && v > 0))].sort((a, b) => a - b);
        const levels = heatRamp('trade').length;   // 5단계
        if (!positive.length) return [1, 2, 3, 4].slice(0, levels - 1);
        const breaks = [];
        for (let i = 1; i < levels; i++) {
            const index = Math.min(positive.length - 1, Math.max(0, Math.floor(positive.length * i / levels)));
            breaks.push(Math.max(1, positive[index]));
        }
        for (let i = 1; i < breaks.length; i++) {
            breaks[i] = Math.max(breaks[i], breaks[i - 1] + 1);   // 구간이 겹치지 않게
        }
        return breaks;
    }

    // breaks는 각 단계의 상한: breaks[0] 이하=1단계 … breaks[3] 초과=5단계
    function choroColorScale(count, breaks, mode) {
        const ramp = heatRamp(mode);
        const value = Number(count);
        if (!isFinite(value) || value <= 0) return HEAT_ZERO_COLOR;
        const bounds = (Array.isArray(breaks) && breaks.length) ? breaks : [1, 2, 3, 4];
        let tier = 0;
        while (tier < bounds.length && value > bounds[tier]) tier += 1;
        return ramp[Math.min(tier, ramp.length - 1)];
    }

    // 지도 범례: 0건 + 5단계 (색·구간 문구)
    function choroLegend(mode, breaks) {
        const ramp = heatRamp(mode);
        const bounds = (Array.isArray(breaks) && breaks.length) ? breaks : [1, 2, 3, 4];
        const items = [{ color: HEAT_ZERO_COLOR, label: '0건' }];
        let start = 1;
        ramp.forEach((color, index) => {
            const isLast = index === ramp.length - 1;
            const end = (!isLast && bounds[index] != null) ? bounds[index] : null;
            let label;
            if (end == null || end < start) label = `${start}건 이상`;
            else label = start === end ? `${start}건` : `${start}~${end}건`;
            items.push({ color, label });
            if (end != null && end >= start) start = end + 1;
        });
        return items;
    }

    function computeBreaks(values) {
        const positive = (values || []).filter(v => v > 0).sort((a, b) => a - b);
        if (!positive.length) return [1, 1];
        return [
            positive[Math.floor(positive.length / 3)],
            positive[Math.floor(positive.length * 2 / 3)] || positive[positive.length - 1],
        ];
    }

    function pinTier(count) {
        if (count >= 10) return 'high';
        if (count >= 3) return 'mid';
        return 'low';
    }

    function clusterTier(total) {
        if (total >= 50) return 'large';
        if (total >= 10) return 'medium';
        return 'small';
    }

    // -------------------- 전월 대비 등락률(롤링 30일) -------------------- //
    // 비교 기간: 기준일(데이터 최신 거래일)을 끝으로 하는 최근 30일 vs 그 직전 30일.
    // 한 달(달력) 기준은 월말·월초 거래가 몰리는 성질 때문에 흔들려서, 항상 30일 창을 쓴다.
    const CHANGE_WINDOW_DAYS = 30;
    const REGION_CHANGE_CAP = 15;   // 구/동 집계에서 단일 (단지+평형대) 쌍의 이상치 캡(±15%)
    // 소표본 등락률이 과장되지 않도록 0%(보합) 쪽으로 당기는 베이지안 수축 상수.
    //   표시값 = 가중평균 × W / (W + k)     (W = 유효 쌍들의 min(최근건수, 직전건수) 합)
    //   표본이 적으면 0에 가깝게, 쌓이면 원래 가중평균으로 수렴한다.
    const REGION_SHRINK_K = 10;     // 구/동: W=4 → 4/14 ≈ 0.29배
    const COMPLEX_SHRINK_K = 3;     // 단지: W=1(1건짜리 쌍) → 1/4 = 0.25배

    // 달력 날짜를 '일 수'로 바꿔 비교한다(시간·타임존 오차 없이 날짜만).
    function dayNumber(date) {
        if (!date || !(date instanceof Date) || isNaN(date.getTime())) return null;
        return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000);
    }

    // 기준일 → 최근 30일 [recentStartDay, endDay], 직전 30일 [prevStartDay, prevEndDay]
    function changeWindows(referenceDate) {
        const endDay = dayNumber(referenceDate);
        if (endDay == null) return null;
        const recentStartDay = endDay - (CHANGE_WINDOW_DAYS - 1);
        const prevEndDay = recentStartDay - 1;
        const prevStartDay = prevEndDay - (CHANGE_WINDOW_DAYS - 1);
        return { endDay, recentStartDay, prevEndDay, prevStartDay };
    }

    function changeRecordDay(item) {
        if (!item) return null;
        if (item.dateObj instanceof Date) return dayNumber(item.dateObj);
        return dayNumber(parseDateString(item.date));
    }

    /**
     * 한 단지의 (평형대별) 등락률 쌍을 만든다.
     * - 기존 clusterAreaGroups(±3㎡)로 평형대를 묶고,
     * - 최근 30일·직전 30일 모두 거래가 있는 평형대만 짝짓는다.
     * - 가중치 weight = min(최근 건수, 직전 건수).
     * 반환: [{ center, label, recentCount, prevCount, recentAvg, prevAvg, pct, weight }]
     */
    function changePairsForHistory(history, referenceDate) {
        const windows = changeWindows(referenceDate);
        if (!windows) return [];
        const rows = [];
        (history || []).forEach(item => {
            const price = recordPriceUk(item);
            const area = recordArea(item);
            const day = changeRecordDay(item);
            if (price == null || area == null || day == null) return;
            if (day > windows.endDay || day < windows.prevStartDay) return;   // 두 창 밖은 비교하지 않는다
            rows.push({ price, area, day });
        });
        if (!rows.length) return [];

        const groups = clusterAreaGroups(rows.map(row => row.area));
        const pairs = [];
        groups.forEach(group => {
            const members = rows.filter(row => group.areas.some(a => Math.abs(a - row.area) < 1e-6));
            const recent = members.filter(row => row.day >= windows.recentStartDay);
            const prev = members.filter(row => row.day <= windows.prevEndDay);
            if (!recent.length || !prev.length) return;
            const recentAvg = recent.reduce((sum, row) => sum + row.price, 0) / recent.length;
            const prevAvg = prev.reduce((sum, row) => sum + row.price, 0) / prev.length;
            if (!(prevAvg > 0)) return;
            const pct = ((recentAvg - prevAvg) / prevAvg) * 100;
            pairs.push({
                center: group.center,
                label: group.label,
                recentCount: recent.length,
                prevCount: prev.length,
                recentAvg: Number(recentAvg.toFixed(2)),
                prevAvg: Number(prevAvg.toFixed(2)),
                pct,
                weight: Math.min(recent.length, prev.length),
            });
        });
        return pairs;
    }

    // 가중평균: min(최근 건수, 직전 건수) 가중. 비교할 쌍이 없으면 0(보합).
    // cap을 주면 쌍별 이상치를 ±cap%로 자른 뒤 합산한다(구/동 집계).
    // 반환: { pct: 자른 뒤 가중평균, weight: 유효 가중치 합(W) }
    function weightedChangeStats(pairs, cap) {
        let sum = 0;
        let weights = 0;
        (pairs || []).forEach(pair => {
            let pct = Number(pair && pair.pct);
            if (!isFinite(pct)) return;
            if (cap != null && isFinite(cap)) pct = Math.max(-cap, Math.min(cap, pct));
            const weight = Math.min(Number(pair.recentCount) || 0, Number(pair.prevCount) || 0);
            if (!(weight > 0)) return;
            sum += pct * weight;
            weights += weight;
        });
        return { pct: weights > 0 ? sum / weights : 0, weight: weights };
    }

    function weightedChangePct(pairs, cap) {
        return weightedChangeStats(pairs, cap).pct;
    }

    /**
     * 베이지안 수축: 표본(가중치 W)이 적을수록 0% 쪽으로 당긴다. pct × W / (W + k).
     * k=0이면 수축 없음(기존 가중평균). W가 없으면 0.
     */
    function shrinkChangePct(pct, weight, k) {
        const value = Number(pct);
        const w = Number(weight) || 0;
        if (!isFinite(value) || !(w > 0)) return 0;
        const kk = Number(k) || 0;
        return kk > 0 ? value * (w / (w + kk)) : value;
    }

    // 단지 등락률: 캡 없이 가중평균한 뒤 표본 수축(1건짜리 쌍이 +90%처럼 보이지 않게).
    function complexChangePct(pairs, cap) {
        const stats = weightedChangeStats(pairs, cap);
        return shrinkChangePct(stats.pct, stats.weight, COMPLEX_SHRINK_K);
    }

    // 구/동 등락률: 쌍별 ±REGION_CHANGE_CAP 캡 → 가중평균 → 표본 수축.
    function regionChangePct(pairs, cap) {
        const stats = weightedChangeStats(pairs, cap == null ? REGION_CHANGE_CAP : cap);
        return shrinkChangePct(stats.pct, stats.weight, REGION_SHRINK_K);
    }

    /** 단지별 등락률(%): 겹치는 평형대가 없으면 0. */
    function calcComplexChangePct(history, referenceDate, cap) {
        return complexChangePct(changePairsForHistory(history, referenceDate), cap);
    }

    /** 구/동 등락률(%): (단지+평형대) 쌍을 ±15% 캡 후 가중평균하고 표본 수축한다. 쌍이 없으면 0. */
    function calcRegionChangePct(points, referenceDate, cap) {
        const pairs = [];
        (points || []).forEach(point => {
            changePairsForHistory(point && point.history, referenceDate).forEach(pair => pairs.push(pair));
        });
        return regionChangePct(pairs, cap);
    }

    /**
     * 지도 전체의 등락률 색인: 단지(좌표키)·구·동별 등락률.
     * 단지 값은 캡 없이, 구/동 값은 ±15% 캡을 적용한 가중평균이고,
     * 둘 다 표본 수축(단지 W/(W+3), 구·동 W/(W+10))으로 소표본 과장을 눌렀다.
     * 비교 쌍이 없는 단지는 null로 남긴다(표시는 '-', 가격변동률순 정렬은 맨 뒤).
     * nameByCode: 법정동코드 → 구 이름(없으면 '기타').
     */
    function computeChangeIndex(aggregated, referenceDate, nameByCode) {
        const complex = {};
        const guBuckets = {};
        const dongBuckets = {};
        (aggregated || []).forEach(point => {
            if (!point || !point.lat || !point.lng) return;
            const pairs = changePairsForHistory(point.history, referenceDate);
            complex[keyOf(point.lat, point.lng)] = pairs.length ? complexChangePct(pairs) : null;
            if (!pairs.length) return;
            const guName = nameByCode ? nameByCode[point.sggCd] : null;
            if (guName) (guBuckets[guName] = guBuckets[guName] || []).push(...pairs);
            if (point.sggCd && String(point.sggCd).startsWith('11') && point.address) {
                const parts = String(point.address).split(' ');
                if (parts.length >= 3) {
                    const key = `${parts[1]} ${parts[2]}`;
                    (dongBuckets[key] = dongBuckets[key] || []).push(...pairs);
                }
            }
        });
        const toPct = buckets => {
            const out = {};
            Object.keys(buckets).forEach(key => {
                out[key] = regionChangePct(buckets[key]);
            });
            return out;
        };
        return { complex, gu: toPct(guBuckets), dong: toPct(dongBuckets) };
    }

    /** 등락률 정렬·표시용 값: 비교 촍이 없거나 미산출(null·빈값·NaN)이면 null. */
    function changeValue(pct) {
        if (pct == null || pct === '') return null;
        const value = Number(pct);
        return isFinite(value) ? value : null;
    }

    // 등락률 표기: ▲+2.1% / ▼-1.4% / - (비교 불가이거나 반올림해 0.0이면 하이픈)
    function formatChangePct(pct) {
        const value = changeValue(pct);
        if (value == null) return '-';
        const rounded = Math.round(value * 10) / 10;
        if (Math.abs(rounded) < 0.05) return '-';
        return rounded > 0 ? `▲+${rounded.toFixed(1)}%` : `▼-${Math.abs(rounded).toFixed(1)}%`;
    }

    function changeDirection(pct) {
        const value = changeValue(pct);
        if (value == null) return 'flat';
        const rounded = Math.round(value * 10) / 10;
        if (Math.abs(rounded) < 0.05) return 'flat';
        return rounded > 0 ? 'up' : 'down';
    }

    // 등락률 히트맵: 보합 회색에서 ±5%까지 끊김 없이 이어지는 연속 그라데이션(구간 칩 없음).
    //   상승: 연한 분홍 #fee2e2 → 빨강 #ef4444 → 진한 빨강 #b91c1c
    //   하락: 연한 하늘 #dbeafe → 파랑 #3b82f6 → 진한 파랑 #1d4ed8
    //   가운데 색이 ±2.5%에 정확히 오고, 화면에 '-'로 보이는 |pct| < 0.05(완전 0%·비교 불가)만
    //   보합 회색을 쓴다. 그래서 ±0.1%도 회색이 아닌 연분홍·연하늘로 보인다.
    const CHANGE_GRADIENT_SPAN = 5;          // 그라데이션이 끝(진한 색)에 닿는 등락률(%)
    const CHANGE_GRADIENT = {
        flat: HEAT_ZERO_COLOR,
        up: ['#fee2e2', '#ef4444', '#b91c1c'],
        down: ['#dbeafe', '#3b82f6', '#1d4ed8'],
    };

    function hexToRgb(hex) {
        const text = String(hex == null ? '' : hex).replace('#', '');
        const full = text.length === 3 ? text.split('').map(ch => ch + ch).join('') : text;
        if (full.length !== 6) return null;
        const num = parseInt(full, 16);
        if (!isFinite(num)) return null;
        return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
    }

    function rgbToHex(rgb) {
        const part = value => {
            const hex = Math.max(0, Math.min(255, Math.round(value))).toString(16);
            return hex.length < 2 ? '0' + hex : hex;
        };
        return '#' + part(rgb[0]) + part(rgb[1]) + part(rgb[2]);
    }

    // 두 색을 t(0~1) 비율로 섞는다(RGB 보간).
    function mixHex(from, to, t) {
        const a = hexToRgb(from);
        const b = hexToRgb(to);
        if (!a || !b) return from;
        const k = Math.max(0, Math.min(1, Number(t) || 0));
        return rgbToHex([
            a[0] + (b[0] - a[0]) * k,
            a[1] + (b[1] - a[1]) * k,
            a[2] + (b[2] - a[2]) * k,
        ]);
    }

    // 3색 램프에서 t(0~1) 위치의 색: 가운데 색이 정확히 t=0.5에 온다.
    function rampColorAt(stops, t) {
        const list = Array.isArray(stops) ? stops.filter(Boolean) : [];
        if (!list.length) return CHANGE_GRADIENT.flat;
        if (list.length === 1) return list[0];
        const k = Math.max(0, Math.min(1, Number(t) || 0));
        const scaled = k * (list.length - 1);
        const index = Math.min(list.length - 2, Math.floor(scaled));
        return mixHex(list[index], list[index + 1], scaled - index);
    }

    function changeColorScale(pct) {
        const value = changeValue(pct);
        if (value == null || Math.abs(value) < 0.05) return CHANGE_GRADIENT.flat;
        const t = Math.min(1, Math.abs(value) / CHANGE_GRADIENT_SPAN);
        return rampColorAt(value > 0 ? CHANGE_GRADIENT.up : CHANGE_GRADIENT.down, t);
    }

    // 범례용 한 줄 그라데이션: -5%(진한 파랑) … 0%(보합 회색) … +5%(진한 빨강).
    // 지도 채움색과 같은 램프·같은 위치를 써서 범례와 실제 색이 어긋나지 않게 한다.
    function changeGradientCss() {
        const down = CHANGE_GRADIENT.down;
        const up = CHANGE_GRADIENT.up;
        const stops = [
            [down[2], 0], [down[1], 25], [down[0], 49.5],
            [CHANGE_GRADIENT.flat, 50],
            [up[0], 50.5], [up[1], 75], [up[2], 100],
        ];
        return 'linear-gradient(90deg, '
            + stops.map(stop => `${stop[0]} ${stop[1]}%`).join(', ') + ')';
    }

    // 범례는 7개 구간 칩 대신 그라데이션 바 하나 + 보합(0%) 칩만 쓴다.
    function changeLegend() {
        return {
            type: 'gradient',
            gradient: changeGradientCss(),
            flat: CHANGE_GRADIENT.flat,
            flatLabel: '보합(0%)',
            ticks: ['-5%', '0%', '+5%'],
        };
    }

    // 마커 핀 색: 상승 빨강 / 하락 파랑 / 보합 회색
    const CHANGE_PIN_COLOR = { up: '#ef4444', down: '#2563eb', flat: '#64748b' };

    function changePinColor(pct) {
        return CHANGE_PIN_COLOR[changeDirection(pct)] || CHANGE_PIN_COLOR.flat;
    }

    // -------------------- 지도 레벨 정책 -------------------- //
    // 코로플레스(구/동)와 개별 핀·클러스터를 가르는 마커 전환 임계 레벨.
    // 카카오 레벨은 숫자가 작을수록 확대이고, 이 레벨 '이하'에서 핀·클러스터를 그린다.
    //  · 모바일(폭 768px 이하): 5 — 좁은 화면에서는 동 코로플레스의 이름·건수가 겹쳐 읽히지 않으므로
    //    한 단계 먼저 핀으로 넘어간다. 레벨 6은 그대로 동 코로플레스, 7 이상은 시군구 코로플레스.
    //  · 태블릿·PC(폭 768px 초과): 4 — 레벨 5~6의 동 코로플레스를 그대로 둔다.
    const MARKER_BREAKPOINT_PX = 768;
    const MARKER_MAX_LEVEL_MOBILE = 5;
    const MARKER_MAX_LEVEL_WIDE = 4;

    function getMarkerMaxLevel(viewportWidth) {
        const width = Number(viewportWidth);
        // 폭을 모르면(0·NaN) 넓은 화면 기준으로 둔다: 기존 동작(레벨 4)을 유지하는 쪽이 안전하다.
        if (!isFinite(width) || width <= 0) return MARKER_MAX_LEVEL_WIDE;
        return width <= MARKER_BREAKPOINT_PX ? MARKER_MAX_LEVEL_MOBILE : MARKER_MAX_LEVEL_WIDE;
    }

    // -------------------- 수집 상태 배지 -------------------- //
    function buildLastUpdatedStatus(meta, updatedText, nowMs) {
        meta = meta || {};
        const status = meta.status;
        const latestDays = meta.latestDate ? daysSinceDateString(meta.latestDate, nowMs) : null;
        const latestNote = meta.latestDate ? `최신 계약 ${formatDate(meta.latestDate)}` : '';

        if (status === 'failed') {
            const attempt = meta.lastAttemptText ? `${shortDateTime(meta.lastAttemptText)} 시도` : '이번 수집';
            const success = meta.lastSuccessText || updatedText;
            return {
                tone: 'failed',
                mainSuffix: ` · ${attempt}`,
                sub: success ? `마지막 성공 ${shortDateTime(success)}` : '이전 데이터 표시 중',
            };
        }
        if (status === 'partial') {
            const failed = meta.failedDistricts || [];
            return {
                tone: 'warn',
                mainSuffix: '',
                sub: [`일부 지역 수집 실패${failed.length ? ` (${failed.length}개 구)` : ''}`, latestNote]
                    .filter(Boolean).join(' · '),
            };
        }

        const attemptHours = hoursSinceText(meta.lastAttemptText || updatedText, nowMs);
        if (attemptHours != null && attemptHours >= 30) {
            const days = Math.floor(attemptHours / 24);
            return {
                tone: 'warn',
                mainSuffix: '',
                sub: `${days > 0 ? days + '일 넘게 ' : ''}새 수집 없음${latestNote ? ' · ' + latestNote : ''}`,
            };
        }
        if (latestDays != null && latestDays > 10) {
            return { tone: 'warn', mainSuffix: '', sub: `${latestNote} · ${latestDays}일 전` };
        }
        return { tone: '', mainSuffix: '', sub: latestNote };
    }

    return {
        keyOf, parseDateString, formatDate, getDaysDiff, shortDateTime, kstTextToDate,
        hoursSinceText, daysSinceDateString, filterByPeriod, coveredDays,
        dealAmountToUk, formatToUk, recordPriceUk, priceFilterActive, filterByPrice,
        formatEok, priceRangeLabel, effectivePermitPeriod,
        PYEONG_M2, recordArea, formatArea, areaBand, formatBand, comma, formatManwon,
        formatUk, formatUkDelta, pricePerPyeong, summarizeTrades, filterHistoryByArea,
        areaFilterActive, filterByArea, areaRangeLabel, formatAreaNumber,
        AREA_CLUSTER_TOLERANCE, clusterAreaGroups, areaGroupOf, areaGroupByCenter, filterHistoryByAreaGroup,
        shorten, pinContent, pointSummary, sortPoints,
        medianPyeongPrice, priceFor84Uk, formatPyeongPrice, format84Price, districtRows, sortDistricts,
        CHOSUNG_LIST, toChosung, isChosungOnly, keywordScore, searchScore, searchItems,
        buildDisplayName, aggregateData, computeStatsBy, sigunguStats, dongStats,
        computeBreaks, computeHeatBreaks, choroColorScale, choroLegend, HEAT_RAMP, HEAT_ZERO_COLOR,
        CHANGE_WINDOW_DAYS, REGION_CHANGE_CAP, REGION_SHRINK_K, COMPLEX_SHRINK_K,
        dayNumber, changeWindows, changePairsForHistory,
        weightedChangePct, weightedChangeStats, shrinkChangePct, complexChangePct, regionChangePct,
        calcComplexChangePct, calcRegionChangePct, computeChangeIndex,
        formatChangePct, changeValue, changeDirection,
        CHANGE_GRADIENT, CHANGE_GRADIENT_SPAN, hexToRgb, rgbToHex, mixHex, rampColorAt,
        changeColorScale, changeGradientCss, changeLegend,
        CHANGE_PIN_COLOR, changePinColor,
        MARKER_BREAKPOINT_PX, MARKER_MAX_LEVEL_MOBILE, MARKER_MAX_LEVEL_WIDE, getMarkerMaxLevel,
        pinTier, clusterTier, buildLastUpdatedStatus,
        TYPE_ORDER, typeOrder, placeKeywordScore, placeScore, searchPlaces, searchEverything,
    };
});
