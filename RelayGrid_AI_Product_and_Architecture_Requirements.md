# RelayGrid AI

## Principal Architecture and Product Requirements Specification

**Document type:** Product Requirements Document and Technical Architecture Specification  
**Product name:** RelayGrid AI  
**Version:** 1.0  
**Status:** Initial build specification  
**Primary users:** Freight brokers, motor carriers, dispatchers, drivers, operations teams, compliance teams, and administrators

---

# 1. Executive Summary

RelayGrid AI is an AI-native freight operations and marketplace platform that matches available trucks with freight loads and automates the communication, negotiation, booking, tracking, appointment scheduling, document handling, and exception management required to move shipments from origin to destination.

The platform must support both sides of the freight transaction:

1. Freight brokers and shippers that need to cover loads quickly, reliably, and profitably.
2. Motor carriers and owner-operators that need relevant loads matching their equipment, location, schedule, route, rate, and operational preferences.

RelayGrid AI will use voice, email, SMS, WhatsApp, web, and API-based agents to interact with users and external systems. The product must not operate as a simple conversational assistant. It must function as a transactional freight operating system with deterministic business rules, durable workflows, auditability, human approvals, fraud controls, and robust integrations.

The platform should be designed for high-volume operations involving tens of thousands of calls, messages, email threads, shipment updates, and workflow events per day.

---

# 2. Product Vision

RelayGrid AI will provide an intelligent operating layer for freight transportation that converts fragmented communication and manual brokerage workflows into structured, automated, auditable transactions.

The product should enable the following outcome:

> A load enters the system, the platform identifies qualified trucks, contacts carriers, negotiates an approved rate, books the shipment, schedules appointments, tracks execution, resolves exceptions, collects delivery documents, and synchronizes all activity with external transportation systems.

---

# 3. Product Goals

## 3.1 Primary goals

- Reduce the time required to cover an open load.
- Increase load coverage rates.
- Reduce manual phone, email, and SMS workload.
- Improve carrier response and engagement rates.
- Improve broker procurement margins.
- Improve truck utilization for carriers.
- Reduce empty miles and deadhead distance.
- Automate tracking and appointment workflows.
- Improve accuracy and consistency of shipment status.
- Provide a complete audit trail for every AI and human action.
- Support safe autonomous execution for approved low-risk workflows.
- Escalate ambiguous, risky, or high-value decisions to humans.
- Build reusable transportation workflows that can support multiple brokerages and carriers.

## 3.2 Secondary goals

- Build a proprietary carrier and lane intelligence graph.
- Build historical rate and acceptance models.
- Learn carrier preferences from explicit and behavioral signals.
- Improve matching quality over time.
- Reduce carrier fraud and identity risk.
- Support enterprise customers with custom integrations and policies.
- Support multiple business models, including SaaS, usage-based pricing, and transaction-based fees.

## 3.3 Non-goals for the initial release

- Replacing a full transportation management system.
- Operating as a freight broker of record.
- Directly handling regulated insurance underwriting.
- Building a proprietary telephony carrier.
- Building a full accounting or payroll system.
- Supporting every freight mode in the first release.
- Fully autonomous handling of accidents, claims, legal disputes, or cargo loss.
- Fully autonomous banking or payout changes.

---

# 4. Product Principles

## 4.1 Structured system of record

Critical facts must exist as structured data, not only inside transcripts, prompts, or email threads.

## 4.2 Deterministic control of high-risk actions

Booking, payment, rate approval, identity verification, and compliance decisions must pass through deterministic services and policy checks.

## 4.3 Human control where needed

Humans must be able to review, approve, reject, override, transfer, pause, or terminate automated workflows.

## 4.4 Channel independence

A freight transaction must remain continuous across phone, email, SMS, WhatsApp, portal, and API interactions.

## 4.5 Durable execution

Long-running freight workflows must survive failures, restarts, network errors, provider outages, and delayed human responses.

## 4.6 Tenant isolation

Each customer organization must have isolated data, credentials, policies, prompts, models, workflow settings, and audit logs.

## 4.7 Explainability

Matching decisions, rate recommendations, risk flags, and automated actions must include clear reasons.

## 4.8 Operational safety over conversational fluency

The system should prefer asking a clarifying question or escalating rather than producing an unsupported or unsafe answer.

---

# 5. User Personas

## 5.1 Freight broker carrier sales representative

Responsibilities:

- Cover open loads.
- Contact carriers.
- Share load details.
- Negotiate rates.
- Confirm carrier eligibility.
- Book shipments.
- Resolve carrier falloffs.

Needs:

- Fast candidate recommendations.
- Live negotiation visibility.
- AI-generated call and message summaries.
- Approval controls.
- Carrier relationship history.
- Booking safeguards.

## 5.2 Freight broker account manager

Responsibilities:

- Manage shipper expectations.
- Track shipment execution.
- Handle delays and exceptions.
- Communicate status to customers.

Needs:

- Accurate shipment status.
- Exception alerts.
- ETA predictions.
- Communication history.
- Customer notification controls.

## 5.3 Brokerage operations manager

Responsibilities:

- Supervise teams and automation.
- Configure policies.
- Review escalations.
- Monitor performance.

Needs:

- Operational dashboards.
- Agent quality metrics.
- Approval queues.
- Policy management.
- Audit reports.

## 5.4 Carrier dispatcher

Responsibilities:

- Find loads.
- Assign trucks and drivers.
- Negotiate rates.
- Track driver progress.
- Manage schedules.

Needs:

- Relevant load recommendations.
- Easy availability updates.
- Preference controls.
- Driver assignment workflows.
- Multi-channel communication.

## 5.5 Owner-operator

Responsibilities:

- Find profitable freight.
- Manage route and home time.
- Communicate status.
- Submit documents.

Needs:

- Simple mobile interactions.
- Voice and SMS access.
- Clear load details.
- Fast rate negotiation.
- Easy document submission.

## 5.6 Driver

Responsibilities:

- Pick up and deliver freight.
- Report location and status.
- Follow instructions.
- Submit proof of delivery.

Needs:

- Minimal-friction messaging.
- Tracking links.
- Appointment details.
- Issue reporting.
- Document upload.

## 5.7 Compliance analyst

Responsibilities:

- Verify carriers.
- Review insurance and authority.
- Investigate fraud signals.
- Approve exceptions.

Needs:

- Verification evidence.
- Risk score explanations.
- Change history.
- Case management.

## 5.8 Platform administrator

Responsibilities:

- Configure tenants.
- Manage integrations.
- Monitor system health.
- Control access.
- Support incident response.

Needs:

- Administrative tooling.
- Tenant-level controls.
- Integration diagnostics.
- Audit and security visibility.

---

# 6. Supported Freight Scope

## 6.1 Initial freight mode

The first release should focus on full truckload freight in the United States.

## 6.2 Initial equipment types

- Dry van
- Refrigerated trailer
- Flatbed
- Power only
- Box truck
- Straight truck
- Sprinter van
- Hotshot
- Step deck
- Conestoga

## 6.3 Future freight modes

- Less-than-truckload
- Intermodal
- Drayage
- Parcel
- Air freight
- Ocean freight
- Final-mile delivery
- Bulk and tanker freight

---

# 7. Core Product Modules

1. Identity and tenant management
2. Broker workspace
3. Carrier workspace
4. Load management
5. Truck and driver availability
6. Matching and recommendation engine
7. Outreach orchestration
8. Voice agent platform
9. Email agent platform
10. SMS and messaging platform
11. Negotiation engine
12. Booking and rate confirmation
13. Shipment tracking
14. Appointment scheduling
15. Document management
16. Compliance and fraud prevention
17. Human review and exception management
18. Integration platform
19. Analytics and reporting
20. AI evaluation and governance
21. Administration and platform operations

---

# 8. Identity and Tenant Management Requirements

## 8.1 Multi-tenancy

The platform must support multiple independent customer organizations.

Each tenant must have isolated:

- Users
- Carrier and load data
- Phone numbers
- Email accounts
- API credentials
- Prompt configurations
- policies
- Workflows
- Documents
- Audit logs
- Analytics
- Billing data

## 8.2 Organization types

- Freight brokerage
- Motor carrier
- Shipper
- Managed services operator
- Internal platform organization

## 8.3 Authentication

The platform must support:

- Email and password
- Magic link
- Single sign-on
- SAML
- OpenID Connect
- Multi-factor authentication
- Service accounts
- API keys
- OAuth for third-party integrations

## 8.4 Role-based access control

Required roles:

- Organization owner
- Administrator
- Operations manager
- Carrier sales
- Account manager
- Dispatcher
- Driver
- Compliance analyst
- Finance analyst
- Read-only user
- Integration service account
- Platform support
- Platform administrator

## 8.5 Fine-grained permissions

Permissions must exist for:

- Viewing rates
- Editing rates
- Approving rates
- Booking loads
- Editing carrier information
- Viewing documents
- Managing integrations
- Viewing recordings
- Exporting data
- Managing agent settings
- Managing users
- Reviewing fraud cases
- Performing overrides

## 8.6 Audit requirements

Every authentication and authorization event must capture:

- User
- Organization
- Timestamp
- IP address
- Device information
- Resource
- Action
- Outcome
- Failure reason

---

# 9. Broker Onboarding Requirements

## 9.1 Brokerage profile

The system must collect:

- Legal business name
- DBA name
- Broker authority number
- USDOT number where applicable
- Headquarters address
- Branch locations
- Tax information
- Primary contacts
- Operating hours
- Time zone
- Supported languages
- Escalation contacts

## 9.2 Operational configuration

The broker must be able to configure:

- Default load coverage policy
- Maximum approved rate
- Minimum gross margin
- Preferred carriers
- Blocked carriers
- Carrier qualification rules
- Insurance limits
- Equipment requirements
- Appointment policies
- Tracking requirements
- Communication hours
- Escalation thresholds
- Human approval requirements

## 9.3 Communication configuration

The broker must be able to connect:

- Phone numbers
- RingCentral accounts
- Twilio accounts
- Email accounts
- Gmail
- Microsoft 365
- SMS numbers
- WhatsApp accounts

## 9.4 Agent configuration

The broker must be able to configure:

- Agent display name
- Agent voice
- Agent language
- Greeting
- AI disclosure
- Transfer behavior
- Maximum autonomous negotiation amount
- Approved phrases
- Restricted phrases
- Business hours
- Voicemail behavior
- Follow-up cadence
- Default email signature
- SMS templates

---

# 10. Carrier Onboarding Requirements

## 10.1 Carrier profile

Required information:

- Legal company name
- DBA name
- USDOT number
- MC number
- Authority status
- Physical address
- Mailing address
- Primary email
- Primary phone
- Dispatch contacts
- Safety contacts
- Billing contacts
- Preferred language
- Preferred communication channels
- Factoring company
- Payment preferences
- Tax document status

## 10.2 Equipment profile

The carrier must be able to maintain:

- Equipment types
- Trailer count
- Truck count
- Maximum payload
- Trailer dimensions
- Refrigeration capability
- Hazmat capability
- Team-driver capability
- Liftgate capability
- Power-only capability
- Specialized equipment

## 10.3 Operating profile

The platform must capture:

- Preferred origin regions
- Preferred destination regions
- Preferred lanes
- Avoided regions
- Maximum deadhead
- Minimum rate per mile
- Minimum total rate
- Home-time preferences
- Weekend availability
- Operating hours
- Commodity restrictions
- Facility restrictions
- Appointment preferences

## 10.4 Driver profile

Required fields:

- Driver name
- Phone number
- Email
- License state
- License verification status
- Assigned truck
- Assigned trailer
- Current location
- Available date and time
- Hours-of-service availability
- Home-time deadline
- Preferred destination
- Communication language
- Tracking consent status

## 10.5 Preference learning

The system must support:

- Explicit preferences entered by users
- Preferences extracted from conversations
- Preferences inferred from accepted and rejected loads
- Confidence levels for inferred preferences
- Human confirmation of inferred preferences
- Ability to disable inferred learning
- Preference history and versioning

---

# 11. Load Management Requirements

## 11.1 Load creation

Loads must be created through:

- Manual entry
- TMS API
- Webhook
- CSV import
- Email parsing
- EDI
- Load-board integration
- Internal API

## 11.2 Required load fields

### Identity

- RelayGrid load ID
- Tenant ID
- Customer reference
- External TMS ID
- External marketplace IDs
- Load status
- Load version
- Creation source

### Pickup

- Facility
- Address
- City
- State
- Postal code
- Country
- Latitude
- Longitude
- Time zone
- Pickup date
- Pickup appointment start
- Pickup appointment end
- Contact name
- Contact phone
- Pickup instructions
- Reference numbers

### Delivery

- Facility
- Address
- City
- State
- Postal code
- Country
- Latitude
- Longitude
- Time zone
- Delivery date
- Delivery appointment start
- Delivery appointment end
- Contact name
- Contact phone
- Delivery instructions

