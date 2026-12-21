import {
  Result,
  SettingsDTO,
  UpdateSettingsDTO,
  SessionDTO,
  MediaFolderDTO,
  CatalogQuery,
  SongDTO,
  UpdateSongDTO,
  QueueItemDTO,
  QueueEventDTO,
  AddToQueueDTO,
  UpdateQueueItemDTO,
  ReorderQueueDTO,
  UndoReorderDTO,
  QueueTransitionDTO,
  SingerDTO,
  CreateSingerDTO,
  PlaybackSnapshotDTO,
  PlaybackStatus,
  PlayerCommandDTO,
  DisplayInfo,
  AssignDisplaysDTO,
} from '@karaoke/contracts';

export interface PickedSubfolderDTO {
  name: string;
  path: string;
  hasMedia: boolean;
}

export interface PickedFoldersResultDTO {
  cancelled: boolean;
  selectedPaths: string[];
  parentPath: string | null;
  parentName: string | null;
  subfolders: PickedSubfolderDTO[];
}

export interface AddFoldersResultDTO {
  added: MediaFolderDTO[];
  reactivated: MediaFolderDTO[];
  skippedDuplicates: number;
}

export interface PaginatedResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface VolumesStoreDTO {
  songs: Record<string, number>;
  ambientVolume: number;
  applauseVolume: number;
  karaokeDefaultVolume: number;
  masterVolume: number;
  autoSaveSongVolume: boolean;
  autoKaraokeEnabled: boolean;
  autoKaraokeDelaySec: number;
  publicBackgroundPath: string | null;
}

export type SfxCategory = 'applause' | 'ovation' | 'laughs';

export interface SfxFileEntryDTO {
  name: string;
  category: SfxCategory;
  url: string;
  sizeBytes: number;
  mtimeMs: number;
}

export interface SfxManifestDTO {
  rootPath: string;
  categories: Record<SfxCategory, SfxFileEntryDTO[]>;
}

export interface PublicOverlayStateDTO {
  mode: 'IDLE' | 'REQUEST_SONG' | 'COUNTDOWN' | 'READY';
  sessionActive?: boolean;
  countdownSec: number | null;
  singerName: string | null;
  songTitle: string | null;
  quickMessage: string | null;
  isApplauseActive?: boolean;
  playbackSpeed?: number;
  hasCustomBackground: boolean;
  backgroundVersion: number;
}

export interface PlayerPrepareResult {
  mediaUrl: string;
  mediaAssetId: string;
  songId: string;
  queueItemId: string | null;
  title: string;
  artist: string;
  singerName: string;
  durationMs: number;
  keyShift: number;
  tempoPercent?: number;
  extension?: string;
  snapshot: PlaybackSnapshotDTO;
}

export interface MasterSyncPacketDTO {
  mediaUrl: string | null;
  mediaAssetId: string | null;
  playbackState: PlaybackStatus;
  isPlaying: boolean;
  currentTimeSec: number;
  durationSec: number;
  playbackRate: number;
  sentAtEpochMs: number;
  forceSeek?: boolean;
}

export interface KaraokeAPI {
  // Configuración
  getSettings: () => Promise<Result<SettingsDTO>>;
  updateSettings: (updates: UpdateSettingsDTO) => Promise<Result<SettingsDTO>>;

  // Volúmenes memorizados (volumes.json) y fondo/overlay de Pantalla Pública
  getVolumes: () => Promise<Result<VolumesStoreDTO>>;
  saveSongVolume: (songKey: string, volume: number) => Promise<Result<VolumesStoreDTO>>;
  saveGlobalVolumes: (
    updates: Partial<Omit<VolumesStoreDTO, 'songs'>>,
  ) => Promise<Result<VolumesStoreDTO>>;
  selectPublicBackground: () => Promise<Result<VolumesStoreDTO>>;
  resetPublicBackground: () => Promise<Result<VolumesStoreDTO>>;
  broadcastPublicOverlay: (
    partial: Partial<PublicOverlayStateDTO>,
  ) => Promise<Result<PublicOverlayStateDTO>>;

  // Sesión
  getCurrentSession: () => Promise<Result<SessionDTO | null>>;
  openSession: (name: string) => Promise<Result<SessionDTO>>;
  pauseSession: (sessionId: string) => Promise<Result<SessionDTO>>;
  resumeSession: (sessionId: string) => Promise<Result<SessionDTO>>;
  closeSession: (sessionId: string) => Promise<Result<void>>;

