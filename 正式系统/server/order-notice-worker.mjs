import { randomUUID } from 'node:crypto';

export function createOrderNoticeWorker(store, sender, { now = Date.now, intervalMs = 15_000 } = {}) {
  if (!sender) return null;
  let running;
  let closed = false;

  async function drain() {
    for (let processed = 0; processed < 20 && !closed; processed++) {
      const lease = randomUUID();
      const job = await store.claimOrderNotice(now(), lease);
      if (!job) return;
      let result;
      try {
        result = await sender.send(job.recipientKey, job);
      } catch {
        result = { status: 'uncertain', code: 'SEND_OUTCOME_UNKNOWN' };
      }
      let { status, code } = result;
      let nextAttemptAt = null;
      if (status === 'retry') {
        if (job.attempts >= 8) status = 'failed';
        else nextAttemptAt = now() + Math.min(15_000 * 2 ** job.attempts, 15 * 60_000);
      }
      await store.finishOrderNotice(job.id, lease, { status, code, nextAttemptAt });
    }
  }

  function kick() {
    if (!closed && !running) {
      running = drain().catch(() => {
        console.warn('值守提醒队列处理失败，将再次检查。');
      }).finally(() => { running = null; });
    }
    return running;
  }

  const interval = setInterval(kick, intervalMs);
  interval.unref();
  return {
    kick,
    async close() {
      closed = true;
      clearInterval(interval);
      await running;
    }
  };
}
