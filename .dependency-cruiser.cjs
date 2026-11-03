/** Package-boundary rules for the CompleteTech Review monorepo. */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'Circular dependencies make the dependency graph unshippable.',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-app-to-app',
      severity: 'error',
      comment:
        'Applications are deployables and may not import each other. Share code in packages/.',
      from: { path: '^apps/([^/]+)/' },
      to: { path: '^apps/(?!$1)([^/]+)/' },
    },
    {
      name: 'no-package-to-app',
      severity: 'error',
      comment: 'Reusable packages may not depend on an application.',
      from: { path: '^packages/' },
      to: { path: '^apps/' },
    },
    {
      name: 'core-is-pure',
      severity: 'error',
      comment: 'packages/core holds domain types and rules and must not depend on infrastructure.',
      from: { path: '^packages/core/' },
      to: { path: '^packages/(db|config|testing)/' },
    },
    {
      name: 'no-direct-db-outside-data-package',
      severity: 'error',
      comment:
        'Only packages/db may talk to Postgres directly; other code uses the data package contract.',
      from: { path: '^(apps|packages)/(?!db/)' },
      to: { path: 'node_modules/(pg|postgres)/' },
    },
    {
      name: 'no-undeclared-dependency',
      severity: 'error',
      comment: 'Every cross-package import must be declared in package.json.',
      from: { path: '^(apps|packages)/' },
      to: { dependencyTypes: ['npm-no-pkg', 'npm-unknown'] },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(node_modules|dist|\\.next|coverage|\\.turbo)' },
    tsConfig: { fileName: 'tsconfig.base.json' },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      extensions: ['.js', '.jsx', '.ts', '.tsx', '.json'],
    },
    reporterOptions: {
      dot: { collapsePattern: 'node_modules/(?:@[^/]+/[^/]+|[^/]+)' },
    },
  },
};
