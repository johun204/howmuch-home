/**
 * 프론트엔드 순수 함수 단위 테스트 (Node).
 *   node test_pure.js
 */
const assert = require('assert');
const P = require('./pure.js');

let passed = 0;
let failed = 0;

function test(name, fn) {
    try {
        fn();
        passed += 1;
    } catch (err) {
        failed += 1;
        console.error(`✗ ${name}\n   ${err.message}`);
    }
}

// -------------------- 좌표 / 날짜 -------------------- //
test('keyOf는 소수점 6자리로 좌표를 묶는다', () => {
    assert.strictEqual(P.keyOf('37.57700150932393', '126.9574451234'), '37.577002|126.957445');
    assert.strictEqual(P.keyOf(37.5, 127), P.keyOf('37.5', '127.0'));
});

test('parseDateString은 8자리 날짜만 받는다', () => {
    assert.strictEqual(P.parseDateString('20261203').getFullYear(), 2026);
    assert.strictEqual(P.parseDateString('20261203').getMonth(), 11);
    assert.strictEqual(P.parseDateString('2026-12-03'), null);
    assert.strictEqual(P.parseDateString(''), null);
});

test('filterByPeriod는 기준일로부터 N일 이내만 남긴다', () => {
    const ref = new Date(2026, 11, 13);
    const data = [
        { dateObj: new Date(2026, 11, 13) },   // 0일 전
        { dateObj: new Date(2026, 10, 14, 23) }, // 29일 전
        { dateObj: new Date(2026, 9, 15) },    // 59일 전
        { dateObj: new Date(2026, 8, 14) },    // 90일 전
        { dateObj: null },
    ];
    assert.strictEqual(P.filterByPeriod(data, ref, '7').length, 1);
    assert.strictEqual(P.filterByPeriod(data, ref, '30').length, 2);
    assert.strictEqual(P.filterByPeriod(data, ref, '60').length, 3);
    assert.strictEqual(P.filterByPeriod(data, ref, 'all').length, 5);
});

test('coveredDays는 실제 수집 범위 일수를 돌려준다', () => {
    const ref = new Date(2026, 11, 13);
    assert.strictEqual(P.coveredDays('20261001', ref), 73);
    assert.strictEqual(P.coveredDays('', ref), null);
});

// -------------------- 금액 -------------------- //
test('recordPriceUk는 만원 단위 문자열을 억으로 바꾼다', () => {
    assert.strictEqual(P.recordPriceUk({ dealAmount: '90,000' }), 9);
    assert.strictEqual(P.recordPriceUk({ dealAmount: '157,000' }), 15.7);
    assert.strictEqual(P.recordPriceUk({}), null);
    assert.strictEqual(P.recordPriceUk({ dealAmount: '0' }), null);
});

test('filterByPrice는 최소/최대 억 범위로 거르고 금액 없는 건은 뺀다', () => {
    const data = [{ dealAmount: '30,000' }, { dealAmount: '120,000' }, { dealAmount: '250,000' }, {}];
    assert.strictEqual(P.filterByPrice(data, 5, 20).length, 1);
    assert.strictEqual(P.filterByPrice(data, null, 12).length, 2);
    assert.strictEqual(P.filterByPrice(data, 20, null).length, 1);
    assert.strictEqual(P.filterByPrice(data, null, null).length, 4);
});

test('priceRangeLabel은 범위 문구를 만든다', () => {
    assert.strictEqual(P.priceRangeLabel(null, null), '');
    assert.strictEqual(P.priceRangeLabel(5, 10), '5~10억');
    assert.strictEqual(P.priceRangeLabel(20, null), '20억 이상');
    assert.strictEqual(P.priceRangeLabel(null, 5), '5억 이하');
});

// -------------------- 허가 기간 클램프 -------------------- //
test('effectivePermitPeriod는 안전 기간보다 길면 줄인다', () => {
    assert.strictEqual(P.effectivePermitPeriod('90', 62), '62');
    assert.strictEqual(P.effectivePermitPeriod('30', 62), '30');
});

test('effectivePermitPeriod는 safeDays가 0/null이면 클램프하지 않는다', () => {
    // 예전에는 Math.min(period, 0) = 0 이 되어 지도가 하루치로 붕괴했다.
    assert.strictEqual(P.effectivePermitPeriod('90', 0), '90');
    assert.strictEqual(P.effectivePermitPeriod('60', null), '60');
    assert.strictEqual(P.effectivePermitPeriod('all', 0), 'all');
});

// -------------------- 검색 -------------------- //
test('toChosung은 한글을 초성으로 바꾼다', () => {
    assert.strictEqual(P.toChosung('잠실래미안'), 'ㅈㅅㄹㅁㅇ');
    assert.strictEqual(P.toChosung('A1'), 'A1');
});

test('isChosungOnly는 초성만으로 된 검색어를 판별한다', () => {
    assert.strictEqual(P.isChosungOnly('ㄱ'), true);
    assert.strictEqual(P.isChosungOnly('ㅈㅅ'), true);
    assert.strictEqual(P.isChosungOnly('잠'), false);
});

test('단지명 일치가 주소 부분일치보다 높은 점수를 받는다', () => {
    const exact = { aptNm: '잠실엘스', place_name: '잠실엘스', address: '서울특별시 송파구 잠실동 1' };
    const addressOnly = { aptNm: '우장산롯데', place_name: '우장산롯데', address: '서울특별시 강서구 잠실로 5' };
    assert.ok(P.searchScore(exact, '잠실엘스') > P.searchScore(addressOnly, '잠실엘스'));
    assert.ok(P.searchScore(exact, '잠실') > P.searchScore(addressOnly, '잠실'));
});

test('초성 검색은 단지명 초성에만 매칭되고 주소 초성에는 끌려가지 않는다', () => {
    const jamsil = { aptNm: '잠실래미안', place_name: '잠실래미안', address: '서울특별시 송파구 잠실동 20', lat: '37.51', lng: '127.10' };
    // 주소에 '잠실로'가 들어 있어 초성 ㅈㅅㄹ이 주소에만 걸리는 단지
    const other = { aptNm: '등촌주공', place_name: '등촌주공', address: '서울특별시 강서구 잠실로 5', lat: '37.55', lng: '126.84' };
    const results = P.searchItems([jamsil, other], 'ㅈㅅㄹ');
    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].item.aptNm, '잠실래미안');
});

test('한 글자 초성으로도 검색된다', () => {
    const data = [
        { aptNm: '잠실엘스', lat: '37.5', lng: '127.1', address: '서울특별시 송파구 잠실동 1' },
        { aptNm: '가락시영', lat: '37.4', lng: '127.2', address: '서울특별시 송파구 가락동 2' },
    ];
    const results = P.searchItems(data, 'ㄱ');
    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].item.aptNm, '가락시영');
});

test('searchItems는 같은 좌표의 중복 결과를 하나로 묶는다', () => {
    const data = [
        { aptNm: '잠실엘스', lat: '37.5', lng: '127.1', address: 'A', date: '20261201' },
        { aptNm: '잠실엘스', lat: '37.5', lng: '127.1', address: 'A', date: '20261202' },
    ];
    assert.strictEqual(P.searchItems(data, '잠실').length, 1);
});

test('searchItems는 점수 내림차순으로 정렬한다', () => {
    const data = [
        { aptNm: '잠실주공5단지', lat: '37.1', lng: '127.1', address: 'A' },
        { aptNm: '잠실엘스', lat: '37.2', lng: '127.2', address: 'B' },
        { aptNm: '가락잠실아파트', lat: '37.3', lng: '127.3', address: 'C' },
    ];
    const order = P.searchItems(data, '잠실엘스').map(r => r.item.aptNm);
    assert.strictEqual(order[0], '잠실엘스');
});

