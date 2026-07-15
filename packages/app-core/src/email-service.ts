import {
  NotFoundError,
  ValidationError,
  type MutableRepository,
  type RequestContext,
} from '@relaygrid/contracts';
import {
  applyEmailClassification,
  applyEmailDecision,
  createInboundEmail,
  decideEmailAction,
  type ClassifyEmailResult,
  type EmailAutomationConfig,
  type EmailDecision,
  type EmailMessage,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { CircuitBreaker, type EmailProvider } from '@relaygrid/providers';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';

export interface EmailServiceDeps extends ServiceDeps {
  emails: MutableRepository<EmailMessage>;
  /** Real SMTP/HTTP email send (Workstream G2.4). Absent ⇒ record-only. */
  emailProvider?: EmailProvider;
  /** The sending mailbox address (e.g. ops@broker.example). */
  emailFrom?: string;
}

export interface IngestEmailInput {
  mailbox: string;
  from: string;
  to: string[];
  subject: string;
  bodyPreview?: string;
  loadId?: string | null;
  carrierId?: string | null;
  threadId?: string;
}

const DEFAULT_AUTOMATION: EmailAutomationConfig = {
  mode: 'human_approval',
  confidenceThreshold: 0.7,
  restrictedRecipientDomains: [],
  sendingLimitPerWindow: 50,
};

/**
 * Email agent (spec §16 / plan Phase 2). Ingests and threads inbound mail,
 * classifies it (§16.3), and produces a reply under deterministic automation
 * controls (§16.4). Like every RelayGrid agent, it never invents transactional
 * facts (§26.7): the reply is composed from a schema-validated
 * classification/extraction, and money-adjacent, low-confidence, restricted, or
 * over-limit messages route to a human before anything is sent. Every step is on
 * the thread-level audit trail (§16.4).
 */
export class EmailService {
  private readonly breaker = new CircuitBreaker();
  constructor(private readonly deps: EmailServiceDeps) {}

  /** Send an approved reply through the real provider (Workstream G2.4),
   *  circuit-broken. Returns the provider message id, or null when no provider is
   *  wired or the send failed (the durable record already exists). */
  private async deliver(email: EmailMessage, correlationId: string): Promise<string | null> {
    if (!this.deps.emailProvider || !this.deps.emailFrom) return null;
    try {
      const { messageId } = await this.breaker.execute(() =>
        (this.deps.emailProvider as EmailProvider).send({
          // Reply goes to the original sender.
          to: email.from,
          from: this.deps.emailFrom as string,
          subject: `Re: ${email.subject}`,
          body: email.draftBody ?? '',
          correlationId,
        }),
      );
      return messageId;
    } catch (err) {
      this.deps.logger.error('email provider send failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  async ingest(ctx: RequestContext, input: IngestEmailInput): Promise<EmailMessage> {
    return withSpan('EmailService.ingest', async () => {
      authorize(ctx, 'email:manage', ctx.tenantId);
      const email = createInboundEmail({
        id: this.deps.ids.uuid(),
        tenantId: ctx.tenantId,
        mailbox: input.mailbox,
        from: input.from,
        to: input.to,
        subject: input.subject,
        bodyPreview: input.bodyPreview,
        loadId: input.loadId,
        carrierId: input.carrierId,
        threadId: input.threadId,
        now: this.deps.clock.now().toISOString(),
      });
      await this.deps.emails.insert(ctx, email);
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'email.received',
          aggregateId: email.id,
          aggregateType: 'email',
          payload: { threadId: email.threadId, from: email.from, subject: email.subject },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'email.ingest',
        resourceType: 'email',
        resourceId: email.id,
        outcome: 'success',
        metadata: { threadId: email.threadId, from: email.from },
      });
      return email;
    });
  }

  async classify(ctx: RequestContext, id: string, result: ClassifyEmailResult): Promise<EmailMessage> {
    authorize(ctx, 'email:manage', ctx.tenantId);
    const current = await this.requireEmail(ctx, id);
    const classified = applyEmailClassification(current, result, this.deps.clock.now().toISOString());
    await this.deps.emails.update(ctx, classified, current.version);
    await this.deps.events.publish(
      buildEnvelope(this.deps.ids, this.deps.clock, {
        ctx,
        type: 'email.classified',
        aggregateId: id,
        aggregateType: 'email',
        payload: { classification: classified.classification, confidence: classified.classificationConfidence },
      }),
    );
    await audit(this.deps, ctx, {
      action: 'email.classify',
      resourceType: 'email',
      resourceId: id,
      outcome: 'success',
      metadata: { classification: classified.classification },
    });
    return classified;
  }

  /**
   * Run the automation decision for a classified email and record the outcome
   * (§16.4). `draftBody` is the model-proposed reply — policy alone decides
   * whether it may be sent, drafted, held for approval, or suppressed.
   */
  async process(
    ctx: RequestContext,
    id: string,
    input: { draftBody: string; config?: Partial<EmailAutomationConfig> },
  ): Promise<{ email: EmailMessage; decision: EmailDecision }> {
    return withSpan('EmailService.process', async () => {
      authorize(ctx, 'email:manage', ctx.tenantId);
      const current = await this.requireEmail(ctx, id);
      if (!current.classification) {
        throw new ValidationError('email must be classified before processing');
      }
      const config: EmailAutomationConfig = { ...DEFAULT_AUTOMATION, ...input.config };
      const sentInWindow = (await this.deps.emails.list(ctx)).filter((e) => e.status === 'sent').length;
      const decision = decideEmailAction(config, {
        classification: current.classification,
        confidence: current.classificationConfidence ?? 0,
        recipientDomains: current.to.map((t) => t.split('@').pop() ?? t),
        sentInWindow,
      });
      const updated = applyEmailDecision(current, decision, input.draftBody, this.deps.clock.now().toISOString());
      await this.deps.emails.update(ctx, updated, current.version);

      const providerMessageId =
        decision.action === 'send' ? await this.deliver(updated, ctx.correlationId) : null;
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: decision.action === 'send' ? 'email.sent' : 'email.drafted',
          aggregateId: id,
          aggregateType: 'email',
          payload: { action: decision.action, reason: decision.reason, threadId: updated.threadId, providerMessageId },
        }),
      );
      await audit(this.deps, ctx, {
        action: 'email.process',
        resourceType: 'email',
        resourceId: id,
        outcome: 'success',
        metadata: { action: decision.action, reason: decision.reason },
      });
      return { email: updated, decision };
    });
  }

  /** Operator approves (send) or rejects (suppress) an awaiting-approval draft (§16.4). */
  async approve(ctx: RequestContext, id: string, send: boolean): Promise<EmailMessage> {
    authorize(ctx, 'email:manage', ctx.tenantId);
    const current = await this.requireEmail(ctx, id);
    if (current.status !== 'awaiting_approval') {
      throw new ValidationError(`email ${id} is not awaiting approval (status: ${current.status})`);
    }
    const decision: EmailDecision = send
      ? { action: 'send', reason: 'human approved' }
      : { action: 'suppress', reason: 'human rejected' };
    const updated = applyEmailDecision(current, decision, current.draftBody ?? '', this.deps.clock.now().toISOString());
    await this.deps.emails.update(ctx, updated, current.version);
    const providerMessageId = send ? await this.deliver(updated, ctx.correlationId) : null;
    await this.deps.events.publish(
      buildEnvelope(this.deps.ids, this.deps.clock, {
        ctx,
        type: send ? 'email.sent' : 'email.drafted',
        aggregateId: id,
        aggregateType: 'email',
        payload: { action: decision.action, approvedBy: ctx.userId, providerMessageId },
      }),
    );
    await audit(this.deps, ctx, {
      action: 'email.approve',
      resourceType: 'email',
      resourceId: id,
      outcome: 'success',
      metadata: { action: decision.action },
    });
    return updated;
  }

  async get(ctx: RequestContext, id: string): Promise<EmailMessage | null> {
    authorize(ctx, 'email:manage', ctx.tenantId);
    return this.deps.emails.findById(ctx, id);
  }

  async list(ctx: RequestContext): Promise<EmailMessage[]> {
    authorize(ctx, 'email:manage', ctx.tenantId);
    return this.deps.emails.list(ctx);
  }

  async listByThread(ctx: RequestContext, threadId: string): Promise<EmailMessage[]> {
    authorize(ctx, 'email:manage', ctx.tenantId);
    return (await this.deps.emails.list(ctx))
      .filter((e) => e.threadId === threadId)
      .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
  }

  async listAwaitingApproval(ctx: RequestContext): Promise<EmailMessage[]> {
    authorize(ctx, 'email:manage', ctx.tenantId);
    return (await this.deps.emails.list(ctx)).filter((e) => e.status === 'awaiting_approval');
  }

  private async requireEmail(ctx: RequestContext, id: string): Promise<EmailMessage> {
    const email = await this.deps.emails.findById(ctx, id);
    if (!email) throw new NotFoundError(`email ${id} not found`);
    return email;
  }
}