### Freight

- Commodity
- Weight
- Pallet count
- Piece count
- Length
- Width
- Height
- Temperature minimum
- Temperature maximum
- Hazmat status
- Equipment type
- Driver-assist requirement
- Load or unload method
- Seal requirement
- Team-driver requirement

### Commercial

- Customer revenue
- Target carrier cost
- Maximum carrier cost
- Initial offer
- Current offer
- Expected market rate
- Fuel surcharge
- Accessorial policy
- Currency
- Margin target

### Operational

- Priority
- Urgency
- Required tracking method
- Minimum carrier rating
- Required insurance limits
- Appointment flexibility
- Special certifications
- Special instructions

## 11.3 Load validation

The system must validate:

- Address completeness
- Date ordering
- Time zone correctness
- Equipment compatibility
- Weight limits
- Required references
- Rate range validity
- Duplicate loads
- Appointment conflicts
- Customer-specific requirements

## 11.4 Load lifecycle

Required statuses:

- Draft
- Validating
- Open
- Matching
- Sourcing
- Negotiating
- Reserved
- Booked
- Dispatched
- In transit
- Delivered
- Closed
- Cancelled
- Failed
- Requires review

## 11.5 Load versioning

Every material load change must produce:

- New version number
- Change author
- Change source
- Timestamp
- Changed fields
- Previous values
- New values
- Reason

---

# 12. Truck Availability Requirements

## 12.1 Availability entry

Availability can be submitted through:

- Carrier portal
- Dispatcher portal
- Voice call
- SMS
- Email
- API
- Spreadsheet import
- Telematics integration

## 12.2 Availability fields

- Carrier
- Truck
- Driver
- Equipment type
- Current location
- Empty location
- Empty date
- Empty time
- Earliest pickup time
- Latest pickup time
- Desired destination
- Maximum deadhead
- Minimum total rate
- Minimum rate per mile
- Home-time deadline
- Availability expiration
- Notes

## 12.3 Availability state

Statuses:

- Available
- Tentatively available
- Assigned
- In transit
- Unavailable
- Expired
- Cancelled

## 12.4 Freshness rules

- Availability must have an expiration timestamp.
- Stale availability must not be used for autonomous booking.
- The system must request reconfirmation before booking when availability exceeds a tenant-configured age.
- Availability updates must be deduplicated.
- Newer updates must supersede older updates.

---

# 13. Matching Engine Requirements

## 13.1 Matching stages

1. Candidate retrieval
2. Hard constraint filtering
3. Feasibility calculation
4. Risk evaluation
5. Commercial scoring
6. Preference scoring
7. Relationship scoring
8. Ranking
9. Explanation generation
10. Outreach eligibility check

## 13.2 Hard constraints

A candidate must be rejected when:

- Equipment is incompatible.
- Truck is unavailable.
- Pickup cannot be reached on time.
- Carrier authority is inactive.
- Insurance does not meet requirements.
- Commodity is prohibited.
- Payload exceeds capacity.
- Required certification is missing.
- Geographic restriction is violated.
- Driver hours are insufficient.
- Carrier is blocked.
- Carrier risk exceeds threshold.
- Carrier is already committed to another load.

## 13.3 Soft-ranking signals

- Deadhead distance
- Estimated travel time
- Preferred lane match
- Destination preference
- Home-time alignment
- Rate expectation
- Historical acceptance
- Historical response time
- On-time pickup percentage
- On-time delivery percentage
- Cancellation rate
- Claims history
- Facility familiarity
- Broker relationship
- Driver preference
- Backhaul opportunity
- Estimated margin
- Fraud risk
- Communication responsiveness

## 13.4 Matching output

Each match must include:

- Match score
- Rank
- Eligible or ineligible status
- Rejection reasons
- Score components
- Recommended offer
- Estimated deadhead
- Estimated pickup arrival
- Confidence
- Risk flags

## 13.5 Matching service-level objectives

- Generate initial candidates within 2 seconds for standard loads.
- Return ranked results within 5 seconds for interactive use.
- Support batch matching for thousands of loads.
- Support re-ranking after carrier response.
- Support tenant-specific scoring weights.

---

# 14. Outreach Orchestration Requirements

## 14.1 Outreach campaigns

A campaign must define:

- Load
- Candidate population
- Contact channels
- Contact wave size
- Contact priority
- Business hours
- Retry policy
- Stop conditions
- Escalation policy
- Message templates

## 14.2 Wave strategy

The system should support:

- Highest-quality candidates first
- Preferred carriers first
- Relationship carriers first
- Lowest-cost candidates first
- Geographic expansion
- Urgency-based wave expansion
- Multi-channel fallback

## 14.3 Contact protections

The system must prevent:

- Duplicate calls
- Duplicate messages
- Contacting blocked carriers
- Contacting opted-out recipients
- Contacting outside permitted hours
- Offering booked loads
- Contacting a carrier too frequently
- Multiple simultaneous negotiations for the same truck
- Multiple agents speaking to the same contact without coordination

## 14.4 Campaign stop conditions

Stop outreach when:

- Load is booked.
- Load is cancelled.
- Human pauses campaign.
- Maximum contact attempts are reached.
- Pickup window is no longer feasible.
- Customer policy prevents further outreach.

---

# 15. Voice Agent Requirements

## 15.1 Supported call types

- Inbound carrier sales
- Outbound carrier sourcing
- Rate negotiation
- Driver check calls
- Appointment scheduling
- Carrier verification
- Document reminder
- Exception escalation
- Human transfer

## 15.2 Telephony capabilities

- Phone number provisioning
- SIP integration
- Inbound routing
- Outbound dialing
- Call recording
- DTMF
- Voicemail detection
- Answering-machine detection
- Call transfer
- Warm transfer
- Conference transfer
- Call status webhooks
- Call termination
- Call retry
- Number reputation management

## 15.3 Audio requirements

- Streaming speech recognition
- Streaming text-to-speech
- Voice activity detection
- Interruption handling
- Barge-in
- Noise suppression
- Truck-cabin noise tolerance
- Low-latency turn-taking
- Accent support
- Multilingual support
- Number and address confirmation

## 15.4 Conversation requirements

The agent must:

- Identify the caller.
- Determine intent.
- Retrieve relevant context.
- Authenticate when required.
- Confirm critical details.
- Execute approved tools.
- Summarize the call.
- Record commitments.
- Trigger follow-up.
- Transfer when confidence is low.
- Disclose AI use according to configured policy.