// -------------------- 검색: 어순·부분 일치 -------------------- //
const SEARCH_SAMPLE = [
    { aptNm: '힐스테이트', place_name: '힐스테이트상도아파트', address: '서울특별시 동작구 상도동 100', lat: '37.50', lng: '126.95' },
    { aptNm: '힐스테이트강남', place_name: '힐스테이트강남', address: '서울특별시 강남구 역삼동 1', lat: '37.49', lng: '127.03' },
    { aptNm: '상도동삼성', place_name: '상도동삼성아파트', address: '서울특별시 동작구 상도동 200', lat: '37.51', lng: '126.96' },
    { aptNm: '현대', place_name: '남가좌동현대아파트', address: '서울특별시 서대문구 남가좌동 5', lat: '37.57', lng: '126.92' },
    { aptNm: '남가좌두산', place_name: '남가좌두산', address: '서울특별시 서대문구 남가좌동 7', lat: '37.58', lng: '126.93' },
    { aptNm: '잠실엘스', place_name: '잠실엘스', address: '서울특별시 송파구 잠실동 1', lat: '37.51', lng: '127.10' },
];

const topNames = query => P.searchItems(SEARCH_SAMPLE, query).map(r => r.item.aptNm);

test('띄어쓰기가 달라도 같은 단지를 찾는다(상도 힐스테이트)', () => {
    assert.strictEqual(topNames('힐스테이트 상도')[0], '힐스테이트');
    assert.strictEqual(topNames('힐스테이트상도')[0], '힐스테이트');
});

test('어순이 바뀌고 붙여 써도 같은 단지를 찾는다(상도힐스테이트)', () => {
    assert.strictEqual(topNames('상도힐스테이트')[0], '힐스테이트');
    // 브랜드만 같은 단지(힐스테이트강남)는 뒤로 밀린다
    const names = topNames('상도힐스테이트');
    assert.ok(names.indexOf('힐스테이트강남') > 0);
});

test('중간 글자가 생략된 이름도 찾는다(남가좌현대 → 남가좌동현대아파트)', () => {
    assert.strictEqual(topNames('남가좌현대')[0], '현대');
    assert.strictEqual(topNames('남가좌 현대')[0], '현대');
    // '현대'만 남는 다른 단지(남가좌두산)는 앞서지 않는다
    assert.ok(topNames('남가좌현대').indexOf('남가좌두산') > 0);
});

test('무관한 단지는 1~2글자만 겹쳐도 결과에서 빠진다', () => {
    const names = topNames('상도힐스테이트');
    assert.ok(!names.includes('잠실엘스'), '잠실엘스가 섞이면 안 된다');
    // '상도'만 겹치는 상도동삼성은 긴 질의에서는 노이즈로 본다
    assert.ok(!names.includes('상도동삼성'), '상도동삼성은 빠져야 한다');
    assert.ok(!topNames('남가좌현대').includes('잠실엘스'));
    assert.strictEqual(P.searchItems(SEARCH_SAMPLE, '상도힐스테이트').length, 2);
});

test('정확도순: 완전 일치 > 접두사 > 부분 일치 > 조각 일치', () => {
    const names = topNames('힐스테이트');
    assert.strictEqual(names[0], '힐스테이트');            // 완전 일치
    assert.ok(names.indexOf('힐스테이트강남') === 1);
    const item = { aptNm: '래미안대치팰리스', place_name: '래미안대치팰리스', address: '서울특별시 강남구 대치동 1' };
    const exact = P.searchScore(item, '래미안대치팰리스');
    const prefix = P.searchScore(item, '래미안대치');
    const sub = P.searchScore(item, '대치팰리스');
    const split = P.searchScore(item, '대치래미안');
    assert.ok(exact > prefix, `완전(${exact}) > 접두사(${prefix})`);
    assert.ok(prefix > sub, `접두사(${prefix}) > 부분(${sub})`);
    assert.ok(sub > split, `부분(${sub}) > 조각(${split})`);
    assert.ok(split > 0);
    assert.ok(P.searchScore(SEARCH_SAMPLE[3], '남가좌현대') > P.searchScore(SEARCH_SAMPLE[4], '남가좌현대'));
});

// -------------------- 구·동 통합 검색 -------------------- //
const PLACES = [
    { type: 'gu', name: '마포구', sub: '서울특별시', label: '서울특별시 마포구' },
    { type: 'gu', name: '송파구', sub: '서울특별시', label: '서울특별시 송파구' },
    { type: 'dong', name: '아현동', sub: '마포구', label: '마포구 아현동' },
    { type: 'dong', name: '성산동', sub: '마포구', label: '마포구 성산동' },
    { type: 'dong', name: '잠실동', sub: '송파구', label: '송파구 잠실동' },
];

test('구 이름으로 검색하면 구가 먼저, 그 구의 동이 뒤에 온다', () => {
    const rows = P.searchPlaces(PLACES, '마포');
    assert.strictEqual(rows[0].place.name, '마포구');
    assert.strictEqual(rows[0].type, 'gu');
    assert.deepStrictEqual(rows.slice(1).map(r => r.place.name).sort(), ['성산동', '아현동']);
});

test('행정동은 한글·초성으로 검색된다', () => {
    const korean = P.searchPlaces(PLACES, '아현');
    assert.strictEqual(korean[0].place.name, '아현동');
    assert.strictEqual(korean[0].type, 'dong');
    const chosung = P.searchPlaces(PLACES, 'ㅇㅎ');
    assert.strictEqual(chosung[0].place.name, '아현동');
    const guChosung = P.searchPlaces(PLACES, 'ㅁㅍ');
    assert.strictEqual(guChosung[0].place.name, '마포구');
});

test('구·동·단지를 한 목록에서 관련도순으로 섞고 구분을 남긴다', () => {
    const complexes = [
        { aptNm: '마포한강', place_name: '마포한강', address: '서울특별시 마포구 아현동 1', lat: '37.55', lng: '126.95' },
        { aptNm: '잠실엘스', place_name: '잠실엘스', address: '서울특별시 송파구 잠실동 2', lat: '37.51', lng: '127.10' },
    ];
    const rows = P.searchEverything(complexes, PLACES, '마포');
    assert.strictEqual(rows[0].type, 'gu');
    assert.strictEqual(rows[0].place.name, '마포구');
    const complexRow = rows.find(r => r.type === 'complex');
    assert.ok(complexRow);
    assert.strictEqual(complexRow.item.aptNm, '마포한강');
    assert.ok(complexRow.key);
    // 정확한 단지명은 구·동보다 먼저 (점수 우선)
    const exact = P.searchEverything(complexes, PLACES, '잠실엘스');
    assert.strictEqual(exact[0].type, 'complex');
    assert.strictEqual(exact[0].name, '잠실엘스');
    // 행정동 이름을 정확히 치면 동이 구보다 먼저
    const dong = P.searchEverything(complexes, PLACES, '잠실동');
    assert.strictEqual(dong[0].type, 'dong');
});

// -------------------- 집계 -------------------- //
const SAMPLE = [
    { aptNm: '잠실엘스', place_name: '잠실엘스', address: '서울특별시 송파구 잠실동 1', sggCd: '11710', lat: '37.5', lng: '127.1', date: '20261201', dealAmount: '90,000' },
    { aptNm: '잠실엘스', place_name: '잠실엘스', address: '서울특별시 송파구 잠실동 1', sggCd: '11710', lat: '37.5', lng: '127.1', date: '20261210', dealAmount: '95,000' },
    { aptNm: '분당정자', place_name: '분당정자', address: '경기도 성남시 분당구 정자동 2', sggCd: '41135', lat: '37.3', lng: '127.0', date: '20261205' },
];

test('aggregateData는 좌표별로 묶고 이력을 최신순으로 정렬한다', () => {
    const aggregated = P.aggregateData(SAMPLE);
    assert.strictEqual(aggregated.length, 2);
    const jamsil = aggregated.find(a => a.address.includes('잠실'));
    assert.strictEqual(jamsil.count, 2);
    assert.deepStrictEqual(jamsil.history.map(h => h.date), ['20261210', '20261201']);
});

