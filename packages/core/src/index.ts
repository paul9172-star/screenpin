export * from './api-mock';
export * from './classify';
export * from './client-boundary';
export * from './components';
export * from './diff';
export * from './git';
export * from './literals';
export * from './mock';
export * from './parent';
export * from './paths';
export * from './rules';
export * from './schema';

/** Files never treated as UI components (spec FR-01). */
export const DEFAULT_EXCLUDE: RegExp[] = [
  /\.(test|spec|stories)\.[jt]sx$/,
  /(^|\/)__(tests|mocks)__\//,
  /\.d\.ts$/,
  /(^|\/)(src\/)?app\/api\//,
  /(^|\/)pages\/api\//,
  /(^|\/)(layout|template|not-found|global-error|route|middleware|opengraph-image|icon)\.[jt]sx$/,
];

export const UI_EXTENSIONS = /\.(tsx|jsx)$/;
