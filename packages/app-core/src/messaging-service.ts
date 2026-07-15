import {
  NotFoundError,
  ValidationError,
  type MutableRepository,
  type RequestContext,
} from '@relaygrid/contracts';
import {
  applyDeliveryReceipt,
  applyMessageDecision,
  computeThreadConsent,
  createInboundMessage,
  createOutboundMessage,
  decideOutboundMessage,
  deriveMessageThreadId,
  detectConsentKeyword,
  isMessageChannel,
  looksMoneyAdjacent,
  type DeliveryStatus,
  type Message,
  type MessageChannel,
  type MessageDecision,
  type MessagingPolicyConfig,
  type RichLink,
} from '@relaygrid/domain';
import { buildEnvelope } from '@relaygrid/events';
import { withSpan } from '@relaygrid/observability';
import { CircuitBreaker, type SmsProvider, type WhatsAppProvider } from '@relaygrid/providers';
import { authorize } from './authorize';
import { audit, type ServiceDeps } from './service-context';

export interface MessagingServiceDeps extends ServiceDeps {
  messages: MutableRepository<Message>;
  /** Real SMS/WhatsApp delivery (Workstream G2.3). Absent ⇒ record-only. */
  sms?: SmsProvider;
  whatsApp?: WhatsAppProvider;
  /** The sending address (short code / WhatsApp business number). */
  messagingFrom?: string;
}

export interface IngestMessageInput {
  channel: string;
  contactAddress: string;
  body: string;
  carrierId?: string | null;
  loadId?: string | null;
}

export interface SendMessageInput {
  channel: string;
  contactAddress: string;
  body: string;
  richLinks?: RichLink[];
  carrierId?: string | null;
  loadId?: string | null;
  /** Broker attestation that this contact consented to messaging (§17.3). */
  hasConsent?: boolean;
  /** Confidence in the composed content (§26.8); defaults high for templates. */
  confidence?: number;
  /** Local hour-of-day at the recipient; defaults to the server UTC hour. */
  localHour?: number;
  config?: Partial<MessagingPolicyConfig>;
}

const DEFAULT_CONFIG: MessagingPolicyConfig = {
  mode: 'human_approval',
  confidenceThreshold: 0.7,
  quietHoursStart: 21,
  quietHoursEnd: 8,
  sendingLimitPerWindow: 50,
};

/**
 * SMS / WhatsApp messaging platform (spec §17 / plan Phase 3 Epic 3.2). Ingests
 * inbound messages (recording opt-out keywords) and sends outbound messages only
 * when `decideOutboundMessage` permits — consent, opt-out, and quiet-hours gates
 * are enforced deterministically, and money-adjacent/low-confidence content
 * routes to a human (§26.7). The live provider send is a seam wired at the
 * composition root; this service produces the decision and durable record.
 */
export class MessagingService {
  private readonly breaker = new CircuitBreaker();
  constructor(private readonly deps: MessagingServiceDeps) {}