test('aggregateData는 가장 많이 나온 단지명을 대표 이름으로 쓴다', () => {
    const aggregated = P.aggregateData([
        { aptNm: '가나아파트', lat: '37.1', lng: '127.1', address: 'A', date: '20261201' },
        { aptNm: '가나아파트', lat: '37.1', lng: '127.1', address: 'A', date: '20261202' },
        { aptNm: '다라아파트', lat: '37.1', lng: '127.1', address: 'A', date: '20261203' },
    ]);
    assert.strictEqual(aggregated[0].aptNm, '가나아파트');
    assert.deepStrictEqual(aggregated[0].names.sort(), ['가나아파트', '다라아파트'].sort());
});

test('sigunguStats/dongStats는 시군구·동 단위로 건수를 합산한다', () => {
    const aggregated = P.aggregateData(SAMPLE);
    const nameByCode = { 11710: '송파구', 41135: '성남시 분당구' };
    const sgg = P.sigunguStats(aggregated, nameByCode);
    assert.strictEqual(sgg['송파구'], 2);
    assert.strictEqual(sgg['성남시 분당구'], 1);
    const dong = P.dongStats(aggregated);
    assert.strictEqual(dong['송파구 잠실동'], 2);
    assert.strictEqual(dong['성남시 분당구 정자동'], undefined);   // 경기도는 동 경계 없음
});

// -------------------- 면적 필터 -------------------- //
test('filterByArea는 전용㎡ 범위로 거르고 면적 없는 건은 뺀다', () => {
    const data = [
        { excluUseAr: '59.97' }, { excluUseAr: '84.858' }, { excluUseAr: '135.2' },
        { excluUseAr: '' }, {},
    ];
    assert.strictEqual(P.filterByArea(data, null, 60).length, 1);
    assert.strictEqual(P.filterByArea(data, 60, 85).length, 1);
    assert.strictEqual(P.filterByArea(data, 85, null).length, 1);
    assert.strictEqual(P.filterByArea(data, null, null).length, 5);
    assert.strictEqual(P.areaFilterActive(null, null), false);
    assert.strictEqual(P.areaFilterActive(null, 60), true);
});

test('areaRangeLabel은 면적 범위 문구를 만든다', () => {
    assert.strictEqual(P.areaRangeLabel(null, null), '');
    assert.strictEqual(P.areaRangeLabel(60, 85), '60~85㎡');
    assert.strictEqual(P.areaRangeLabel(115, null), '115㎡ 이상');
    assert.strictEqual(P.areaRangeLabel(null, 60), '60㎡ 이하');
    assert.strictEqual(P.areaRangeLabel(84.5, null), '84.5㎡ 이상');
});

// -------------------- 평형대 클러스터링 -------------------- //
test('clusterAreaGroups는 3㎡ 이내 면적을 하나의 평형대로 묶는다', () => {
    // 소수점 차이로 쪼개지던 59.87/59.99/60㎡ → '59㎡대' 하나
    const groups = P.clusterAreaGroups([59.87, 59.99, 60]);
    assert.strictEqual(groups.length, 1);
    assert.strictEqual(groups[0].label, '59㎡대');
    assert.deepStrictEqual(groups[0].areas, [59.87, 59.99, 60]);
    // 58~61 → 59㎡대, 82~86 → 84㎡대
    const g58 = P.clusterAreaGroups([58, 61]);
    assert.strictEqual(g58.length, 1);
    assert.strictEqual(g58[0].label, '59㎡대');
    const g82 = P.clusterAreaGroups([82, 86]);
    assert.strictEqual(g82.length, 1);
    assert.strictEqual(g82[0].label, '84㎡대');
    // 기존 대표 84.858은 그대로 '84㎡대'
    assert.strictEqual(P.clusterAreaGroups([84.858, 84.93])[0].label, '84㎡대');
});

test('clusterAreaGroups는 3㎡를 넘으면 평형대를 나눈다', () => {
    const groups = P.clusterAreaGroups([59.97, 84.858, 135.42]);
    assert.strictEqual(groups.length, 3);
    assert.deepStrictEqual(groups.map(g => g.label), ['59㎡', '84㎡', '135㎡']);
    // 한 면적만 있으면 '대' 없이 구간 라벨을 쓴다
    assert.strictEqual(P.clusterAreaGroups([84.858])[0].label, '84㎡');
    assert.strictEqual(P.clusterAreaGroups([]).length, 0);
});

test('areaGroupOf/filterHistoryByAreaGroup는 선택한 평형대만 남긴다', () => {
    const groups = P.clusterAreaGroups([59.87, 59.99, 60, 84.858]);
    const g59 = P.areaGroupOf(groups, 59.99);
    assert.strictEqual(g59.label, '59㎡대');
    const history = [
        { date: '20261201', excluUseAr: '59.87', dealAmount: '50,000' },
        { date: '20261202', excluUseAr: '84.858', dealAmount: '90,000' },
    ];
    assert.strictEqual(P.filterHistoryByAreaGroup(history, g59).length, 1);
    assert.strictEqual(P.filterHistoryByAreaGroup(history, null).length, 2);
    assert.strictEqual(P.areaGroupOf(groups, '70'), null);
});

test('buildDisplayName은 단지명과 카카오 이름이 다르면 함께 보여준다', () => {
    assert.strictEqual(P.buildDisplayName({ aptNm: '경희궁자이(2단지)', place_name: '경희궁자이2단지아파트' }), '경희궁자이(2단지)(경희궁자이2단지아파트)');
    assert.strictEqual(P.buildDisplayName({ aptNm: '잠실엘스', place_name: '잠실엘스아파트' }), '잠실엘스');
    assert.strictEqual(P.buildDisplayName({ aptNm: null, place_name: '중계동 503' }), '중계동 503');
});

// -------------------- 색/등급 -------------------- //
test('computeHeatBreaks/choroColorScale는 5단계 히트맵 색을 만든다', () => {
    const breaks = P.computeHeatBreaks([1, 2, 3, 4, 5, 6]);
    assert.deepStrictEqual(breaks, [2, 3, 4, 5]);
    // 0건은 뉴트럴 그레이
    assert.strictEqual(P.choroColorScale(0, breaks), '#e2e8f0');
    assert.strictEqual(P.choroColorScale(1, breaks), '#bae6fd');
    assert.strictEqual(P.choroColorScale(2, breaks), '#bae6fd');
    assert.strictEqual(P.choroColorScale(3, breaks), '#34d399');
    assert.strictEqual(P.choroColorScale(4, breaks), '#fbbf24');
    assert.strictEqual(P.choroColorScale(5, breaks), '#f97316');
    assert.strictEqual(P.choroColorScale(6, breaks), '#ef4444');
    assert.strictEqual(P.choroColorScale(60, breaks), '#ef4444');
    // 허가 모드는 같은 5단계를 인디고 계열로 구분한다
    assert.strictEqual(P.choroColorScale(6, breaks, 'permit'), '#1e1b4b');
    assert.strictEqual(P.choroColorScale(1, breaks, 'permit'), '#c7d2fe');
});

test('computeHeatBreaks는 단계 상한이 겹치지 않게 오름차순으로 만든다', () => {
    assert.deepStrictEqual(P.computeHeatBreaks([]), [1, 2, 3, 4]);
    assert.deepStrictEqual(P.computeHeatBreaks([0, 0, 1, 1, 1]), [1, 2, 3, 4]);
    const breaks = P.computeHeatBreaks([2, 10, 20, 30, 40, 50, 60, 70, 80, 90]);
    assert.strictEqual(breaks.length, 4);
    for (let i = 1; i < breaks.length; i++) assert.ok(breaks[i] > breaks[i - 1]);
});

