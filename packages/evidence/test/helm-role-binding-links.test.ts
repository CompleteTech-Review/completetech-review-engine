import { describe, expect, it } from 'vitest';
import { reviewHelmRoleBindingLinks } from '../src/helm-role-binding-links.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'shop', version: '2.1.0' };
const object = (documentIndex: number, kind: string, name: string, namespace?: string) => ({
  documentIndex,
  apiVersion: 'rbac.authorization.k8s.io/v1',
  kind,
  name,
  ...(namespace === undefined ? {} : { namespace }),
});
const project = (
  documents: ReturnType<typeof object>[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) =>
  projectHelmRenderInventory({
    chart,
    renderRevision: 'render-one',
    completeness,
    templates: [{ path: 'templates/rbac.yaml', documents }],
    validation: { chart, renderRevision: 'render-one', report: [] },
  });
const binding = (
  documentIndex: number,
  templatePath: string,
  roleRef: { apiGroup: string; kind: string; name: string },
  namespace?: string,
) => ({ documentIndex, templatePath, roleRef, ...(namespace === undefined ? {} : { namespace }) });
const review = (
  inventory: ReturnType<typeof project>,
  bindings: ReturnType<typeof binding>[],
  externalTargets?: { kind: 'Role' | 'ClusterRole'; name: string; namespace?: string }[],
  externalInventoryComplete = false,
) =>
  reviewHelmRoleBindingLinks({
    inventory,
    effectiveNamespace: 'demo',
    bindings,
    ...(externalTargets === undefined ? {} : { externalTargets }),
    externalInventoryComplete,
  });

describe('Helm role binding links', () => {
  it('resolves RoleBinding Role and ClusterRole targets in their proper scopes', () => {
    const inventory = project([
      object(0, 'RoleBinding', 'local', 'team-a'),
      object(1, 'RoleBinding', 'shared', 'team-a'),
      object(2, 'Role', 'permissions', 'team-a'),
      object(3, 'ClusterRole', 'reader'),
    ]);
    const result = review(inventory, [
      binding(0, 'templates/rbac.yaml', {
        apiGroup: 'rbac.authorization.k8s.io',
        kind: 'Role',
        name: 'permissions',
      }),
      binding(1, 'templates/rbac.yaml', {
        apiGroup: 'rbac.authorization.k8s.io',
        kind: 'ClusterRole',
        name: 'reader',
      }),
    ]);
    expect(result.diagnostics.map((entry) => entry.code)).toEqual([
      'role-target-rendered',
      'role-target-rendered',
    ]);
    expect(result.diagnostics[1]?.target).toEqual({ kind: 'ClusterRole', name: 'reader' });
    expect(result.diagnostics[0]).toMatchObject({
      chart,
      binding: { kind: 'RoleBinding', namespace: 'team-a' },
      templatePath: 'templates/rbac.yaml',
      documentIndex: 0,
      target: { kind: 'Role', name: 'permissions', namespace: 'team-a' },
      evidenceLevel: 'static_tool',
    });
  });

  it('resolves namespace-omitted Role and RoleBinding documents in the effective namespace', () => {
    const inventory = project([
      object(0, 'RoleBinding', 'local'),
      object(1, 'Role', 'permissions'),
    ]);
    const result = review(inventory, [
      binding(0, 'templates/rbac.yaml', {
        apiGroup: 'rbac.authorization.k8s.io',
        kind: 'Role',
        name: 'permissions',
      }),
    ]);

    expect(result.diagnostics[0]).toMatchObject({
      code: 'role-target-rendered',
      binding: { kind: 'RoleBinding', namespace: 'demo' },
      target: { kind: 'Role', name: 'permissions', namespace: 'demo' },
    });
  });

  it('resolves a Role rendered in another RBAC API version', () => {
    const inventory = project([
      object(0, 'RoleBinding', 'local', 'demo'),
      { ...object(1, 'Role', 'reader', 'demo'), apiVersion: 'rbac.authorization.k8s.io/v1beta1' },
    ]);
    const result = review(
      inventory,
      [
        binding(0, 'templates/rbac.yaml', {
          apiGroup: 'rbac.authorization.k8s.io',
          kind: 'Role',
          name: 'reader',
        }),
      ],
      [],
      true,
    );
    expect(result.diagnostics[0]?.code).toBe('role-target-rendered');
  });

  it('resolves a ClusterRole even when its manifest supplies a namespace', () => {
    const inventory = project([
      object(0, 'ClusterRoleBinding', 'global'),
      object(1, 'ClusterRole', 'reader', 'demo'),
    ]);
    const result = review(
      inventory,
      [
        binding(0, 'templates/rbac.yaml', {
          apiGroup: 'rbac.authorization.k8s.io',
          kind: 'ClusterRole',
          name: 'reader',
        }),
      ],
      [],
      true,
    );
    expect(result.diagnostics[0]?.code).toBe('role-target-rendered');
  });

  it('does not treat a Role from a different API group as an RBAC target', () => {
    const inventory = project([
      object(0, 'RoleBinding', 'local', 'demo'),
      {
        ...object(1, 'Role', 'reader', 'demo'),
        apiVersion: 'rbac.authorization.k8s.io.example/v1',
      },
    ]);
    const result = review(
      inventory,
      [
        binding(0, 'templates/rbac.yaml', {
          apiGroup: 'rbac.authorization.k8s.io',
          kind: 'Role',
          name: 'reader',
        }),
      ],
      [],
      true,
    );
    expect(result.diagnostics[0]?.code).toBe('role-target-absent');
  });

  it('resolves ClusterRoleBinding targets cluster wide and reports a namespaced Role as unresolved scope', () => {
    const inventory = project([
      object(0, 'ClusterRoleBinding', 'global'),
      object(1, 'ClusterRoleBinding', 'bad-local'),
      object(2, 'ClusterRole', 'reader'),
      object(3, 'Role', 'reader', 'team-a'),
    ]);
    const result = review(inventory, [
      binding(0, 'templates/rbac.yaml', {
        apiGroup: 'rbac.authorization.k8s.io',
        kind: 'ClusterRole',
        name: 'reader',
      }),
      binding(1, 'templates/rbac.yaml', {
        apiGroup: 'rbac.authorization.k8s.io',
        kind: 'Role',
        name: 'reader',
      }),
    ]);
    expect(result.diagnostics.map((entry) => entry.code)).toEqual([
      'role-target-rendered',
      'role-target-unresolved-scope',
    ]);
  });

  it('isolates Role names by effective namespace and distinguishes external, absent, invalid and unresolved targets', () => {
    const inventory = project([
      object(0, 'RoleBinding', 'in-blue', 'blue'),
      object(1, 'RoleBinding', 'in-green', 'green'),
      object(2, 'RoleBinding', 'remote', 'blue'),
      object(3, 'RoleBinding', 'missing', 'blue'),
      object(4, 'RoleBinding', 'wrong-kind', 'blue'),
      object(5, 'Role', 'reader', 'green'),
    ]);
    const result = review(
      inventory,
      [
        binding(0, 'templates/rbac.yaml', {
          apiGroup: 'rbac.authorization.k8s.io',
          kind: 'Role',
          name: 'reader',
        }),
        binding(1, 'templates/rbac.yaml', {
          apiGroup: 'rbac.authorization.k8s.io',
          kind: 'Role',
          name: 'reader',
        }),
        binding(2, 'templates/rbac.yaml', {
          apiGroup: 'rbac.authorization.k8s.io',
          kind: 'Role',
          name: 'remote',
        }),
        binding(3, 'templates/rbac.yaml', {
          apiGroup: 'rbac.authorization.k8s.io',
          kind: 'Role',
          name: 'absent',
        }),
        binding(4, 'templates/rbac.yaml', {
          apiGroup: 'example.test',
          kind: 'Widget',
          name: 'odd',
        }),
      ],
      [{ kind: 'Role', name: 'remote', namespace: 'blue' }],
      true,
    );
    expect(result.diagnostics.map((entry) => entry.code)).toEqual([
      'role-target-absent',
      'role-target-rendered',
      'role-target-external',
      'role-target-absent',
      'role-target-invalid-kind',
    ]);
    expect(
      review(inventory, [
        binding(0, 'templates/rbac.yaml', {
          apiGroup: 'rbac.authorization.k8s.io',
          kind: 'Role',
          name: 'unknown',
        }),
      ]).diagnostics[0]?.code,
    ).toBe('role-target-unresolved');
  });

  it('does not infer absence from incomplete rendering', () => {
    const inventory = project([object(0, 'RoleBinding', 'remote', 'blue')], 'incomplete');
    expect(
      review(
        inventory,
        [
          binding(0, 'templates/rbac.yaml', {
            apiGroup: 'rbac.authorization.k8s.io',
            kind: 'Role',
            name: 'missing',
          }),
        ],
        [],
        true,
      ).diagnostics[0]?.code,
    ).toBe('role-target-unresolved');
  });

  it('rejects wrong source documents and duplicate target identities', () => {
    const inventory = project([
      object(0, 'RoleBinding', 'local', 'demo'),
      object(1, 'Role', 'reader', 'demo'),
    ]);
    expect(() =>
      review(inventory, [
        binding(0, 'templates/other.yaml', {
          apiGroup: 'rbac.authorization.k8s.io',
          kind: 'Role',
          name: 'reader',
        }),
      ]),
    ).toThrow('invalid normalized input');
    expect(() =>
      review(
        inventory,
        [],
        [
          { kind: 'Role', name: 'reader', namespace: 'demo' },
          { kind: 'Role', name: 'reader', namespace: 'demo' },
        ],
      ),
    ).toThrow('invalid normalized input');
  });
});
