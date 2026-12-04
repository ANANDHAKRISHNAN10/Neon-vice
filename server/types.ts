export interface UserRecord {
  id: string;
  username: string;
  email: string | null;
  passwordHash: string | null;
  isGuest: boolean;
  outfitId: string;
  createdAt: string;
  lastSeenAt: string;
}

export interface SaveGamePayload {
  cash: number;
  reputation: number;
  health: number;
  armor: number;
  currentMissionIndex: number;
  currentStepIndex?: number;
  completedMissionIds: string[];
  collectedPackageIds: string[];
  ownedBusinessIds: string[];
  ownedOutfitIds: string[];
  activeOutfitId: string;
  storedVehicles: string[];
  weapons: {
    id: string;
    unlocked: boolean;
    clipAmmo: number;
    reserveAmmo: number;
  }[];
  timeOfDay: number;
  weather: string;
  bestCircuitMs?: number | null;
  playtimeSeconds?: number;
}

export interface PlayerSaveRecord {
  userId: string;
  saveJson: SaveGamePayload;
  cash: number;
  reputation: number;
  missionsCompleted: number;
  packagesCollected: number;
  businessesOwned: number;
  bestCircuitMs: number | null;
  playtimeSeconds: number;
  updatedAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  username: string;
  isGuest: boolean;
  outfitId: string;
  cash: number;
  reputation: number;
  missionsCompleted: number;
  packagesCollected: number;
  businessesOwned: number;
  bestCircuitMs: number | null;
  playtimeSeconds: number;
  updatedAt: string;
  isOnline: boolean;
}

export interface BioChemCompoundRecord {
  cid: number;
  queryName: string;
  normalizedName: string;
  molecularFormula: string;
  molecularWeight: number;
  canonicalSmiles: string;
  inchiKey: string;
  xLogP: number;
  tpsa: number;
  hBondDonorCount: number;
  hBondAcceptorCount: number;
  rotatableBondCount: number;
  complexity: number;
  image2dUrl: string;
  pubchemRecordUrl: string;
  lipinskiViolations: number;
  lipinskiPass: boolean;
  veberPass: boolean;
  bbbPermeable: boolean;
  discoveredBy: string | null;
  lookupCount: number;
  updatedAt: string;
}

export type CityEventType =
  | 'mission'
  | 'wanted'
  | 'property'
  | 'biochem'
  | 'chat'
  | 'arrival';

export interface CityEventRecord {
  id: string;
  eventType: CityEventType;
  actorName: string;
  message: string;
  district: string | null;
  createdAt: string;
}

export interface MissionCatalogEntry {
  id: string;
  title: string;
  rewardCash: number;
  rewardReputation: number;
}

export const CANONICAL_MISSIONS: Record<string, MissionCatalogEntry> = {
  m1_neon_arrival: {
    id: 'm1_neon_arrival',
    title: '01. Neon Arrival',
    rewardCash: 1500,
    rewardReputation: 150,
  },
  m2_chem_intercept: {
    id: 'm2_chem_intercept',
    title: '02. Molecular Contraband',
    rewardCash: 2800,
    rewardReputation: 300,
  },
  m3_street_heat: {
    id: 'm3_street_heat',
    title: '03. Outrun Sunset Circuit',
    rewardCash: 4000,
    rewardReputation: 450,
  },
  m4_harbor_heist: {
    id: 'm4_harbor_heist',
    title: '04. Scarab Bay Escape',
    rewardCash: 6500,
    rewardReputation: 650,
  },
  m5_crown_of_vice: {
    id: 'm5_crown_of_vice',
    title: '05. Crown of Neon Vice',
    rewardCash: 15000,
    rewardReputation: 1200,
  },
};