test('choroLegend는 0건 + 5단계 구간 문구를 만든다', () => {
    const items = P.choroLegend('trade', [2, 3, 4, 5]);
    assert.deepStrictEqual(items.map(i => i.label), ['0건', '1~2건', '3건', '4건', '5건', '6건 이상']);
    assert.deepStrictEqual(items.map(i => i.color), ['#e2e8f0', '#bae6fd', '#34d399', '#fbbf24', '#f97316', '#ef4444']);
    const permit = P.choroLegend('permit', [2, 3, 4, 5]);
    assert.strictEqual(permit[5].color, '#1e1b4b');
});

test('pinTier/clusterTier는 건수에 따라 등급을 준다', () => {
    assert.strictEqual(P.pinTier(1), 'low');
    assert.strictEqual(P.pinTier(3), 'mid');
    assert.strictEqual(P.pinTier(10), 'high');
    assert.strictEqual(P.clusterTier(2), 'small');
    assert.strictEqual(P.clusterTier(10), 'medium');
    assert.strictEqual(P.clusterTier(50), 'large');
});

// -------------------- 전월 대비 등락률(롤링 30일) -------------------- //
test('changeWindows는 기준일 기준 최근 30일과 직전 30일 창을 만든다', () => {
    const w = P.changeWindows(new Date(2026, 11, 11));
    const day = d => P.dayNumber(d);
    assert.strictEqual(w.endDay - w.recentStartDay, 29);   // 최근 30일(양끝 포함)
    assert.strictEqual(w.recentStartDay - w.prevEndDay, 1);  // 바로 이어진 직전 30일
    assert.strictEqual(w.prevEndDay - w.prevStartDay, 29);
    assert.strictEqual(day(new Date(2026, 11, 11)), w.endDay);
    assert.strictEqual(day(new Date(2026, 10, 12)), w.recentStartDay);   // 11/12부터 최근 30일
    assert.strictEqual(day(new Date(2026, 10, 11)), w.prevEndDay);       // 직전 30일은 11/11까지
    assert.strictEqual(P.changeWindows(null), null);
});

test('buildLastUpdatedStatus는 실패/부분실패/지연을 구분한다', () => {
    const now = new Date(2026, 11, 15, 10, 0, 0).getTime();
    const failed = P.buildLastUpdatedStatus({
        status: 'failed', lastAttemptText: '2026-12-15 09:00:00',
        lastSuccessText: '2026-12-13 21:17:12', latestDate: '20261211',
    }, '2026-12-13 21:17:12', now);
    assert.strictEqual(failed.tone, 'failed');
    assert.ok(failed.sub.includes('마지막 성공'));

    const partial = P.buildLastUpdatedStatus({
        status: 'partial', failedDistricts: [{ code: '11215' }], latestDate: '20261211',
    }, '2026-12-15 09:00:00', now);
    assert.strictEqual(partial.tone, 'warn');
    assert.ok(partial.sub.includes('1개 구'));

    const stale = P.buildLastUpdatedStatus({ status: 'ok', lastAttemptText: '2026-12-12 09:00:00' }, '2026-12-12 09:00:00', now);
    assert.strictEqual(stale.tone, 'warn');
    assert.ok(stale.sub.includes('새 수집 없음'));

    const ok = P.buildLastUpdatedStatus({ status: 'ok', lastAttemptText: '2026-12-15 08:00:00', latestDate: '20261213' }, '2026-12-15 08:00:00', now);
    assert.strictEqual(ok.tone, '');
});

// -------------------- 면적·가격 요약 (상세 카드 · 핀) -------------------- //
test('areaBand/formatArea는 전용면적을 84㎡형 구간과 정확 표기로 나눈다', () => {
    assert.strictEqual(P.areaBand(84.858), 84);
    assert.strictEqual(P.areaBand(59.97), 59);
    assert.strictEqual(P.areaBand(null), null);
    assert.strictEqual(P.formatBand(84), '84㎡');
    assert.strictEqual(P.formatArea(84.858), '84.86㎡');
    assert.strictEqual(P.formatArea(84), '84㎡');
});

test('formatUk/formatUkDelta는 억·만 단위를 읽기 쉽게 쓴다', () => {
    assert.strictEqual(P.formatUk(17.1), '17.1억');
    assert.strictEqual(P.formatUk(9), '9억');
    assert.strictEqual(P.formatUk(15.66), '15.7억');
    assert.strictEqual(P.formatUkDelta(1.2), '+1.2억');
    assert.strictEqual(P.formatUkDelta(-0.5), '-5,000만');
    assert.strictEqual(P.formatUkDelta(0), null);
    assert.strictEqual(P.formatUkDelta(null), null);
});

test('pricePerPyeong은 전용 3.3㎡당 가격을 만원으로 낸다', () => {
    // 157,000만원 / (84.858㎡ / 3.305785) = 6,116만원
    assert.strictEqual(P.pricePerPyeong({ dealAmount: '157,000', excluUseAr: '84.858' }), 6116);
    assert.strictEqual(P.pricePerPyeong({ dealAmount: '157,000' }), null);
    assert.strictEqual(P.pricePerPyeong({ excluUseAr: '84.858' }), null);
    assert.strictEqual(P.formatManwon(6116), '6,116만');
});

test('summarizeTrades는 최근 거래·동일면적 등락·최고/최저·면적 구간을 낸다', () => {
    const history = [
        { date: '20261203', excluUseAr: '84.858', dealAmount: '157,000', floor: '4' },
        { date: '20261120', excluUseAr: '84.93', dealAmount: '145,000', floor: '12' },
        { date: '20261015', excluUseAr: '59.97', dealAmount: '112,000', floor: '3' },
    ];
    const s = P.summarizeTrades(history);
    assert.strictEqual(s.latest.uk, 15.7);
    assert.strictEqual(s.latest.floor, '4');
    assert.strictEqual(s.prev.sameArea, true);
    assert.strictEqual(s.deltaUk, 1.2);
    assert.strictEqual(P.formatUkDelta(s.deltaUk), '+1.2억');
    assert.strictEqual(s.minUk, 11.2);
    assert.strictEqual(s.maxUk, 15.7);
    assert.strictEqual(s.perPyeong, 6116);
    assert.deepStrictEqual(s.areaBands.map(b => b.label), ['59㎡', '84㎡']);
    assert.deepStrictEqual(s.areaBands.map(b => b.count), [1, 2]);
});

test('summarizeTrades는 같은 면적 거래가 없으면 직전 거래와 비교한다', () => {
    const s = P.summarizeTrades([
        { date: '20261203', excluUseAr: '84.858', dealAmount: '157,000', floor: '4' },
        { date: '20261015', excluUseAr: '59.97', dealAmount: '112,000', floor: '3' },
    ]);
    assert.strictEqual(s.prev.sameArea, false);
    assert.strictEqual(s.deltaUk, 4.5);
    const empty = P.summarizeTrades([]);
    assert.strictEqual(empty.latest, null);
    assert.strictEqual(empty.deltaUk, null);
});

test('filterHistoryByArea는 선택한 평형만 남긴다', () => {
    const history = [
        { date: '20261203', excluUseAr: '84.858', dealAmount: '157,000' },
        { date: '20261015', excluUseAr: '59.97', dealAmount: '112,000' },
    ];
    assert.strictEqual(P.filterHistoryByArea(history, 84).length, 1);
    assert.strictEqual(P.filterHistoryByArea(history, null).length, 2);
});

test('pinContent는 핀에 넣을 면적·가격·단지명을 만든다', () => {
    const point = {
        aptNm: '마포한강', place_name: '마포한강', count: 4,
        history: [
            { date: '20261203', excluUseAr: '84.858', dealAmount: '171,000', floor: '4' },
            { date: '20261120', excluUseAr: '84.93', dealAmount: '159,000', floor: '12' },
        ],
    };
    const trade = P.pinContent(point, 'trade');
    assert.strictEqual(trade.top, '84㎡');
    assert.strictEqual(trade.main, '17.1억');
    assert.strictEqual(trade.name, '마포한강 (4건)');

    const permit = P.pinContent({ aptNm: '마포한강', place_name: '마포한강', count: 2, history: [{ date: '20261209' }] }, 'permit');
    assert.strictEqual(permit.kind, 'permit');
    assert.strictEqual(permit.top, '토지허가');
    assert.strictEqual(permit.main, '2건');
});

