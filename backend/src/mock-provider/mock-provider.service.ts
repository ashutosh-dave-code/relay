import {
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { MockProviderStore } from './mock-provider.store.js';
import type { ProviderDecision } from './mock-provider.store.js';
import {
  DeliveryGateError,
  DeliveryStore,
} from '../campaigns/delivery.store.js';
import { DispatchCoordinator } from '../campaigns/dispatch-coordinator.js';
import type { Plan } from '../identity/identity.js';
import { providerPayloadDigest } from './provider-attempt.js';
import type { ProviderMessage } from './provider-attempt.js';
import { ProviderIngress } from './provider-ingress.js';
import { ProviderOutcomeSource } from './provider-outcome.js';

type SendOutcome =
  | 'accepted'
  | 'delayed'
  | 'failed'
  | 'throttled'
  | 'global-limit'
  | 'plan-limit';

@Injectable()
export class MockProviderService {
  constructor(
    private readonly ingress: ProviderIngress,
    private readonly store: MockProviderStore,
    private readonly outcomes: ProviderOutcomeSource,
    private readonly delivery: DeliveryStore,
    private readonly dispatch: DispatchCoordinator,
  ) {}

  async send(
    key: string,
    message: ProviderMessage,
    dispatchToken?: string,
  ): Promise<SendOutcome> {
    if (!(await this.ingress.admit())) return 'global-limit';

    const attempt = await this.store.findAttempt(key);
    if (!attempt) throw new NotFoundException();
    if (attempt.payloadDigest !== providerPayloadDigest(message)) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_PAYLOAD_MISMATCH',
        message: 'Key is registered for a different payload',
      });
    }
    const replay = this.replay(attempt);
    if (replay) return replay;

    if (attempt.messageId) {
      if (
        !dispatchToken ||
        !/^[0-9a-f-]{36}$/.test(dispatchToken) ||
        // A later lease cannot adjudicate an old, still-undecided HTTP key.
        (attempt.messageKey !== undefined &&
          key !== `${attempt.messageKey}.${dispatchToken}`)
      ) {
        throw new DeliveryGateError(
          'DELIVERY_STALE',
          'Dispatch lease is not active',
        );
      }
      const managed = { ...attempt, messageId: attempt.messageId };
      const org = attempt.organisationId.toHexString();
      const result = await this.dispatch.serializeAdmission(
        org,
        async (): Promise<SendOutcome | null> => {
          let plan: Plan;
          try {
            plan = await this.delivery.plan(attempt.organisationId);
          } catch (error) {
            // A same-key request may have committed while this caller waited for admission.
            const winner = this.replay(await this.store.findAttempt(key));
            if (winner) return winner;
            throw error;
          }
          const admittedAt = await this.dispatch.permit(org, plan);
          if (!admittedAt)
            return (
              this.replay(await this.store.findAttempt(key)) ?? 'plan-limit'
            );
          const outcome = this.outcomes.pick(key, message.body);
          const created = await this.store.decide(attempt, outcome, {
            admittedAt,
            // Persist the 429 floor even if the worker is killed before receiving the reply.
            fences: (decidedAt) =>
              this.delivery.admissionWrites(
                managed,
                dispatchToken,
                message.to,
                outcome === 'accepted' || outcome === 'delayed'
                  ? decidedAt
                  : null,
                outcome === 'throttled' || outcome === 'failed'
                  ? new Date(
                      decidedAt.getTime() +
                        Math.max(
                          managed.backoffMs ?? 0,
                          outcome === 'throttled' ? 2000 : 0,
                        ),
                    )
                  : undefined,
              ),
            failedFence: (index, session) =>
              this.delivery.failedAdmission(managed, index, session),
          });
          if (created) return outcome;
          return null;
        },
      );
      // Replay confirmation is a majority read, not an admission write; do it after unlocking.
      return result ?? this.confirmReplay(key);
    }
    const outcome = this.outcomes.pick(key, message.body);
    const created = await this.store.decide(attempt, outcome);
    if (created) return outcome;
    return this.confirmReplay(key);
  }

  private replay(
    attempt: Awaited<ReturnType<MockProviderStore['findAttempt']>>,
  ): ProviderDecision | null {
    if (!attempt?.replayUntil || attempt.replayUntil <= new Date()) return null;
    return attempt.result ?? 'accepted'; // Older windows were only created for acceptances.
  }

  private async confirmReplay(key: string): Promise<ProviderDecision> {
    // A competing request can win the conditional update. Don't acknowledge
    // it until it is visible to a majority read after replica failover.
    const winner = this.replay(await this.store.findAttempt(key));
    if (!winner) throw new ServiceUnavailableException();
    return winner;
  }

  stats() {
    return this.store.stats();
  }
}
