/** Error codes from spec §5.3-c-5 plus the two the spike surfaced. */
export type BundleErrorCode =
  | 'E_MODULE_NOT_FOUND'
  | 'E_SERVER_ONLY'
  | 'E_CSS_MISSING'
  | 'E_BUNDLE_TOO_LARGE'
  | 'E_TIMEOUT'
  | 'E_PATH'
  | 'E_BUILD_FAIL';

export function classifyBuildError(message: string): BundleErrorCode {
  if (/^TIMEOUT|E_TIMEOUT/.test(message)) return 'E_TIMEOUT';
  if (/E_BUNDLE_TOO_LARGE/.test(message)) return 'E_BUNDLE_TOO_LARGE';
  // Vite replaces Node built-ins with an empty browser stub; a named import from it means server code got pulled in
  if (
    /__vite-browser-external|"(readFileSync|writeFileSync|existsSync|readdirSync|createHash)" is not exported/.test(
      message,
    )
  )
    return 'E_SERVER_ONLY';
  if (/neither absolute nor relative paths/.test(message)) return 'E_PATH';
  if (/Could not resolve|Failed to resolve|Cannot find module|ENOENT|is not exported by/i.test(message))
    return 'E_MODULE_NOT_FOUND';
  if (/postcss|tailwind|\.s?css\b|@apply|Unknown at rule/i.test(message)) return 'E_CSS_MISSING';
  return 'E_BUILD_FAIL';
}

/** One-line Korean copy for PR comments and fallback cards (spec §4.6: cause + next action). */
export const ERROR_COPY: Record<BundleErrorCode, string> = {
  E_MODULE_NOT_FOUND: '가져오는 모듈을 찾지 못했어요. 경로 alias나 패키지 설치를 확인해 주세요.',
  E_SERVER_ONLY: '서버에서만 도는 코드라 앱 없이 그릴 수 없어요.',
  E_CSS_MISSING: '스타일을 처리하지 못했어요. PostCSS/Tailwind 설정을 확인해 주세요.',
  E_BUNDLE_TOO_LARGE: '번들이 15MB를 넘었어요.',
  E_TIMEOUT: '빌드 제한 시간을 넘었어요.',
  E_PATH: '경로를 처리하지 못했어요. Screenproof 쪽 문제일 수 있으니 이슈로 알려 주세요.',
  E_BUILD_FAIL: '화면을 그리지 못했어요. 펼쳐서 빌드 로그를 확인해 주세요.',
};