## 15.5 Voice latency targets

- Audio-to-transcript partial latency under 500 milliseconds.
- Agent first-response latency under 1.5 seconds when possible.
- Tool round-trip latency under 2 seconds for common reads.
- Transfer initiation under 3 seconds.
- Total dropped-call rate below 1 percent excluding carrier-network failures.

## 15.6 Call outcome taxonomy

- Interested
- Not interested
- Counteroffer
- Booked
- Follow-up requested
- No answer
- Voicemail
- Wrong number
- Carrier unavailable
- Failed verification
- Human transfer
- Technical failure
- Opt-out

---

# 16. Email Agent Requirements

## 16.1 Supported providers

- Gmail
- Microsoft 365
- Generic IMAP and SMTP where required
- Transactional email provider

## 16.2 Email ingestion

The system must:

- Ingest new messages.
- Preserve threading.
- Parse headers.
- Extract attachments.
- Detect tenant and mailbox.
- Identify related load.
- Identify carrier.
- Classify intent.
- Extract structured facts.
- Generate or send replies.
- Sync status to external systems.

## 16.3 Email classifications

- Load inquiry
- Rate offer
- Counteroffer
- Tracking update
- Appointment request
- Appointment confirmation
- Rate confirmation
- Proof of delivery
- Invoice
- Detention
- Layover
- Claim
- Payment question
- Compliance request
- Spam

## 16.4 Email automation controls

- Draft-only mode
- Human approval mode
- Autonomous mode
- Tenant-specific sender restrictions
- Attachment restrictions
- Confidence thresholds
- Restricted recipient domains
- Sending limits
- Thread-level audit logs

---

# 17. SMS and Messaging Requirements

## 17.1 Channels

- SMS
- WhatsApp
- Telegram
- In-app messaging
- Future support for Google Chat and other channels

## 17.2 Capabilities

- Two-way messaging
- Delivery receipts
- Opt-out handling
- Rich links
- Structured quick replies
- Document upload links
- Tracking links
- Rate confirmation links
- Multilingual responses
- Channel handoff
- Thread continuity
- Message templates

## 17.3 Compliance

The system must support:

- Consent tracking
- Opt-out keywords
- Quiet hours
- Messaging retention
- Tenant-specific legal text
- Number registration where required
- Delivery-failure handling

---

# 18. Negotiation Engine Requirements

## 18.1 Negotiation state machine

Required states:

- Not started
- Initial offer sent
- Carrier countered
- Broker countered
- Awaiting broker approval
- Awaiting carrier response
- Verbal acceptance
- Rate confirmation sent
- Signed
- Booked
- Rejected
- Expired
- Cancelled

## 18.2 Negotiation inputs

- Target rate
- Maximum approved rate
- Customer revenue
- Minimum margin
- Market estimate
- Carrier requested rate
- Pickup urgency
- Candidate availability
- Historical lane rates
- Carrier reliability
- Relationship strength
- Customer priority
- Number of active negotiations

## 18.3 Policy controls

The platform must support:

- Opening offer
- Maximum autonomous increment
- Maximum number of counters
- Maximum approved rate
- Human approval threshold
- Time-based escalation
- Urgency adjustment
- Reliability premium
- Preferred-carrier premium
- Minimum margin
- Prohibited disclosure rules

## 18.4 Concurrency controls

The system must use:

- Database transactions
- Optimistic locking
- Version numbers
- Idempotency keys
- Reservation locks
- Unique booking constraints
- Duplicate-request detection

## 18.5 Negotiation audit

Every negotiation action must record:

- Actor
- Actor type
- Offer amount
- Previous offer
- Policy used
- Model recommendation
- Human approval
- Timestamp
- Channel
- Conversation reference
- Outcome

---

# 19. Booking Requirements

## 19.1 Booking workflow

1. Validate carrier eligibility.
2. Validate truck availability.
3. Validate load availability.
4. Validate agreed rate.
5. Create temporary reservation.
6. Collect driver and equipment details.
7. Request approval when required.
8. Generate rate confirmation.
9. Obtain acceptance.
10. Confirm booking transactionally.
11. Stop outreach.
12. Update TMS.
13. Notify stakeholders.
14. Start tracking workflow.

## 19.2 Reservation requirements

- Configurable expiration.
- Exclusive or non-exclusive mode.
- Automatic release on timeout.
- Human release option.
- Conflict detection.
- Audit history.

## 19.3 Rate confirmation requirements

The document must support:

- Broker details
- Carrier details
- Load number
- Pickup and delivery
- Commodity
- Equipment
- Rate
- Accessorial terms
- Tracking requirements
- Special instructions
- Signatures
- Timestamp
- Document version

## 19.4 Acceptance methods

- Electronic signature
- Email acceptance
- SMS link
- Portal acceptance
- Recorded verbal acceptance where legally approved

---

# 20. Shipment Tracking Requirements

## 20.1 Tracking sources

- Driver GPS
- Mobile web tracking link
- Telematics
- ELD providers
- TMS updates
- Visibility platforms
- SMS
- Voice check calls
- Email updates
- Manual updates

## 20.2 Shipment lifecycle

- Booked
- Dispatched
- Driver assigned
- En route to pickup
- Arrived at pickup
- Loading
- Picked up
- In transit
- Delayed
- Arrived at delivery
- Unloading
- Delivered
- Proof of delivery received
- Closed

## 20.3 Tracking events

Each event must include:

- Shipment
- Event type
- Timestamp
- Source
- Location
- Latitude
- Longitude
- Accuracy
- User or system actor
- Evidence
- Confidence
- Notes

## 20.4 Exception detection

The system must detect:

- Late departure
- Missed pickup
- Missed delivery
- Driver unreachable
- Truck not moving
- Route deviation
- GPS mismatch
- Tracking disabled
- Temperature violation
- Facility delay
- Equipment breakdown
- Accident
- Cargo issue
- Rejected load
- Unauthorized re-brokering suspicion

## 20.5 Exception response

The system should support:

- Automated reminder
- Driver call
- Dispatcher call
- Broker alert
- Customer alert
- Supervisor escalation
- Appointment rescheduling
- Case creation
- Re-cover workflow

---

# 21. Appointment Scheduling Requirements

## 21.1 Scheduling channels

- Facility API
- Email
- Phone
- EDI
- Web portal
- Manual scheduling

## 21.2 Appointment fields