test('sortPoints는 거래량순·가격순·가격변동률순을 내림차순/오름차순으로 정렬한다', () => {
    const a = { aptNm: 'A', count: 2, address: 'a', changePct: 1.2, history: [{ date: '20261203', excluUseAr: '84', dealAmount: '100,000' }] };
    const b = { aptNm: 'B', count: 5, address: 'b', changePct: -3.4, history: [{ date: '20261101', excluUseAr: '84', dealAmount: '300,000' }] };
    const c = { aptNm: 'C', count: 3, address: 'c', changePct: 0, history: [{ date: '20261210', excluUseAr: '59', dealAmount: '80,000' }] };
    const names = (key, dir) => P.sortPoints([a, b, c], key, dir).map(p => p.aptNm).join('');
    // 내림차순(기본)
    assert.strictEqual(names('volume'), 'BCA');
    assert.strictEqual(names('volume', 'desc'), 'BCA');
    assert.strictEqual(names('price'), 'BAC');
    assert.strictEqual(names('change'), 'ACB');
    assert.strictEqual(names('recent'), 'CAB');
    // 오름차순
    assert.strictEqual(names('volume', 'asc'), 'ACB');
    assert.strictEqual(names('price', 'asc'), 'CAB');
    assert.strictEqual(names('change', 'asc'), 'BCA');
    assert.strictEqual(names('recent', 'asc'), 'BAC');
});

test('sortPoints는 가격이 없는 단지를 어느 방향에서든 뒤로 보낸다', () => {
    const withPrice = { aptNm: 'P', count: 1, address: 'p', history: [{ date: '20261203', excluUseAr: '84', dealAmount: '90,000' }] };
    const noPrice = { aptNm: 'N', count: 9, address: 'n', history: [{ date: '20261209' }] };
    assert.strictEqual(P.sortPoints([noPrice, withPrice], 'price', 'desc').map(p => p.aptNm).join(''), 'PN');
    assert.strictEqual(P.sortPoints([noPrice, withPrice], 'price', 'asc').map(p => p.aptNm).join(''), 'PN');
});

test('sortPoints는 등락률이 없는(-) 단지를 가격변동률순 어느 방향에서든 뒤로 보낸다', () => {
    const up = { aptNm: 'U', count: 1, address: 'u', changePct: 2.4 };
    const down = { aptNm: 'D', count: 9, address: 'd', changePct: -1.8 };
    const none = { aptNm: 'N', count: 99, address: 'n', changePct: null };
    // 내림차순: 상승 → 하락 → '-'(비교 쌍 없음)
    assert.strictEqual(P.sortPoints([none, down, up], 'change', 'desc').map(p => p.aptNm).join(''), 'UDN');
    // 오름차순: 하락 → 상승 → '-'가 여전히 맨 뒤
    assert.strictEqual(P.sortPoints([none, down, up], 'change', 'asc').map(p => p.aptNm).join(''), 'DUN');
    // 비교 불가(undefined)도 같은 규칙
    const bare = { aptNm: 'B', count: 50, address: 'b' };
    assert.strictEqual(P.sortPoints([bare, up], 'change', 'asc').map(p => p.aptNm).join(''), 'UB');
});

test('pointSummary는 허가(금액 없음) 단지의 최근 날짜를 잃지 않는다', () => {
    const permitPoint = { aptNm: 'P', count: 3, history: [{ date: '20261209' }, { date: '20261120' }, { date: '20261201' }] };
    const summary = P.pointSummary(permitPoint);
    assert.strictEqual(summary.recentUk, null);
    assert.strictEqual(summary.recentDate, '20261209');
    assert.strictEqual(summary.count, 3);
});

test('areaGroupByCenter는 그룹 평균(center)으로 그룹을 찾는다', () => {
    // 탭이 들고 있는 값은 그룹 면적의 평균이라 실제 면적 값이 아니다(areaGroupOf로는 못 찾는다).
    const groups = P.clusterAreaGroups([59.98, 60.12, 84.9]);
    assert.strictEqual(groups.length, 2);
    const first = groups[0];
    assert.ok(Math.abs(first.center - (59.98 + 60.12) / 2) < 1e-9, 'center는 면적 평균');
    assert.strictEqual(P.areaGroupByCenter(groups, first.center), first);
    assert.strictEqual(P.areaGroupOf(groups, first.center), null);
    const history = [{ excluUseAr: 59.98, dealAmount: '90,000' }, { excluUseAr: 84.9, dealAmount: '150,000' }];
    assert.strictEqual(P.filterHistoryByAreaGroup(history, P.areaGroupByCenter(groups, first.center)).length, 1);
    assert.strictEqual(P.areaGroupByCenter(groups, 999), null);
});

test('calcComplexChangePct는 겹치는 평형대만 짝짓고 min(건수) 가중평균을 낸다', () => {
    const ref = new Date(2026, 11, 11);
    const history = [
        // 59㎡대: 직전 2건 평균 8억 → 최근 2건 평균 8.8억 = +10%
        { date: '20261020', excluUseAr: '59.9', dealAmount: '80,000' },
        { date: '20261025', excluUseAr: '60.1', dealAmount: '80,000' },
        { date: '20261120', excluUseAr: '59.9', dealAmount: '88,000' },
        { date: '20261125', excluUseAr: '60.1', dealAmount: '88,000' },
        // 84㎡대: 직전 1건 12억 → 최근 3건 12.6억 = +5%, 가중치 min(3,1)=1
        { date: '20261028', excluUseAr: '84.9', dealAmount: '120,000' },
        { date: '20261118', excluUseAr: '84.9', dealAmount: '126,000' },
        { date: '20261122', excluUseAr: '84.9', dealAmount: '126,000' },
        { date: '20261130', excluUseAr: '84.9', dealAmount: '126,000' },
    ];
    const pairs = P.changePairsForHistory(history, ref);
    assert.strictEqual(pairs.length, 2);
    const small = pairs.find(p => p.recentAvg === 8.8);
    assert.strictEqual(small.weight, 2);
    assert.ok(Math.abs(small.pct - 10) < 1e-9);
    const big = pairs.find(p => p.recentAvg === 12.6);
    assert.strictEqual(big.weight, 1);
    assert.ok(Math.abs(big.pct - 5) < 1e-9);
    // 가중평균 (10×2 + 5×1) / 3 = 8.33 → 표본 수축 W/(W+3), W=3 → ×3/6
    assert.ok(Math.abs(P.calcComplexChangePct(history, ref) - (25 / 3) * (3 / 6)) < 1e-9);
});

test('calcComplexChangePct는 두 창에 겹치는 평형대가 없으면 0을 돌려준다', () => {
    const ref = new Date(2026, 11, 11);
    // 직전 30일 거래만 있고 최근 거래 없음
    assert.strictEqual(P.calcComplexChangePct([
        { date: '20261020', excluUseAr: '84.9', dealAmount: '100,000' },
    ], ref), 0);
    // 최근 거래만 있고 직전 거래 없음
    assert.strictEqual(P.calcComplexChangePct([
        { date: '20261120', excluUseAr: '84.9', dealAmount: '100,000' },
    ], ref), 0);
    // 평형대가 다르면(59㎡ 직전 ↔ 84㎡ 최근) 짝이 없다
    assert.strictEqual(P.calcComplexChangePct([
        { date: '20261020', excluUseAr: '59.9', dealAmount: '80,000' },
        { date: '20261120', excluUseAr: '84.9', dealAmount: '130,000' },
    ], ref), 0);
    // 두 창 밖(60일 넘게 전)은 비교하지 않는다
    assert.strictEqual(P.calcComplexChangePct([
        { date: '20260901', excluUseAr: '84.9', dealAmount: '100,000' },
        { date: '20261120', excluUseAr: '84.9', dealAmount: '100,000' },
    ], ref), 0);
    assert.strictEqual(P.calcComplexChangePct([], ref), 0);
    assert.strictEqual(P.calcComplexChangePct([{ date: '20261120' }], ref), 0);
});

