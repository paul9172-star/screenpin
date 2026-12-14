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

const NODE_API_GLOSS: Record<string, string> = {
  readFileSync: '파일 읽기',
  writeFileSync: '파일 쓰기',
  existsSync: '파일 존재 확인',
  readdirSync: '디렉터리 읽기',
  createHash: 'Node 암호화 API',
};

/**
 * 번들 단계에서야 드러난 서버 코드(E_SERVER_ONLY)의 폴백 카드용 구체 사유.
 * Vite 오류 메시지에서 어느 파일이 어떤 Node API를 가져왔는지 뽑아 적는다.
 */
export function serverOnlyDetail(message: string): string | undefined {
  const m = message.match(/"(\w+)" is not exported by "__vite-browser-external"/);
  if (!m) return undefined;
  const api = m[1]!;
  const file = message.match(/^(.+?)(?:\s*\(\d+:\d+\))?:/)?.[1]?.trim();
  const where = file && !file.includes('"') ? `\`${file}\`가 ` : '';
  const gloss = NODE_API_GLOSS[api] ? ` (${NODE_API_GLOSS[api]})` : '';
  return `번들 과정에서 ${where}Node 전용 API \`${api}\`${gloss}를 가져오는 것이 확인됐습니다. 브라우저에서는 실행할 수 없는 코드라 앱 없이 그릴 수 없습니다. 데이터를 props나 API 응답으로 받는 표시 컴포넌트로 분리하면 그 부분은 격리 렌더할 수 있고, 전체 화면은 Preview에서 확인할 수 있습니다.`;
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
