import { Router } from 'express';
import { z } from 'zod';
import { HttpError } from './http.js';
import { replayFailed, type QueueDeps } from './queue.js';

const idParam = z.uuid();

export function deliveriesRouter(deps: QueueDeps) {
  const router = Router();

  // Gives a failed delivery a fresh round of attempts (a new SQS message starts its receive count at 1).
  router.post('/:id/replay', async (req, res) => {
    const id = idParam.safeParse(req.params.id);
    const delivery =
      id.success &&
      (await deps.db.delivery.findFirst({
        where: { id: id.data, endpoint: { appId: res.locals.app.id } },
        include: { endpoint: true },
      }));
    if (!delivery) throw new HttpError(404, 'not_found', 'delivery not found');
    if (delivery.endpoint.status === 'disabled') {
      throw new HttpError(409, 'endpoint_disabled', 'enable the endpoint before replaying');
    }
    const [replayed] = await replayFailed(deps, { id: delivery.id });
    if (!replayed) {
      throw new HttpError(
        409,
        'not_failed',
        `delivery is ${delivery.status}; only failed ones replay`,
      );
    }
    res.status(202).json({ id: replayed });
  });

  return router;
}
