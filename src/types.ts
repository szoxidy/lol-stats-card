export type SnapshotStatus = 'ready' | 'stale' | 'unavailable';
export type ProfileIconSource = 'client' | 'data-dragon' | 'reference-match';

export type PlayerConfig = {
  name: string;
  tag: string;
  region: string;
};

export type RankedEntry = {
  tier: string;
  division: string;
  leaguePoints: number | null;
  wins: number | null;
  losses: number | null;
  provisional: boolean;
};

export type RankedData = {
  status: SnapshotStatus;
  updatedAt: string | null;
  solo: RankedEntry | null;
  flex: RankedEntry | null;
};

export type Game = {
  championId: number;
  championName: string;
  won: boolean;
  kills: number;
  deaths: number;
  assists: number;
  duration?: number;
  queueId: number | null;
  mode: string;
  endedAt: string | null;
  damage?: number;
  teamDamage?: number;
  teamKills?: number;
};

export type HistoryData = {
  status: SnapshotStatus;
  updatedAt: string | null;
  fetched: number;
  excluded: number;
  games: Game[];
};

export type OwnedSkin = {
  id: number;
  championId: number;
  name: string;
};

export type Snapshot = {
  version: 1;
  accountKey: string;
  syncedAt: string;
  profile: {
    name: string;
    tag: string;
    level: number | null;
    region: string;
    profileIconId: number | null;
    backgroundSkinId: number | null;
  };
  ranked: RankedData;
  history: HistoryData;
  ownedSkins: OwnedSkin[];
  assets: {
    profileIcon: string | null;
    profileIconSource: ProfileIconSource | null;
    backgroundArt: string | null;
    champions: Record<number, string>;
  };
};

export type ChampionCatalogEntry = {
  id: number;
  name: string;
  title: string;
};

export type ChampionCatalog = Record<number, ChampionCatalogEntry>;

export type Summoner = {
  puuid?: string;
  summonerId?: number;
  gameName?: string;
  displayName?: string;
  tagLine?: string;
  summonerLevel?: number;
  profileIconId?: number;
};

export type LcuConnection = {
  port: number;
  password: string;
  pid: number;
  region: string;
};

export type LcuClient = (endpoint: string, binary?: boolean) => Promise<unknown>;

export type CardRequest = {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
};

export type CardResponse = {
  headersSent: boolean;
  writeHead: (status: number, headers?: Record<string, string | number | undefined>) => CardResponse;
  setHeader: (key: string, value: string | number) => void;
  write: (chunk: string | Buffer | Uint8Array) => boolean;
  end: (chunk?: string | Buffer | Uint8Array) => void;
};

export type SnapshotStore = {
  read: () => Promise<Snapshot | null>;
  write: (snapshot: Snapshot) => Promise<Snapshot>;
};

export type SnapshotTarget = {
  name?: string;
  url: string;
  method?: string;
  tokenEnv?: string;
};