- Facility
- Load
- Stop
- Requested date
- Requested time
- Acceptable window
- Confirmed date
- Confirmed time
- Confirmation number
- Dock
- Contact
- Instructions
- Status

## 21.3 Appointment statuses

- Not requested
- Request pending
- Awaiting facility
- Confirmed
- Reschedule requested
- Rescheduled
- Failed
- Requires human review
- Cancelled

## 21.4 Browser automation

For portals without APIs, the system may use browser automation with:

- Playwright workers
- Credential vaulting
- Session management
- Screenshot evidence
- DOM validation
- Human review for uncertain results
- CAPTCHA fallback
- Rate limits
- Retry protection

---

# 22. Document Management Requirements

## 22.1 Supported documents

- Rate confirmation
- W-9
- Certificate of insurance
- Operating authority
- Driver license
- Truck photo
- Trailer photo
- Bill of lading
- Proof of delivery
- Lumper receipt
- Detention document
- Invoice
- Claim document

## 22.2 Ingestion channels

- Web upload
- Mobile upload
- Email attachment
- SMS link
- API
- TMS integration
- Scanned document

## 22.3 Processing

The system must:

- Scan for malware.
- Store original file.
- Generate checksum.
- Classify document.
- Extract structured data.
- Validate against expected load.
- Detect duplicate documents.
- Flag low-confidence extraction.
- Support human correction.
- Retain extraction evidence.

## 22.4 Storage requirements

- Encrypted object storage
- Tenant isolation
- Versioning
- Retention policies
- Legal hold support
- Signed access URLs
- Access logs

---

# 23. Compliance and Fraud Requirements

## 23.1 Carrier verification

The system must verify:

- MC number
- USDOT number
- Operating authority
- Insurance
- Safety status
- Contact information
- Address
- Email domain
- Phone ownership where available
- Bank-change requests
- Factoring information

## 23.2 Driver verification

The system should support:

- Driver-license capture
- Selfie
- Liveness
- Truck photo
- Trailer photo
- License plate
- VIN
- Phone verification
- Voice verification
- Device fingerprint

## 23.3 Risk signals

- New or changed contact
- New email domain
- Bank-account change
- Multiple carriers using one number
- IP anomaly
- Device anomaly
- Location mismatch
- Repeated failed verification
- Suspicious lane interest
- Re-brokering patterns
- Historical claim activity
- Unusual document metadata

## 23.4 Risk score

The score must include:

- Identity risk
- Authority risk
- Insurance risk
- Contact-change risk
- Device risk
- Location risk
- Behavioral risk
- Historical risk
- Transaction risk

## 23.5 Human review

High-risk actions must create a case with:

- Risk summary
- Supporting evidence
- Related carrier
- Related load
- Related communications
- Recommended action
- Reviewer decision
- Reviewer notes
- Final disposition

---

# 24. Human-in-the-Loop Requirements

## 24.1 Escalation triggers

- User requests a human.
- Confidence below threshold.
- Rate exceeds authority.
- Carrier verification fails.
- Safety event.
- Accident.
- Cargo claim.
- Legal threat.
- Ambiguous instructions.
- Tool failure.
- Conflicting records.
- High fraud risk.
- Appointment failure.
- Customer complaint.

## 24.2 Operator workspace

The workspace must show:

- Live call state
- Transcript
- Summary
- Identified caller
- Current load
- Carrier profile
- Truck availability
- Negotiation history
- Risk alerts
- Suggested response
- Tool history
- Transfer controls
- Override controls

## 24.3 Approval queue

Supported approval types:

- Rate approval
- Carrier exception
- Insurance exception
- High-risk booking
- Appointment exception
- Document correction
- Fraud decision
- Customer notification
- Autonomous-action override

---

# 25. Integration Platform Requirements

## 25.1 Integration categories

- Transportation management systems
- Load boards
- Telematics
- ELD
- Compliance data
- Email
- Telephony
- Messaging
- Mapping
- Market-rate data
- Electronic signature
- Storage
- Analytics

## 25.2 Integration framework

Each connector must support:

- OAuth or API credentials
- Secret rotation
- Webhooks
- Polling fallback
- Retry policy
- Idempotency
- Rate-limit handling
- Mapping configuration
- Error visibility
- Replay
- Dead-letter queue
- Health status
- Tenant-level enablement

## 25.3 Webhook requirements

- Signature verification
- Timestamp validation
- Replay protection
- Idempotency key
- Schema validation
- Audit logging
- Retry
- Dead-letter routing

## 25.4 Integration event log

Every external interaction must capture:

- Provider
- Tenant
- Operation
- Request ID
- Correlation ID
- Timestamp
- Status
- Retry count
- Error category
- Redacted request metadata
- Redacted response metadata

---

# 26. AI and Agent Architecture Requirements

## 26.1 Agent layers

1. Channel adapter
2. Speech or message processing
3. Identity resolution
4. Intent classification
5. Context assembly
6. Policy evaluation
7. Model invocation
8. Tool selection
9. Tool validation
10. Domain-service execution
11. Response generation
12. State persistence
13. Evaluation
14. Audit logging

## 26.2 Model gateway

The model gateway must support:

- Multiple providers
- Model routing
- Fallback models
- Cost tracking
- Latency tracking
- Rate-limit handling
- Prompt versioning
- Tenant model policies
- PII redaction
- Response validation
- Structured outputs

## 26.3 Structured outputs

Structured schemas are required for:

- Intent classification
- Entity extraction
- Tool arguments
- Call summary
- Email classification
- Risk extraction
- Document extraction
- Exception classification
- Negotiation recommendation
- Match explanation

## 26.4 Tool registry

Each tool must define:

- Name
- Description
- Input schema
- Output schema
- Required permissions
- Risk level
- Idempotency behavior
- Timeout
- Retry policy
- Audit policy

## 26.5 Tool-execution controls

Before execution, the platform must validate:

- User authorization
- Tenant policy
- Required data
- Transaction state
- Rate limit
- Financial limit
- Risk threshold
- Idempotency key
- Tool-specific rules

## 26.6 Agent memory

Memory must be separated into:

- Conversation memory
- Structured transaction state
- Carrier preferences
- Tenant policies
- Historical relationship facts
- Temporary session context

Critical transactional state must not rely on free-form memory.

## 26.7 Hallucination prevention

The agent must never invent:

- Load availability
- Rate
- Appointment
- Pickup number
- Delivery number
- Carrier authority
- Insurance status
- Booking confirmation
- Payment status
- Tracking event

These values must come from authoritative services.

## 26.8 Confidence handling

Recommended behavior:

- High confidence and low risk: execute.
- Medium confidence: ask a clarifying question.
- Low confidence: escalate.
- High risk regardless of confidence: require policy approval.

---

# 27. Workflow Orchestration Requirements

## 27.1 Durable workflows

A workflow engine such as Temporal should manage:

- Load coverage
- Outreach campaigns
- Negotiation
- Booking
- Appointment scheduling
- Shipment tracking
- Document collection
- Carrier verification
- Exception resolution
- Human approval

## 27.2 Workflow guarantees

- Durable state
- Retry
- Timeout
- Cancellation
- Signal handling
- Human approval waiting
- Provider outage recovery
- Idempotent activities
- Workflow versioning

## 27.3 Example workflows

### Cover load workflow

1. Validate load.
2. Generate candidates.
3. Start outreach wave.
4. Wait for responses.
5. Start negotiations.
6. Reserve selected carrier.
7. Generate rate confirmation.
8. Await acceptance.
9. Confirm booking.
10. Start shipment tracking.

### Carrier falloff workflow

1. Mark falloff.
2. Release reservation.
3. Notify broker.
4. Recalculate pickup feasibility.
5. Restart matching.
6. Contact replacement candidates.
7. Update shipper if required.

### Tracking exception workflow

1. Detect exception.
2. Validate signal.
3. Contact driver.
4. Contact dispatcher.
5. Update ETA.
6. Notify broker.
7. Reschedule appointment if needed.
8. Close or escalate case.

---

# 28. Data Architecture Requirements

## 28.1 Recommended storage

- PostgreSQL for transactional data
- PostGIS for geospatial queries
- Redis for cache, locks, sessions, and rate limits
- Object storage for documents and recordings
- Search engine for full-text and operational search
- Warehouse for analytics
- Event bus for asynchronous processing

## 28.2 Core entities

- Organizations
- Users
- Roles
- Brokers
- Carriers
- Carrier contacts
- Drivers
- Trucks
- Trailers
- Carrier preferences
- Truck availability
- Loads
- Load stops
- Load requirements
- Load rates
- Matches
- Outreach campaigns
- Communication threads
- Messages
- Calls
- Negotiations
- Offers
- Reservations
- Bookings
- Rate confirmations
- Shipments
- Shipment events
- Tracking sessions
- Exceptions
- Appointments
- Documents
- Verifications
- Fraud signals
- Risk scores
- Review cases
- Agent runs
- Tool calls
- Prompt versions
- Evaluations
- Integrations
- Audit logs

## 28.3 Data ownership

Each entity must define:

- Source of truth
- Owning service
- Allowed writers
- Read replicas or projections
- Retention policy
- PII classification
- Audit requirements

## 28.4 Event-driven consistency

The platform should use domain events for cross-service updates while maintaining transactional consistency inside service boundaries.

---

# 29. API Requirements

## 29.1 API style

- REST for external and administrative APIs
- Internal RPC where justified
- Webhooks for event delivery
- Event bus for asynchronous communication
- WebSocket or server-sent events for real-time dashboards

## 29.2 API requirements

Every API must support:

- Authentication
- Authorization
- Tenant context
- Schema validation
- Idempotency
- Pagination
- Filtering
- Sorting
- Correlation IDs
- Rate limiting
- Versioning
- Audit logging
- Consistent error format

## 29.3 Example external endpoints

- `POST /v1/loads`
- `GET /v1/loads/{id}`
- `PATCH /v1/loads/{id}`
- `POST /v1/truck-availability`
- `GET /v1/matches`
- `POST /v1/outreach-campaigns`
- `POST /v1/negotiations/{id}/offers`
- `POST /v1/bookings`
- `POST /v1/shipments/{id}/events`
- `POST /v1/documents`
- `GET /v1/audit-events`

---

# 30. Event Architecture Requirements

## 30.1 Core events

- load.created
- load.updated
- load.opened
- load.uncovered
- load.cancelled
- carrier.created
- carrier.verified
- carrier.availability.updated
- match.generated
- outreach.started
- outreach.completed
- call.started
- call.completed
- carrier.interested
- offer.submitted
- offer.accepted
- reservation.created
- reservation.expired
- booking.confirmed
- carrier.fell_off
- shipment.dispatched
- shipment.picked_up
- shipment.location_updated
- shipment.delayed
- shipment.delivered
- document.received
- proof_of_delivery.received
- risk.detected
- review.requested
- review.completed

## 30.2 Event requirements

Each event must include:

- Event ID
- Event type
- Version
- Tenant ID
- Aggregate ID
- Timestamp
- Correlation ID
- Causation ID
- Actor
- Payload
- Schema version

---

# 31. Caching Requirements

## 31.1 Cache candidates

- Active load summary
- Carrier compliance result
- Carrier preferences
- Phone-number identity resolution
- Session state
- Geocoding results
- Rate limits
- Idempotency keys
- Distributed locks
- Negotiation snapshot

## 31.2 Cache controls

- Explicit TTL
- Cache invalidation events
- Tenant namespacing
- Encryption where needed
- No cache for final authoritative decisions
- Cache hit and miss metrics

## 31.3 Sensitive data

The following should use authoritative reads or extremely short TTLs:

- Booking state
- Load availability
- Insurance validity
- Financial approval
- Bank information
- High-risk verification

---

# 32. Security Requirements

## 32.1 Encryption

- TLS in transit
- Encryption at rest
- Customer-managed keys for enterprise tier where required
- Encrypted backups
- Encrypted secrets

## 32.2 Secret management

- Central secrets manager
- No secrets in source code
- Credential rotation
- Access audit
- Environment separation
- Tenant credential isolation

## 32.3 Application security

- OWASP controls
- Input validation
- Output encoding
- CSRF protection
- SSRF protection
- SQL injection prevention
- Rate limiting
- Abuse detection
- Dependency scanning
- Container scanning
- Static analysis
- Dynamic testing

## 32.4 AI security

- Prompt injection detection
- Tool permission enforcement
- Restricted data access
- Context minimization
- Output validation
- Model-provider data controls
- Agent action audit
- Sensitive-data redaction

## 32.5 Data privacy

- Data classification
- Least-privilege access
- Tenant isolation
- Retention policies
- Data deletion workflows
- Export controls
- Recording consent policies
- PII redaction
- Access logging

---

# 33. Reliability Requirements

## 33.1 Availability targets

Initial production target:

- Core API availability: 99.9 percent
- Voice orchestration availability: 99.5 percent
- Dashboard availability: 99.9 percent
- Workflow execution durability: 99.99 percent