test('calcRegionChangePct는 (단지+평형대) 쌍을 ±15%로 캡하고 소표본을 수축한다', () => {
    const ref = new Date(2026, 11, 11);
    // 단지 1: 5억 → 10억 (+100%, 캡 적용 전) / 단지 2: +5%
    const pointA = {
        history: [
            { date: '20261020', excluUseAr: '84.9', dealAmount: '50,000' },
            { date: '20261120', excluUseAr: '84.9', dealAmount: '100,000' },
        ],
    };
    const pointB = {
        history: [
            { date: '20261021', excluUseAr: '84.9', dealAmount: '100,000' },
            { date: '20261121', excluUseAr: '84.9', dealAmount: '105,000' },
        ],
    };
    // 캡을 주지 않으면 +100%가 그대로 영향한다: (100+5)/2 = 52.5 → W=2 수축 ×2/12
    const uncapped = P.calcRegionChangePct([pointA, pointB], ref, 1000);
    assert.ok(Math.abs(uncapped - 52.5 * (2 / 12)) < 1e-9, `uncapped=${uncapped}`);
    // 기본 캡(±15%): (15×1 + 5×1) / 2 = 10 → W=2 수축 ×2/14... (=10×2/12)
    assert.ok(Math.abs(P.calcRegionChangePct([pointA, pointB], ref) - 10 * (2 / 12)) < 1e-9);
    // 단일 쌍(W=1)은 캡값 15%를 그대로 보이지 않고 ×1/11로 눌린다
    assert.ok(Math.abs(P.calcRegionChangePct([pointA], ref) - P.REGION_CHANGE_CAP / 11) < 1e-9);
    assert.strictEqual(P.calcRegionChangePct([], ref), 0);
});

test('shrinkChangePct는 W/(W+k)로 소표본 등락률을 0% 쪽으로 당긴다', () => {
    // 단지(k=3): 1건짜리 쌍은 1/4, 3건은 1/2
    assert.ok(Math.abs(P.shrinkChangePct(10, 1, 3) - 2.5) < 1e-9);
    assert.ok(Math.abs(P.shrinkChangePct(10, 3, 3) - 5) < 1e-9);
    assert.ok(Math.abs(P.shrinkChangePct(10, 97, 3) - 9.7) < 1e-9);   // 표본이 쌓이면 원값에 수렴
    // 구/동(k=10): W=4 → 4/14
    assert.ok(Math.abs(P.shrinkChangePct(11.2, 4, P.REGION_SHRINK_K) - 3.2) < 1e-9);
    // 수축 없음/표본 없음
    assert.strictEqual(P.shrinkChangePct(10, 5, 0), 10);
    assert.strictEqual(P.shrinkChangePct(10, 0, 3), 0);
    assert.strictEqual(P.shrinkChangePct(NaN, 5, 3), 0);
    assert.strictEqual(P.COMPLEX_SHRINK_K, 3);
    assert.strictEqual(P.REGION_SHRINK_K, 10);
});

test('calcComplexChangePct는 1건짜리 소표본의 +91.8%를 수축해 보여준다', () => {
    const ref = new Date(2026, 11, 11);
    // 직전 1건 1억 → 최근 1건 1.918억 = +91.8% (한 건씩이라 그대로 보이면 과장)
    const history = [
        { date: '20261020', excluUseAr: '84.9', dealAmount: '100,000' },
        { date: '20261120', excluUseAr: '84.9', dealAmount: '191,800' },
    ];
    const pairs = P.changePairsForHistory(history, ref);
    assert.strictEqual(pairs.length, 1);
    assert.ok(Math.abs(pairs[0].pct - 91.8) < 1e-9);
    assert.strictEqual(pairs[0].weight, 1);
    // W=1 → ×1/4 = 22.95% (91.8%가 아니라)
    assert.ok(Math.abs(P.calcComplexChangePct(history, ref) - 91.8 * (1 / 4)) < 1e-9);
    const index = P.computeChangeIndex([{ lat: 37.5, lng: 127, sggCd: '11440', history }], ref, { 11440: '테스트구' });
    assert.ok(Math.abs(index.complex[P.keyOf(37.5, 127)] - 91.8 * (1 / 4)) < 1e-9);
    // 구는 쌍을 ±15%로 캡하고 W=1로 수축: 15 × 1/11
    assert.ok(Math.abs(index.gu['테스트구'] - P.REGION_CHANGE_CAP / 11) < 1e-9);
});

test('구 등락률은 W=4(광진구 규모)에서 +11.2%가 +3.2%로 안정된다', () => {
    const ref = new Date(2026, 11, 11);
    const point = (recent) => ({
        history: [
            { date: '20261020', excluUseAr: '84.9', dealAmount: '100,000' },
            { date: '20261120', excluUseAr: '84.9', dealAmount: recent },
        ],
    });
    // 쌍 4개 × 가중치 1 → W=4, 가중평균 (15+14+10+5.8)/4 = 11.2%
    const points = [point('115,000'), point('114,000'), point('110,000'), point('105,800')];
    const raw = P.weightedChangePct(
        [15, 14, 10, 5.8].map(pct => ({ pct, recentCount: 1, prevCount: 1 })), P.REGION_CHANGE_CAP);
    assert.ok(Math.abs(raw - 11.2) < 1e-9);
    const shrunk = P.calcRegionChangePct(points, ref);
    assert.ok(Math.abs(shrunk - 11.2 * (4 / 14)) < 1e-9, `shrunk=${shrunk}`);
    assert.ok(shrunk > 2 && shrunk < 3.5, '광진구 규모는 +2~3%대로 안정');
    // 표본이 쌓인 구(W=200)는 수축해도 원값 가까이 남는다: 4 × 200/210
    assert.ok(Math.abs(P.regionChangePct([{ pct: 4, recentCount: 200, prevCount: 200 }]) - 4 * (200 / 210)) < 1e-9);
});

test('computeChangeIndex는 단지·구·동 등락률을 한 번에 색인한다', () => {
    const ref = new Date(2026, 11, 11);
    const point = (lat, lng, sggCd, address, prev, recent) => ({
        lat, lng, sggCd, address,
        history: [
            { date: '20261020', excluUseAr: '84.9', dealAmount: prev },
            { date: '20261120', excluUseAr: '84.9', dealAmount: recent },
        ],
    });
    const data = [
        point(37.55, 126.92, '11440', '서울특별시 마포구 아현동 1', '100,000', '110,000'),   // +10%
        point(37.56, 126.93, '11440', '서울특별시 마포구 아현동 2', '100,000', '90,000'),     // -10%
        point(37.30, 126.90, '41111', '경기도 수원시 팔달구 3', '100,000', '105,000'),
    ];
    const index = P.computeChangeIndex(data, ref, { 11440: '마포구', 41111: '수원시' });
    const key = P.keyOf(37.55, 126.92);
    // 단지: 가중평균 10% → W=1 수축 ×1/4
    assert.ok(Math.abs(index.complex[key] - 10 * (1 / 4)) < 1e-9);
    assert.strictEqual(Object.keys(index.complex).length, 3);
    assert.ok(Math.abs(index.gu['마포구']) < 1e-9);   // (+10 -10)/2 = 0 → 수축해도 0
    assert.ok(Math.abs(index.gu['수원시'] - 5 * (1 / 11)) < 1e-9);
    assert.ok(Math.abs(index.dong['마포구 아현동']) < 1e-9);
    assert.strictEqual(index.dong['경기도 수원시 팔달구 3'], undefined);   // 서울 동만 만든다
    // 비교 쌍이 없는 단지는 null로 남는다('-' 표시·가격변동률순 맨 뒤)
    const bare = P.computeChangeIndex([{ lat: 37.5, lng: 127, sggCd: '11440', history: [] }], ref, { 11440: '마포구' });
    assert.strictEqual(bare.complex[P.keyOf(37.5, 127)], null);
    assert.deepStrictEqual(bare.gu, {});
});

