import prettier from 'eslint-config-prettier';

import apifyEslintConfig from '@apify/eslint-config';

// eslint-disable-next-line import-x/no-default-export
export default [
    { ignores: ['**/dist', 'artifacts/**', 'storage/**', 'test_*.mjs', 'discover_*.mjs', 'find_*.mjs', 'scan_*.mjs', 'analyze_*.mjs'] },
    ...apifyEslintConfig,
    prettier,
];
