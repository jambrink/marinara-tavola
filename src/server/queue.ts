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
    this.chains.set(
      campaignId,
      run.then(
        () => undefined,
        () => undefined,
      ),
    );
    return run;
  }

  dispose() {
    this.chains.clear();
  }
}
