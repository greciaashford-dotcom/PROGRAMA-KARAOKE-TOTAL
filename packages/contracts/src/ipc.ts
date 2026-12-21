export const IPC_CHANNELS = {
  // Configuración
  SETTINGS_GET: 'settings:get',
  SETTINGS_UPDATE: 'settings:update',

  // Volúmenes memorizados y fondo público (volumes.json)
  VOLUMES_GET_ALL: 'volumes:getAll',
  VOLUMES_SAVE_SONG: 'volumes:saveSong',
  VOLUMES_SAVE_GLOBAL: 'volumes:saveGlobal',
  PUBLIC_SELECT_BACKGROUND: 'public:selectBackground',
  PUBLIC_RESET_BACKGROUND: 'public:resetBackground',
  PUBLIC_BROADCAST_OVERLAY: 'public:broadcastOverlay',

  // Biblioteca y Carpetas
  LIBRARY_SELECT_FOLDER: 'library:selectFolder',
  LIBRARY_PICK_FOLDERS: 'library:pickFolders',
  LIBRARY_ADD_FOLDERS: 'library:addFolders',
  LIBRARY_SELECT_AMBIENT_FOLDER: 'library:selectAmbientFolder',
  LIBRARY_SELECT_AMBIENT_FILES: 'library:selectAmbientFiles',
  LIBRARY_LIST_FOLDERS: 'library:listFolders',
  LIBRARY_REMOVE_FOLDER: 'library:removeFolder',
  LIBRARY_REMOVE_ASSET: 'library:removeAsset',
  LIBRARY_TOGGLE_FOLDER: 'library:toggleFolder',
  LIBRARY_SCAN_FOLDER: 'library:scanFolder',
  LIBRARY_CANCEL_SCAN: 'library:cancelScan',
  LIBRARY_LIST_ASSETS: 'library:listAssets',
  LIBRARY_UPDATE_SONG: 'library:updateSong',
  LIBRARY_LOCATE_IN_EXPLORER: 'library:locateInExplorer',
  LIBRARY_REANALYZE_ASSET: 'library:reanalyzeAsset',

  // Sesión y Cantantes
  SESSION_GET_CURRENT: 'session:getCurrent',
  SESSION_OPEN: 'session:open',
  SESSION_PAUSE: 'session:pause',
  SESSION_RESUME: 'session:resume',
  SESSION_CLOSE: 'session:close',
  SINGER_CREATE: 'singer:create',
  SINGER_LIST: 'singer:list',

  // Cola
  QUEUE_GET: 'queue:get',
  QUEUE_ADD: 'queue:add',
  QUEUE_UPDATE_ITEM: 'queue:updateItem',
  QUEUE_REORDER: 'queue:reorder',
  QUEUE_UNDO_REORDER: 'queue:undoReorder',
  QUEUE_TRANSITION: 'queue:transition',
  QUEUE_LIST_EVENTS: 'queue:listEvents',

  // Reproductor
  PLAYER_PREPARE: 'player:prepare',
  PLAYER_PREVIEW_ASSET: 'player:previewAsset',
  PLAYER_COMMAND: 'player:command',
  PLAYER_EMERGENCY_STOP: 'player:emergencyStop',
  PLAYER_GET_STATE: 'player:getState',
  PLAYER_REPORT_ENDED: 'player:reportEnded',
  PLAYER_UPDATE_PROGRESS: 'player:updateProgress',
  PLAYER_MASTER_SYNC: 'player:masterSync',
  PUBLIC_REQUEST_SYNC: 'public:requestSync',

  // Pantallas
  DISPLAY_GET_MONITORS: 'display:getMonitors',
  DISPLAY_ASSIGN: 'display:assign',
  DISPLAY_RESCUE_PUBLIC_WINDOW: 'display:rescuePublicWindow',
  DISPLAY_TOGGLE_PUBLIC_WINDOW: 'display:togglePublicWindow',
  DISPLAY_GET_PUBLIC_WINDOW_STATUS: 'display:getPublicWindowStatus',

  // Efectos de Sonido (SFX externos .wav/.mp3/.ogg)
  SFX_SCAN: 'sfx:scan',
  SFX_READ_FILE: 'sfx:readFile',
  SFX_OPEN_FOLDER: 'sfx:openFolder',

  // Eventos Unidireccionales
  EVENT_SCAN_PROGRESS: 'event:library:scanProgress',
  EVENT_QUEUE_UPDATED: 'event:queue:updated',
  EVENT_PLAYER_STATE_CHANGED: 'event:player:stateChanged',
  EVENT_PLAYER_MASTER_SYNC: 'event:player:masterSync',
  EVENT_PUBLIC_SYNC_REQUESTED: 'event:public:syncRequested',
  EVENT_MONITORS_CHANGED: 'event:display:monitorsChanged',
  EVENT_PUBLIC_OVERLAY_CHANGED: 'event:public:overlayChanged',
  EVENT_SFX_UPDATED: 'event:sfx:updated',
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];