test('formatChangePct/changeDirection은 부호와 방향을 쓰고 0%·비교 불가는 - 로 보인다', () => {
    assert.strictEqual(P.formatChangePct(2.06), '▲+2.1%');
    assert.strictEqual(P.formatChangePct(-1.44), '▼-1.4%');
    // 변동률 0%(반올림해 0.0)은 '0%'가 아니라 하이픈
    assert.strictEqual(P.formatChangePct(0.04), '-');
    assert.strictEqual(P.formatChangePct(0), '-');
    assert.strictEqual(P.formatChangePct(-0.04), '-');
    // 비교 불가/미산출도 하이픈
    assert.strictEqual(P.formatChangePct(null), '-');
    assert.strictEqual(P.formatChangePct(undefined), '-');
    assert.strictEqual(P.formatChangePct(NaN), '-');
    assert.strictEqual(P.changeDirection(3.2), 'up');
    assert.strictEqual(P.changeDirection(-1.8), 'down');
    assert.strictEqual(P.changeDirection(0.01), 'flat');
    assert.strictEqual(P.changeDirection(null), 'flat');
    assert.strictEqual(P.changePinColor(3.2), '#ef4444');
    assert.strictEqual(P.changePinColor(-1.8), '#2563eb');
    assert.strictEqual(P.changePinColor(0), '#64748b');
    // 정렬용 값은 null을 보존한다(0으로 뭉개지 않는다)
    assert.strictEqual(P.changeValue(0), 0);
    assert.strictEqual(P.changeValue(null), null);
    assert.strictEqual(P.changeValue(undefined), null);
    assert.strictEqual(P.changeValue(''), null);
    assert.strictEqual(P.changeValue('1.5'), 1.5);
});

test('changeColorScale는 0%~±5% 연속 그라데이션이고 완전 0%만 보합 회색이다', () => {
    // 화면에 '-'로 보이는 0%·비교 불가만 회색으로 둔다.
    [0, null, undefined, NaN, '', 0.04, -0.04].forEach(pct => {
        assert.strictEqual(P.changeColorScale(pct), P.HEAT_ZERO_COLOR, `보합 ${pct}`);
    });
    // ±0.1%는 회색이 아니라 연한 분홍/하늘로 확실히 색이 입혀진다.
    const upTiny = P.changeColorScale(0.1);
    const downTiny = P.changeColorScale(-0.1);
    assert.notStrictEqual(upTiny, P.HEAT_ZERO_COLOR);
    assert.notStrictEqual(downTiny, P.HEAT_ZERO_COLOR);
    const upRgb = P.hexToRgb(upTiny);
    const downRgb = P.hexToRgb(downTiny);
    assert.ok(upRgb[0] > upRgb[1] && upRgb[1] === upRgb[2], `연분홍 ${upTiny}`);
    assert.ok(upRgb[0] >= 240 && upRgb[1] >= 190, `아주 연한 분홍 ${upTiny}`);
    assert.ok(downRgb[2] > downRgb[1] && downRgb[1] > downRgb[0], `연하늘 ${downTiny}`);
    assert.ok(downRgb[2] >= 235, `아주 연한 하늘 ${downTiny}`);
    // ±0.5%(예전엔 보합이던 구간)도 색을 입힌다.
    assert.notStrictEqual(P.changeColorScale(0.5), P.HEAT_ZERO_COLOR);
    assert.notStrictEqual(P.changeColorScale(-0.5), P.HEAT_ZERO_COLOR);
    // 가운데(±2.5%)는 램프 중간색, ±5% 이상은 끝색으로 고정된다.
    assert.strictEqual(P.changeColorScale(2.5), '#ef4444');
    assert.strictEqual(P.changeColorScale(-2.5), '#3b82f6');
    assert.strictEqual(P.changeColorScale(5), '#b91c1c');
    assert.strictEqual(P.changeColorScale(10), '#b91c1c');
    assert.strictEqual(P.changeColorScale(-5), '#1d4ed8');
    assert.strictEqual(P.changeColorScale(-10), '#1d4ed8');
});

test('changeColorScale는 구간이 끊기지 않고 등락률에 따라 매끄럽게 진해진다', () => {
    const steps = [];
    for (let i = 1; i <= 50; i++) steps.push(i / 10);   // 0.1% ~ 5.0%
    const lum = hex => {
        const rgb = P.hexToRgb(hex);
        return 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
    };
    // 상승: 커질수록 어두워지고(단조), 이웃 0.1% 차이는 조금씩만 달라진다(끊김 없음).
    for (let i = 1; i < steps.length; i++) {
        const a = P.changeColorScale(steps[i - 1]);
        const b = P.changeColorScale(steps[i]);
        assert.ok(lum(b) <= lum(a) + 1e-9, `상승 단조 ${steps[i]}`);
        assert.notStrictEqual(a, b, `상승 단계 구분 ${steps[i]}`);
        assert.ok(Math.abs(P.hexToRgb(b)[1] - P.hexToRgb(a)[1]) <= 20, `상승 이웃 차이 ${steps[i]}`);
    }
    // 하락: 절댓값이 커질수록 어두워지고 이웃 차이가 작다.
    for (let i = 1; i < steps.length; i++) {
        const a = P.changeColorScale(-steps[i - 1]);
        const b = P.changeColorScale(-steps[i]);
        assert.ok(lum(b) <= lum(a) + 1e-9, `하락 단조 ${steps[i]}`);
        assert.notStrictEqual(a, b, `하락 단계 구분 ${steps[i]}`);
        assert.ok(Math.abs(P.hexToRgb(b)[0] - P.hexToRgb(a)[0]) <= 20, `하락 이웃 차이 ${steps[i]}`);
    }
    // 색 혼합 도우미: 양 끝과 가운데
    assert.strictEqual(P.mixHex('#000000', '#ffffff', 0.5), '#808080');
    assert.strictEqual(P.rampColorAt(['#000000', '#ffffff', '#000000'], 0.5), '#ffffff');
    assert.strictEqual(P.rgbToHex([254, 226, 226]), '#fee2e2');
    assert.strictEqual(P.hexToRgb('#fee2e2').join(','), '254,226,226');
});

test('changeLegend는 -5%~+5% 그라데이션 바 하나와 보합(0%) 칩만 돌려준다', () => {
    const legend = P.changeLegend();
    assert.strictEqual(legend.type, 'gradient');
    assert.strictEqual(legend.flat, P.HEAT_ZERO_COLOR);
    assert.strictEqual(legend.flatLabel, '보합(0%)');
    assert.deepStrictEqual(legend.ticks, ['-5%', '0%', '+5%']);
    assert.strictEqual(legend.gradient, P.changeGradientCss());
    // 왼쪽 진한 파랑 → 가운데 보합 회색 → 오른쪽 진한 빨강
    assert.strictEqual(legend.gradient.indexOf('linear-gradient(90deg,'), 0);
    assert.ok(legend.gradient.includes('#1d4ed8 0%'), legend.gradient);
    assert.ok(legend.gradient.includes('#e2e8f0 50%'), legend.gradient);
    assert.ok(legend.gradient.includes('#b91c1c 100%'), legend.gradient);
    // 범례 위치의 색은 실제 채움색과 같다(±2.5% = 25%·75% 지점)
    assert.ok(legend.gradient.includes('#3b82f6 25%'), legend.gradient);
    assert.ok(legend.gradient.includes('#ef4444 75%'), legend.gradient);
    // 예전 7개 칩(배열) 형태는 남지 않는다.
    assert.strictEqual(Array.isArray(legend), false);
});