## 33.2 Failure handling

The system must handle:

- Telephony provider outage
- LLM provider outage
- TMS outage
- Email-provider outage
- Queue backlog
- Database failover
- Worker crash
- Duplicate webhook
- Delayed event
- Partial booking failure
- Network timeout

## 33.3 Resilience patterns

- Retries with backoff
- Circuit breakers
- Bulkheads
- Dead-letter queues
- Idempotency
- Provider fallback
- Graceful degradation
- Health checks
- Load shedding
- Backpressure

## 33.4 Disaster recovery

- Automated backups
- Point-in-time recovery
- Cross-region backup where required
- Recovery runbooks
- Restoration testing
- Defined recovery-time objective
- Defined recovery-point objective

---

# 34. Performance Requirements

## 34.1 Scale targets

The architecture should initially support:

- 100,000 carrier profiles
- 50,000 active trucks
- 10,000 daily loads
- 25,000 daily calls
- 250,000 daily messages
- 1,000 concurrent workflows
- 500 concurrent voice sessions

## 34.2 Response targets

- Standard API reads under 300 milliseconds at p95
- Standard writes under 500 milliseconds at p95
- Search under 1 second at p95
- Match generation under 5 seconds
- Dashboard updates within 3 seconds
- Event processing delay under 10 seconds for standard events

---

# 35. Observability Requirements

## 35.1 Telemetry

The platform must collect:

- Logs
- Metrics
- Traces
- Audit events
- Business events
- Model metrics
- Voice metrics
- Integration metrics

## 35.2 Required dashboards

- API health
- Database health
- Queue depth
- Workflow failures
- Provider latency
- Call latency
- Call completion
- Tool failures
- Model cost
- Model error rate
- Booking conversion
- Matching latency
- Integration health

## 35.3 Alerting

Alerts should exist for:

- Error-rate spike
- Booking failures
- TMS synchronization failures
- Voice-provider outage
- LLM-provider outage
- Queue backlog
- Database saturation
- Fraud spike
- Low agent confidence
- High transfer rate
- Call drop spike
- Document-processing failure

---

# 36. Analytics Requirements

## 36.1 Marketplace metrics

- Loads created
- Loads covered
- Available trucks
- Match rate
- Time to first match
- Time to book
- Coverage rate
- Acceptance rate
- Repeat carrier rate

## 36.2 Financial metrics

- Target rate
- Booked rate
- Gross margin
- Procurement savings
- Cost per booked load
- Cost per successful call
- Agent cost per transaction

## 36.3 Communication metrics

- Calls per load
- Connection rate
- Average call duration
- Email response rate
- SMS response rate
- Transfer rate
- Opt-out rate

## 36.4 Agent metrics

- Intent accuracy
- Extraction accuracy
- Tool-call accuracy
- Policy compliance
- Unsupported-claim rate
- Task completion
- Escalation precision
- Latency
- Cost

## 36.5 Operational metrics

- On-time pickup
- On-time delivery
- Tracking compliance
- Falloff rate
- Exception rate
- Appointment success
- Proof-of-delivery cycle time

---

# 37. AI Evaluation Requirements

## 37.1 Offline evaluation

Maintain datasets for:

- Intent classification
- Carrier identity extraction
- Rate extraction
- Date and time extraction
- Load matching
- Negotiation decisions
- Call summaries
- Email classification
- Risk detection
- Tool selection

## 37.2 Online evaluation

Track:

- Human corrections
- Booking success
- Transfer rate
- Carrier satisfaction
- Policy violations
- Hallucinations
- Tool failures
- Escalation outcomes
- Conversation abandonment

## 37.3 Release gates

A model or prompt change must not be deployed unless it meets thresholds for:

- Accuracy
- Safety
- Latency
- Cost
- Tool correctness
- Policy compliance
- Regression performance

## 37.4 Prompt management

Store:

- Prompt ID
- Version
- Owner
- Purpose
- Model
- Tool set
- Temperature
- Evaluation score
- Deployment date
- Rollback version

---

# 38. Testing Requirements

## 38.1 Unit testing

Required for:

- Domain rules
- Rate policies
- Matching calculations
- Risk scoring
- State transitions
- API validation
- Data mapping

## 38.2 Integration testing

Required for:

- TMS connectors
- Telephony
- Email
- SMS
- LLM providers
- Workflow engine
- Database
- Object storage
- Electronic signature

## 38.3 End-to-end testing

Required scenarios:

- Load creation to booking
- Inbound carrier call to booking
- Outbound sourcing to booking
- Carrier falloff and re-cover
- Tracking exception
- Appointment rescheduling
- Document collection
- Fraud review
- Human transfer

## 38.4 Load testing

Test:

- Concurrent calls
- High message throughput
- Match generation
- Workflow volume
- TMS webhook spikes
- Document uploads
- Dashboard concurrency

## 38.5 Chaos testing

Test:

- Provider outage
- Database failover
- Queue delay
- Worker termination
- Duplicate messages
- Network partition
- Delayed webhooks
- Model timeout

---

# 39. Recommended Technology Stack

## 39.1 Frontend

- Next.js
- React
- TypeScript
- Component library
- Server-sent events or WebSockets
- Mobile-responsive design

## 39.2 Backend

- TypeScript
- NestJS or Fastify
- Modular monolith initially
- Domain-driven boundaries
- OpenAPI documentation

## 39.3 Data

- PostgreSQL
- PostGIS
- Redis
- Object storage
- OpenSearch when needed
- Analytics warehouse

## 39.4 Workflow and messaging

- Temporal
- SQS initially
- Kafka or Redpanda when event throughput requires it

## 39.5 Voice

- Vapi or LiveKit-based orchestration
- Twilio, Telnyx, or RingCentral
- Provider abstraction layer

## 39.6 AI

- Multi-provider model gateway
- OpenAI and Anthropic support
- Structured-output validation
- Prompt registry
- Evaluation framework

## 39.7 Infrastructure

- AWS
- ECS Fargate or Kubernetes
- Docker
- Terraform
- Managed PostgreSQL
- Managed Redis
- Managed object storage

## 39.8 Observability

- OpenTelemetry
- Datadog or equivalent
- Sentry
- Centralized logs

## 39.9 Authentication

- WorkOS, Auth0, or equivalent
- Enterprise SSO
- SCIM for enterprise customers

## 39.10 Browser automation

- Playwright
- Isolated worker pool
- Credential vault
- Screenshot evidence

---

# 40. Deployment Architecture