  // Biblioteca y Carpetas
  selectFolder: () => Promise<Result<MediaFolderDTO | null>>;
  pickKaraokeFolders: () => Promise<Result<PickedFoldersResultDTO>>;
  addKaraokeFolders: (paths: string[]) => Promise<Result<AddFoldersResultDTO>>;
  selectAmbientFolder: () => Promise<Result<MediaFolderDTO | null>>;
  selectAmbientFiles: () => Promise<Result<{ addedCount: number; folderId?: string }>>;
  listFolders: () => Promise<Result<MediaFolderDTO[]>>;
  removeFolder: (folderId: string) => Promise<Result<void>>;
  removeAsset: (mediaAssetId: string) => Promise<Result<void>>;
  toggleFolder: (folderId: string, enabled: boolean) => Promise<Result<MediaFolderDTO>>;
  scanFolder: (folderId: string) => Promise<Result<{ scanId: string }>>;
  cancelScan: (folderId: string) => Promise<Result<void>>;
  listAssets: (query: CatalogQuery) => Promise<Result<PaginatedResult<SongDTO>>>;
  updateSong: (updates: UpdateSongDTO) => Promise<Result<SongDTO>>;
  locateInExplorer: (mediaAssetId: string) => Promise<Result<void>>;
  reanalyzeAsset: (mediaAssetId: string) => Promise<Result<void>>;

  // Cantantes
  createSinger: (payload: CreateSingerDTO) => Promise<Result<SingerDTO>>;
  listSingers: (sessionId: string) => Promise<Result<SingerDTO[]>>;

  // Cola de Reproducción
  getQueue: (sessionId: string) => Promise<Result<QueueItemDTO[]>>;
  addToQueue: (payload: AddToQueueDTO) => Promise<Result<QueueItemDTO>>;
  updateQueueItem: (payload: UpdateQueueItemDTO) => Promise<Result<QueueItemDTO>>;
  reorderQueue: (
    payload: ReorderQueueDTO,
  ) => Promise<Result<{ success: boolean; previousOrder: string[] }>>;
  undoReorder: (payload: UndoReorderDTO) => Promise<Result<void>>;
  transitionQueue: (payload: QueueTransitionDTO) => Promise<Result<QueueItemDTO>>;
  listQueueEvents: (sessionId: string) => Promise<Result<QueueEventDTO[]>>;

  // Reproductor multimedia y control en vivo
  preparePlayer: (payload: {
    sessionId: string;
    queueItemId: string;
  }) => Promise<Result<PlayerPrepareResult>>;
  previewAsset: (payload: {
    mediaAssetId: string;
    sessionId?: string | null;
  }) => Promise<Result<PlayerPrepareResult>>;
  sendPlayerCommand: (command: PlayerCommandDTO) => Promise<Result<PlaybackSnapshotDTO>>;
  emergencyStop: () => Promise<Result<PlaybackSnapshotDTO>>;
  getPlayerState: () => Promise<Result<PlaybackSnapshotDTO>>;
  reportPlayerEnded: (queueItemId: string | null) => Promise<Result<PlaybackSnapshotDTO>>;
  updatePlayerProgress: (
    positionMs: number,
    durationMs?: number,
  ) => Promise<Result<PlaybackSnapshotDTO>>;
  sendMasterSync: (packet: MasterSyncPacketDTO) => Promise<Result<void>>;
  requestPublicSync: () => Promise<Result<MasterSyncPacketDTO | null>>;

  // Gestión de Pantallas y Monitores
  getMonitors: () => Promise<Result<DisplayInfo[]>>;
  assignDisplays: (payload: AssignDisplaysDTO) => Promise<Result<void>>;
  togglePublicWindow: () => Promise<Result<{ isOpen: boolean }>>;
  getPublicWindowStatus: () => Promise<Result<{ isOpen: boolean }>>;
  rescuePublicWindow: () => Promise<Result<{ success: boolean; rescued: boolean }>>;

  // Efectos de Sonido (SFX externos en disco)
  scanSfx: () => Promise<Result<SfxManifestDTO>>;
  readSfxFile: (
    category: SfxCategory,
    name: string,
    transcodeToWav16?: boolean,
  ) => Promise<Result<Uint8Array>>;
  openSfxFolder: () => Promise<Result<{ path: string }>>;

  // Suscripciones a eventos seguros
  onScanProgress: (callback: (payload: unknown) => void) => () => void;
  onQueueUpdated: (
    callback: (payload: { sessionId: string; items: QueueItemDTO[] }) => void,
  ) => () => void;
  onPlayerStateChanged: (callback: (snapshot: PlaybackSnapshotDTO) => void) => () => void;
  onMasterSync: (callback: (packet: MasterSyncPacketDTO) => void) => () => void;
  onPublicSyncRequested: (callback: () => void) => () => void;
  onMonitorsChanged: (callback: (payload: { monitors: DisplayInfo[] }) => void) => () => void;
  onPublicOverlayChanged: (callback: (overlay: PublicOverlayStateDTO) => void) => () => void;
  onSfxUpdated: (callback: (manifest: SfxManifestDTO) => void) => () => void;
}

declare global {
  interface Window {
    karaokeAPI: KaraokeAPI;
  }
}
