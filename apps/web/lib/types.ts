/** View types for composite API responses the console renders (Phase G3). Domain
 *  aggregates (Load, Carrier, FraudCase, …) are imported directly from
 *  `@relaygrid/domain`; these cover endpoints that return bespoke shapes. */

export interface DashboardSummary {
  totalLoads: number;
  openLoads: number;
  bookedLoads: number;
  activeCampaigns: number;
  pendingApprovals: number;
  activeShipments: number;
  openExceptions: number;
  openFraudCases: number;
  loadsByStatus: Record<string, number>;
  uncovered: Array<{ id: string; reference: string; status: string }>;
}

export interface CarrierDashboard {
  availableTrucks: number;
  recommendedLoads: number;
  offers: number;
  activeNegotiations: number;
  bookedShipments: number;
  driverAssignments: number;
  activeTracking: number;
  documents: number;
  preferences: number;
}

export interface ActivityItem {
  action: string;
  resourceType: string;
  resourceId: string;
  outcome: string;
  actorId: string;
  occurredAt: string;
  metadata?: Record<string, unknown>;
}

export interface ReviewItem {
  id: string;
  kind: string;
  loadId: string;
  triggers: string[];
  status: string;
  requestedAt: string;
  approvedRateCents?: number | null;
  context: Record<string, unknown>;
}

export interface MatchResultView {
  carrierId: string;
  availabilityId: string;
  eligible: boolean;
  rejectionReasons: string[];
  score: number;
  rank: number;
  recommendedOffer: { cents: number; currency?: string };
  estimatedDeadheadMiles: number;
  estimatedPickupArrival: string | null;
  confidence: number;
  riskFlags: string[];
  explanationInputs?: { explanation?: string } & Record<string, unknown>;
}
