import { WorkflowDocumentSchema } from '@ctr/core';
import type { FastifyInstance } from 'fastify';

/** This endpoint is a diagnostic, not an admission or activation decision. */
export function registerWorkflowValidation(app: FastifyInstance): void {
  app.post(
    '/workflow-versions/validate',
    {
      bodyLimit: 256 * 1024,
      config: {
        authorization: {
          kind: 'protected',
          action: 'workflow_validate',
          target: (request) => ({
            tenantId:
              typeof request.headers['x-tenant-id'] === 'string'
                ? request.headers['x-tenant-id']
                : '',
            scope: 'tenant',
          }),
        },
      },
    },
    async (request) => {
      const result = WorkflowDocumentSchema.safeParse(request.body);
      const errors = result.success
        ? []
        : result.error.issues.map((issue) => ({
            code: 'invalid_document',
            path: issue.path.map((part) => String(part)),
            message: issue.message,
          }));
      errors.push(
        {
          code: 'tier_mappings_unavailable',
          path: [],
          message:
            'Tenant tier mappings and model availability must be resolved before activation.',
        },
        {
          code: 'independence_unavailable',
          path: [],
          message:
            'Reviewer independence must be verified against resolved assignments before activation.',
        },
        {
          code: 'permissions_unavailable',
          path: [],
          message:
            'Repository, human and publication permissions must be verified before activation.',
        },
        {
          code: 'mandatory_gates_unavailable',
          path: [],
          message: 'Tenant mandatory gates must be verified before activation.',
        },
        {
          code: 'budget_policy_unavailable',
          path: [],
          message: 'Tenant and run budget policy must be verified before activation.',
        },
      );
      return { valid: false, graphValid: result.success, complete: false, errors };
    },
  );
}
