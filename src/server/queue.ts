// Per-campaign in-memory promise chain. Every queued task is isolated so a
// failed task never blocks later tasks for the same campaign.
export class CampaignQueue {
  private readonly chains = new Map<string, Promise<void>>();

  run<T>(campaignId: string, task: () => Promise<T> | T): Promise<T> {
    const previous = this.chains.get(campaignId) ?? Promise.resolve();
    const run = previous.then(
      () => task(),
      () => task(),
    );
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.chains.set(campaignId, tail);
    // Drop the settled chain only when the map still holds this exact tail, so
    // an older task's cleanup never deletes a newer chain for the campaign.
    void tail.then(() => {
      if (this.chains.get(campaignId) === tail) this.chains.delete(campaignId);
    });
    return run;
  }

  dispose() {
    this.chains.clear();
  }
}