test('getMarkerMaxLevel은 모바일(≤768px) 5 / 태블릿·PC(>768px) 4로 마커 전환 임계를 나눈다', () => {
    // 768px 이하는 모바일: 동 코로플레스의 마지막 단계(레벨 5)에서도 핀·클러스터
    for (const width of [390, 431, 767, 768]) {
        assert.strictEqual(P.getMarkerMaxLevel(width), 5, `${width}px는 모바일 기준`);
    }
    // 768px을 넘으면 태블릿·PC: 레벨 5~6은 동 코로플레스 그대로
    for (const width of [769, 1024, 1280, 1920]) {
        assert.strictEqual(P.getMarkerMaxLevel(width), 4, `${width}px는 넓은 화면 기준`);
    }
    // 폭을 모르면(0·NaN) 기존 동작인 4
    assert.strictEqual(P.getMarkerMaxLevel(0), 4);
    assert.strictEqual(P.getMarkerMaxLevel(undefined), 4);
    assert.strictEqual(P.getMarkerMaxLevel(NaN), 4);
    // 경계값·기준 레벨 상수도 함께 내보낸다(앱이 같은 값을 쓴다).
    assert.strictEqual(P.MARKER_BREAKPOINT_PX, 768);
    assert.strictEqual(P.MARKER_MAX_LEVEL_MOBILE, 5);
    assert.strictEqual(P.MARKER_MAX_LEVEL_WIDE, 4);
});


test('pinContent는 등락률 모드에서 핀 위에 ▲+2.1%와 최근가를 넣는다', () => {
    const point = {
        aptNm: '래미안', place_name: '래미안아파트', count: 4, changePct: 2.1,
        history: [{ date: '20261120', excluUseAr: '84.9', dealAmount: '171,000' }],
    };
    const content = P.pinContent(point, 'trade', 'change');
    assert.strictEqual(content.kind, 'change');
    assert.strictEqual(content.tone, 'up');
    assert.strictEqual(content.top, '▲+2.1%');
    assert.strictEqual(content.main, '17.1억');
    // 마커 아래 배지는 거래량 모드와 같은 '단지명 (N건)' (등락률은 핀 위 박스에만)
    assert.strictEqual(content.name, '래미안 (4건)');
    // 거래량 모드는 기존 그대로
    assert.strictEqual(P.pinContent(point, 'trade', 'count').kind, 'trade');
    // 비교 불가 단지는 핀 위가 '-'이고 배지는 건수를 그대로 쓴다
    const bare = P.pinContent({ aptNm: '한강', place_name: '한강', count: 2, changePct: null }, 'trade', 'change');
    assert.strictEqual(bare.top, '-');
    assert.strictEqual(bare.tone, 'flat');
    assert.strictEqual(bare.name, '한강 (2건)');
});

test('medianPyeongPrice/priceFor84Uk는 평당가 중앙값과 84㎡ 환산가를 낸다', () => {
    // 33.05785㎡ = 10평, 66.1157㎡ = 20평 (평당가 = 거래가 ÷ 평 수)
    const record = (area, amount) => ({ date: '20261201', excluUseAr: area, dealAmount: amount });
    const pyeongRecord = [
        record('33.05785', '50,000'),   // 5,000만/평
        record('66.1157', '140,000'),   // 7,000만/평
        record('66.1157', '80,000'),    // 4,000만/평
    ];
    // 홀수 건: 가운데 값
    assert.strictEqual(P.medianPyeongPrice([{ count: 3, history: pyeongRecord }]), 5000);
    // 짝수 건: 가운데 두 값의 평균
    const evenHistory = pyeongRecord.concat([record('33.05785', '30,000')]);   // 3,000만/평
    assert.strictEqual(P.medianPyeongPrice([{ count: 4, history: evenHistory }]), 4500);
    // 극단치 1건(평당 5억)이 들어와도 중앙값은 그대로다
    const withOutlier = evenHistory.concat([record('33.05785', '500,000')]);
    assert.strictEqual(P.medianPyeongPrice([{ count: 5, history: withOutlier }]), 5000);
    // 금액·면적이 없는 거래(허가 데이터)만 있으면 null → '-'
    assert.strictEqual(P.medianPyeongPrice([{ count: 1, history: [{ date: '20261209' }] }]), null);
    assert.strictEqual(P.medianPyeongPrice([]), null);
    // 84㎡ 환산가 = 중앙 평당가 × (84 ÷ 3.305785) → 억
    assert.strictEqual(P.priceFor84Uk(5000), 12.71);   // 5,000만 × 25.41평 = 12.7억
    assert.strictEqual(P.priceFor84Uk(null), null);
    assert.strictEqual(P.format84Price(12.7), '12.7억');
    assert.strictEqual(P.format84Price(9), '9.0억');
    assert.strictEqual(P.format84Price(null), '-');
    assert.strictEqual(P.formatPyeongPrice(12762), '평당 12,762만');
    assert.strictEqual(P.formatPyeongPrice(null), '-');
});

test('districtRows는 구별 건수·중앙 평당가·84㎡ 환산가·등락률을 묶는다', () => {
    const record = (area, amount) => ({ date: '20261201', excluUseAr: area, dealAmount: amount });
    const points = [
        { count: 2, sggCd: '11440', history: [record('33.05785', '50,000'), record('66.1157', '140,000')] },
        { count: 3, sggCd: '11440', history: [record('66.1157', '80,000')] },
        { count: 4, sggCd: '41111', history: [record('66.1157', '100,000')] },
    ];
    const nameOf = item => ({ 11440: '마포구', 41111: '수원시' }[item.sggCd] || '기타');
    const rows = P.districtRows(points, nameOf, { '마포구': 2.06 });
    assert.strictEqual(rows.length, 2);
    const mapo = rows.find(row => row.name === '마포구');
    const suwon = rows.find(row => row.name === '수원시');
    assert.strictEqual(mapo.count, 5);
    // [4,000 / 5,000 / 7,000]만 → 중앙값 5,000만/평, 84㎡ 환산 12.7억
    assert.strictEqual(mapo.pyeongPrice, 5000);
    assert.strictEqual(mapo.price84Uk, 12.71);
    assert.strictEqual(mapo.changePct, 2.06);
    // 등락률 색인에 없는 구는 null → '-'
    assert.strictEqual(suwon.count, 4);
    assert.strictEqual(suwon.changePct, null);
    assert.strictEqual(P.districtRows([], nameOf, {}).length, 0);
});

test('sortDistricts는 거래량·평당가·등락률을 내림/오름차순으로 정렬하고 null은 뒤로 보낸다', () => {
    const a = { name: 'A', count: 5, pyeongPrice: 3000, price84Uk: 7.6, changePct: 1.2 };
    const b = { name: 'B', count: 9, pyeongPrice: null, price84Uk: null, changePct: null };
    const c = { name: 'C', count: 3, pyeongPrice: 4000, price84Uk: 10.2, changePct: -2 };
    const names = (key, dir) => P.sortDistricts([a, b, c], key, dir).map(row => row.name).join('');
    assert.strictEqual(names('volume'), 'BAC');
    assert.strictEqual(names('volume', 'desc'), 'BAC');
    assert.strictEqual(names('volume', 'asc'), 'CAB');
    assert.strictEqual(names('price', 'desc'), 'CAB');   // 평당가 없는 구는 뒤
    assert.strictEqual(names('price', 'asc'), 'ACB');
    assert.strictEqual(names('change', 'desc'), 'ACB');
    assert.strictEqual(names('change', 'asc'), 'CAB');
    // 동률은 거래량 많은 순 → 이름 순
    const tie = [{ name: 'Z', count: 1, pyeongPrice: 5000 }, { name: 'Y', count: 7, pyeongPrice: 5000 }];
    assert.strictEqual(P.sortDistricts(tie, 'price', 'desc').map(row => row.name).join(''), 'YZ');
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
