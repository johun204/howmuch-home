"""Node가 없는 환경에서도 프론트 순수 함수 테스트(test_pure.js)를 실행한다.

    python3 tools/run_pure_tests.py

test_pure.js는 node로 그대로 실행할 수 있게 유지하고, 이 스크립트는 같은 파일을
QuickJS(pip install quickjs) 위에서 돌리기 위해 require/assert/process 만 흉내 낸다.
"""
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent

ASSERT_SHIM = r"""
var __failures = [];
var passed = 0;
var failed = 0;
function __stringify(v) {
    try { return JSON.stringify(v); } catch (e) { return String(v); }
}
var assert = {
    ok: function (v, msg) { if (!v) throw new Error(msg || 'expected truthy, got ' + __stringify(v)); },
    strictEqual: function (a, b, msg) {
        if (a !== b) throw new Error((msg ? msg + ': ' : '') + 'expected ' + __stringify(b) + ' but got ' + __stringify(a));
    },
    deepStrictEqual: function (a, b, msg) {
        var sa = __stringify(a), sb = __stringify(b);
        if (sa !== sb) throw new Error((msg ? msg + ': ' : '') + 'expected ' + sb + ' but got ' + sa);
    },
    notStrictEqual: function (a, b, msg) { if (a === b) throw new Error(msg || 'expected values to differ'); },
};
var console = {
    log: function () {},
    error: function () { __failures.push(Array.prototype.join.call(arguments, ' ')); },
};
"""

RUNNER = r"""
JSON.stringify({ passed: passed, failed: failed, failures: __failures });
"""

# 해상도별 마커 전환 임계(pure.js getMarkerMaxLevel)는 배포 조건이라 러너에서도 직접 확인한다.
#   모바일(≤768px) 5 / 태블릿·PC(>768px) 4 — test_pure.js의 같은 이름 테스트와 한 쌍이다.
MARKER_LEVEL_CASES = [(390, 5), (768, 5), (1024, 4), (1280, 4)]
MARKER_LEVEL_SCRIPT = (
    'JSON.stringify(['
    + ','.join(str(width) for width, _ in MARKER_LEVEL_CASES)
    + '].map(function (w) { return P.getMarkerMaxLevel(w); }));'
)


def main():
    try:
        import quickjs
    except ImportError:
        print('quickjs가 없습니다. pip install quickjs 후 다시 실행하세요.', file=sys.stderr)
        return 2

    pure_src = (ROOT / 'pure.js').read_text(encoding='utf-8')
    test_src = (ROOT / 'test_pure.js').read_text(encoding='utf-8')

    # node 전용 구문(require, process.exit, 최종 집계 로그) 제거
    body = re.sub(r"^const assert = require\('assert'\);$", '', test_src, flags=re.M)
    body = re.sub(r"^const P = require\('./pure\.js'\);$", '', body, flags=re.M)
    body = re.sub(r"^let passed = 0;$", '', body, flags=re.M)
    body = re.sub(r"^let failed = 0;$", '', body, flags=re.M)
    body = body.split("console.log(`\\n${passed} passed")[0]

    ctx = quickjs.Context()
    ctx.eval('var module = { exports: {} }; var window = undefined;')
    ctx.eval(pure_src)
    ctx.eval('var P = module.exports;')
    ctx.eval(ASSERT_SHIM)
    ctx.eval(body)
    result = ctx.eval(RUNNER)
    summary = json.loads(result)
    failures = list(summary['failures'])
    # getMarkerMaxLevel: 모바일 390·768 → 5, 태블릿·PC 1024·1280 → 4
    got = json.loads(ctx.eval(MARKER_LEVEL_SCRIPT))
    for (width, expected), actual in zip(MARKER_LEVEL_CASES, got):
        if actual != expected:
            failures.append(
                f'getMarkerMaxLevel({width}) === {expected} (got {actual!r})')
    for failure in failures:
        print(f'  ✗ {failure}')
    print(f"{summary['passed']} passed, {len(failures)} failed")
    return 0 if not failures else 1


if __name__ == '__main__':
    sys.exit(main())
