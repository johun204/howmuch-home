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

test('buildDisplayName은 단지명과 카카오 이름이 다르면 함께 보여준다', () => {
    assert.strictEqual(P.buildDisplayName({ aptNm: '경희궁자이(2단지)', place_name: '경희궁자이2단지아파트' }), '경희궁자이(2단지)(경희궁자이2단지아파트)');
    assert.strictEqual(P.buildDisplayName({ aptNm: '잠실엘스', place_name: '잠실엘스아파트' }), '잠실엘스');
    assert.strictEqual(P.buildDisplayName({ aptNm: null, place_name: '중계동 503' }), '중계동 503');
});

// -------------------- 색/등급 -------------------- //
test('computeBreaks/choroColorScale는 3단계 색을 만든다', () => {
    const breaks = P.computeBreaks([1, 2, 3, 4, 5, 6]);
    assert.strictEqual(P.choroColorScale(0, breaks), '#dfe6e9');
    assert.strictEqual(P.choroColorScale(1, breaks), '#3498db');
    assert.strictEqual(P.choroColorScale(6, breaks), '#e74c3c');
});

test('pinTier/clusterTier는 건수에 따라 등급을 준다', () => {
    assert.strictEqual(P.pinTier(1), 'low');
    assert.strictEqual(P.pinTier(3), 'mid');
    assert.strictEqual(P.pinTier(10), 'high');
    assert.strictEqual(P.clusterTier(2), 'small');
    assert.strictEqual(P.clusterTier(10), 'medium');
    assert.strictEqual(P.clusterTier(50), 'large');
});

// -------------------- 수집 상태 배지 -------------------- //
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

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
