import prettier from 'eslint-config-prettier';

import apifyEslintConfig from '@apify/eslint-config';

// eslint-disable-next-line import-x/no-default-export
export default [
    { ignores: ['**/dist', 'artifacts/**', 'storage/**', 'test_*.mjs'] },
    ...apifyEslintConfig,
    prettier,
];