## 40.1 Environments

- Local
- Development
- Staging
- Production
- Optional enterprise sandbox

## 40.2 Deployment requirements

- Infrastructure as code
- Automated migrations
- Blue-green or canary deployment
- Feature flags
- Rollback
- Secret rotation
- Security scanning
- Automated tests
- Approval gates

## 40.3 Service boundaries

Start with a modular monolith for:

- Identity
- Loads
- Carriers
- Matching
- Negotiation
- Booking
- Tracking

Use separate services early for:

- Voice sessions
- Workflow workers
- Document processing
- Integration workers
- Analytics ingestion

---

# 41. User Experience Requirements

## 41.1 Broker dashboard

Must show:

- Open loads
- Uncovered loads
- Active outreach
- Active negotiations
- Suggested carriers
- Approvals
- Tracking exceptions
- Appointment issues
- Agent activity
- Booking metrics

## 41.2 Carrier dashboard

Must show:

- Available trucks
- Recommended loads
- Offers
- Negotiations
- Booked shipments
- Driver assignments
- Tracking
- Documents
- Preferences

## 41.3 Conversation inbox

Must support:

- Calls
- Email
- SMS
- WhatsApp
- Search
- Filters
- AI summaries
- Sentiment
- Outcome
- Follow-up
- Human assignment

## 41.4 Mobile requirements

Carrier and driver workflows must be mobile-first and usable with minimal typing.

---

# 42. MVP Scope

## Phase 1: Broker-side load coverage

Deliver:

- Broker authentication
- Tenant setup
- Load creation
- Carrier database
- Truck availability
- Matching
- Outbound voice calls
- Structured call extraction
- Rule-based negotiation
- Human approval
- Booking record
- Basic dashboard
- Audit logs

## Phase 2: TMS and tracking

Deliver:

- TMS connector
- Webhooks
- Load synchronization
- Driver tracking links
- Check calls
- Shipment timeline
- Exception alerts
- Proof-of-delivery upload

## Phase 3: Carrier dispatcher

Deliver:

- Carrier onboarding
- Carrier portal
- Preferences
- Truck availability
- Load recommendations
- SMS and email offers
- Carrier negotiation
- Driver assignment

## Phase 4: Two-sided marketplace

Deliver:

- Shared match graph
- Automated negotiation
- Rate recommendation
- Marketplace liquidity controls
- Relationship memory
- Fraud scoring
- Re-cover automation

## Phase 5: Enterprise platform

Deliver:

- SSO
- SCIM
- EDI
- Advanced RBAC
- RingCentral
- Microsoft 365
- Custom TMS connectors
- Advanced audit reporting
- Multi-region recovery
- Enterprise SLAs

---

# 43. MVP Acceptance Criteria

The MVP is ready for pilot when:

- A broker can create or import a load.
- The system can identify qualified carriers.
- The system can call carriers.
- The system can extract structured responses.
- The system can negotiate within configured limits.
- A human can approve an exception.
- The system can reserve and book one carrier without double booking.
- A rate confirmation can be generated.
- All actions are audited.
- Failed workflows can be retried safely.
- The operator can see live and historical activity.
- Tenant data is isolated.
- Critical actions are idempotent.
- The platform can recover from provider timeouts.

---

# 44. Critical Architectural Decisions

## 44.1 Modular monolith before microservices

Begin with a modular monolith to preserve development speed and transactional simplicity. Extract services only when scaling, security, or operational isolation justifies the split.

## 44.2 Workflow engine from the beginning

Use a durable workflow engine at launch. Freight processes are long-running and should not be implemented as ad hoc background jobs.

## 44.3 PostgreSQL as the transactional core

Use PostgreSQL with PostGIS as the primary system of record. Add specialized stores only for proven requirements.

## 44.4 Provider abstractions

Abstract telephony, LLM, messaging, email, maps, and compliance providers to avoid lock-in.

## 44.5 AI as planner, domain services as executors

The model should interpret, reason, and propose actions. Domain services must validate and execute transactions.

## 44.6 Event-driven integration

Use events for cross-module updates, analytics, and external synchronization while keeping core booking operations transactionally consistent.

---

# 45. Key Risks

## 45.1 Hallucinated transactional facts

Mitigation:

- Tool-only authoritative facts
- Structured outputs
- Policy checks
- Confirmation steps
- Human approval

## 45.2 Double booking

Mitigation:

- Reservation locks
- Transactions
- Unique constraints
- Version checks
- Idempotency keys

## 45.3 Carrier fraud

Mitigation:

- Multi-layer verification
- Risk scoring
- Human review
- Contact-change controls
- Evidence retention

## 45.4 Provider dependency

Mitigation:

- Abstraction layer
- Fallback providers
- Circuit breakers
- Graceful degradation
- Replayable workflows

## 45.5 Poor voice quality

Mitigation:

- Multiple speech providers
- Noise testing
- Latency monitoring
- Human transfer
- SMS fallback

## 45.6 Integration inconsistency

Mitigation:

- Source-of-truth rules
- Idempotent sync
- Versioning
- Reconciliation jobs
- Integration event logs

## 45.7 Model regression

Mitigation:

- Evaluation datasets
- Canary releases
- Prompt versioning
- Rollback
- Online quality monitoring

---

# 46. Future Enhancements

- Predictive carrier acceptance
- Dynamic pricing
- Automated backhaul planning
- Facility performance scoring
- Driver home-time optimization
- Multilingual voice agents
- Claims intake
- Automated accessorial validation
- Invoice reconciliation
- Carrier payment workflows
- Shipper portal
- Mobile driver application
- Autonomous browser agents
- Network-wide marketplace optimization
- Graph-based carrier relationship intelligence
- Reinforcement learning for negotiation policies

---

# 47. Final Architecture Summary

RelayGrid AI should be built as a multi-tenant, TypeScript-first, event-driven freight transaction platform with durable workflows, structured domain services, AI-powered communication agents, deterministic policy enforcement, human approvals, and comprehensive auditability.

The defining architecture is:

- AI agents manage conversations and interpret intent.
- Domain services own transactional truth.
- A workflow engine manages long-running operations.
- PostgreSQL stores authoritative business state.
- PostGIS supports geospatial matching.
- Redis supports caching, locks, sessions, and idempotency.
- Events connect modules and integrations.
- Humans supervise high-risk or ambiguous actions.
- Every action is observable, explainable, and reversible where possible.

The product should be treated as a freight operating system with conversational interfaces, not as a voice bot with freight prompts.
