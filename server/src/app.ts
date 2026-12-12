import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { EXPERTISE, PRIORITIES, SCENARIOS } from '../../shared/types';
import { DomainError, type RoutingService } from './service';

const idParams = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'integer', minimum: 1 } },
} as const;

export function buildApp(service: RoutingService): FastifyInstance {
  const app = Fastify({ logger: false });

  app.setErrorHandler((err: FastifyError, _req, reply) => {
    if (err instanceof DomainError) {
      const status = err.code === 'not_found' ? 404 : err.code === 'invalid_input' ? 400 : 409;
      return reply.status(status).send({ error: err.message });
    }
    if (err.validation) return reply.status(400).send({ error: err.message });
    console.error(err);
    return reply.status(500).send({ error: 'Internal error' });
  });

  /** One poll endpoint for the whole console: counts, tasks with derived fields, contributors. */
  app.get('/api/state', async () => service.snapshot());

  app.get<{ Params: { id: number } }>('/api/tasks/:id', { schema: { params: idParams } }, async (req) =>
    service.getTaskDetail(req.params.id),
  );

  app.post<{ Body: { title: string; expertise: string; priority?: string; scenario?: string } }>(
    '/api/tasks',
    {
      schema: {
        body: {
          type: 'object',
          required: ['title', 'expertise'],
          additionalProperties: false,
          properties: {
            title: { type: 'string', minLength: 1, maxLength: 120 },
            expertise: { type: 'string', enum: [...EXPERTISE] },
            priority: { type: 'string', enum: [...PRIORITIES] },
            scenario: { type: 'string', enum: [...SCENARIOS] },
          },
        },
      },
    },
    async (req, reply) => {
      reply.status(201);
      return service.createTask(req.body);
    },
  );

  app.post<{ Params: { id: number }; Body: { scenario?: string } | undefined }>(
    '/api/tasks/:id/retry',
    {
      schema: {
        params: idParams,
        body: {
          type: ['object', 'null'],
          additionalProperties: false,
          properties: { scenario: { type: 'string', enum: [...SCENARIOS] } },
        },
      },
    },
    async (req) => service.retryRouting(req.params.id, req.body?.scenario ?? 'random'),
  );

  app.post<{ Params: { id: number }; Body: { contributorId: string } }>(
    '/api/tasks/:id/assign',
    {
      schema: {
        params: idParams,
        body: {
          type: 'object',
          required: ['contributorId'],
          additionalProperties: false,
          properties: { contributorId: { type: 'string', minLength: 1 } },
        },
      },
    },
    async (req) => service.assignManually(req.params.id, req.body.contributorId),
  );

  app.post<{ Params: { id: number } }>('/api/tasks/:id/cancel', { schema: { params: idParams } }, async (req) =>
    service.cancelTask(req.params.id),
  );

  app.post<{ Params: { id: number }; Body: { response: 'accept' | 'decline' | 'fail' } }>(
    '/api/assignments/:id/respond',
    {
      schema: {
        params: idParams,
        body: {
          type: 'object',
          required: ['response'],
          additionalProperties: false,
          properties: { response: { type: 'string', enum: ['accept', 'decline', 'fail'] } },
        },
      },
    },
    async (req) => service.respond(req.params.id, req.body.response),
  );

  app.put<{ Body: { speed: number } }>(
    '/api/settings',
    {
      schema: {
        body: {
          type: 'object',
          required: ['speed'],
          additionalProperties: false,
          properties: { speed: { type: 'number' } },
        },
      },
    },
    async (req) => {
      service.setSpeed(req.body.speed);
      return service.snapshot().settings;
    },
  );

  return app;
}