  /**
   * Deliver an approved message through the real provider (Workstream G2.3),
   * circuit-broken so a struggling vendor fast-fails. Returns the provider
   * message id, or null when no provider is wired (record-only) or the send
   * failed — a failed send never throws out of the compose path; the durable
   * record already exists and a delivery receipt reconciles final status.
   */
  private async deliver(channel: MessageChannel, to: string, body: string, correlationId: string): Promise<string | null> {
    const provider = channel === 'whatsapp' ? this.deps.whatsApp : this.deps.sms;
    if (!provider || !this.deps.messagingFrom) return null;
    try {
      const { messageId } = await this.breaker.execute(() =>
        provider.send({ to, from: this.deps.messagingFrom as string, body, correlationId }),
      );
      return messageId;
    } catch (err) {
      this.deps.logger.error('message provider send failed', {
        channel,
        provider: provider.name,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  async ingest(ctx: RequestContext, input: IngestMessageInput): Promise<Message> {
    return withSpan('MessagingService.ingest', async () => {
      authorize(ctx, 'messaging:manage', ctx.tenantId);
      const message = createInboundMessage({
        id: this.deps.ids.uuid(),
        tenantId: ctx.tenantId,
        channel: input.channel,
        contactAddress: input.contactAddress,
        body: input.body,
        carrierId: input.carrierId,
        loadId: input.loadId,
        now: this.deps.clock.now().toISOString(),
      });
      await this.deps.messages.insert(ctx, message);
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'message.received',
          aggregateId: message.id,
          aggregateType: 'message',
          payload: { threadId: message.threadId, channel: message.channel },
        }),
      );

      const keyword = detectConsentKeyword(message.body);
      if (keyword === 'opt_out') {
        await this.deps.events.publish(
          buildEnvelope(this.deps.ids, this.deps.clock, {
            ctx,
            type: 'message.opted_out',
            aggregateId: message.id,
            aggregateType: 'message',
            payload: { threadId: message.threadId, contactAddress: message.contactAddress },
          }),
        );
      }
      await audit(this.deps, ctx, {
        action: 'message.ingest',
        resourceType: 'message',
        resourceId: message.id,
        outcome: 'success',
        metadata: { threadId: message.threadId, consentKeyword: keyword },
      });
      return message;
    });
  }

  /** Compose and (policy permitting) send an outbound message (§17.3). */
  async send(
    ctx: RequestContext,
    input: SendMessageInput,
  ): Promise<{ message: Message; decision: MessageDecision }> {
    return withSpan('MessagingService.send', async () => {
      authorize(ctx, 'messaging:manage', ctx.tenantId);
      if (!isMessageChannel(input.channel)) {
        throw new ValidationError(`unknown channel: ${input.channel}`);
      }
      const channel = input.channel as MessageChannel;
      const threadId = deriveMessageThreadId(channel, input.contactAddress);
      const all = await this.deps.messages.list(ctx);
      const thread = all.filter((m) => m.threadId === threadId);
      const { optedOut } = computeThreadConsent(thread);
      const sentInWindow = all.filter((m) => m.direction === 'outbound' && m.status === 'sent').length;

      const config: MessagingPolicyConfig = { ...DEFAULT_CONFIG, ...input.config };
      const decision = decideOutboundMessage(config, {
        hasConsent: input.hasConsent ?? true,
        optedOut,
        localHour: input.localHour ?? this.deps.clock.now().getUTCHours(),
        moneyAdjacent: looksMoneyAdjacent(input.body),
        confidence: input.confidence ?? 0.95,
        sentInWindow,
      });

      const draft = createOutboundMessage({
        id: this.deps.ids.uuid(),
        tenantId: ctx.tenantId,
        channel: input.channel,
        contactAddress: input.contactAddress,
        body: input.body,
        richLinks: input.richLinks,
        carrierId: input.carrierId,
        loadId: input.loadId,
        now: this.deps.clock.now().toISOString(),
      });
      const message = applyMessageDecision(draft, decision, this.deps.clock.now().toISOString());
      await this.deps.messages.insert(ctx, message);

      let providerMessageId: string | null = null;
      if (decision.action === 'send') {
        providerMessageId = await this.deliver(channel, input.contactAddress, input.body, ctx.correlationId);
        await this.deps.events.publish(
          buildEnvelope(this.deps.ids, this.deps.clock, {
            ctx,
            type: 'message.sent',
            aggregateId: message.id,
            aggregateType: 'message',
            payload: { threadId: message.threadId, channel: message.channel, providerMessageId },
          }),
        );
      }
      await audit(this.deps, ctx, {
        action: 'message.send',
        resourceType: 'message',
        resourceId: message.id,
        outcome: decision.action === 'block' ? 'denied' : 'success',
        reason: decision.reason,
        metadata: { action: decision.action, threadId: message.threadId },
      });
      return { message, decision };
    });
  }

  /** Approve an awaiting-approval outbound message and send it (§17.3). */
  async approve(ctx: RequestContext, id: string, send: boolean): Promise<Message> {
    authorize(ctx, 'messaging:manage', ctx.tenantId);
    const current = await this.requireMessage(ctx, id);
    if (current.status !== 'awaiting_approval') {
      throw new ValidationError(`message ${id} is not awaiting approval (status: ${current.status})`);
    }
    const decision: MessageDecision = send
      ? { action: 'send', reason: 'human approved' }
      : { action: 'suppress', reason: 'human rejected' };
    const updated = applyMessageDecision(current, decision, this.deps.clock.now().toISOString());
    await this.deps.messages.update(ctx, updated, current.version);
    if (send) {
      const providerMessageId = await this.deliver(
        updated.channel,
        updated.contactAddress,
        updated.body,
        ctx.correlationId,
      );
      await this.deps.events.publish(
        buildEnvelope(this.deps.ids, this.deps.clock, {
          ctx,
          type: 'message.sent',
          aggregateId: updated.id,
          aggregateType: 'message',
          payload: { threadId: updated.threadId, approvedBy: ctx.userId, providerMessageId },
        }),
      );
    }
    await audit(this.deps, ctx, {
      action: 'message.approve',
      resourceType: 'message',
      resourceId: id,
      outcome: 'success',
      metadata: { action: decision.action },
    });
    return updated;
  }

  /** Apply a provider delivery receipt (§17.2). */
  async recordDeliveryReceipt(ctx: RequestContext, id: string, status: DeliveryStatus): Promise<Message> {
    authorize(ctx, 'messaging:manage', ctx.tenantId);
    const current = await this.requireMessage(ctx, id);
    const updated = applyDeliveryReceipt(current, status);
    await this.deps.messages.update(ctx, updated, current.version);
    await this.deps.events.publish(
      buildEnvelope(this.deps.ids, this.deps.clock, {
        ctx,
        type: 'message.delivery_updated',
        aggregateId: id,
        aggregateType: 'message',
        payload: { deliveryStatus: status },
      }),
    );
    return updated;
  }

  async get(ctx: RequestContext, id: string): Promise<Message | null> {
    authorize(ctx, 'messaging:manage', ctx.tenantId);
    return this.deps.messages.findById(ctx, id);
  }

  async list(ctx: RequestContext): Promise<Message[]> {
    authorize(ctx, 'messaging:manage', ctx.tenantId);
    return this.deps.messages.list(ctx);
  }

  async listByThread(ctx: RequestContext, threadId: string): Promise<Message[]> {
    authorize(ctx, 'messaging:manage', ctx.tenantId);
    return (await this.deps.messages.list(ctx))
      .filter((m) => m.threadId === threadId)
      .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
  }

  private async requireMessage(ctx: RequestContext, id: string): Promise<Message> {
    const message = await this.deps.messages.findById(ctx, id);
    if (!message) throw new NotFoundError(`message ${id} not found`);
    return message;
  }
}
