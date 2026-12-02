import { app, BrowserWindow } from 'electron';
import * as path from 'node:path';
import {
  createDatabaseConnection,
  runMigrations,
  SettingsRepository,
  SessionRepository,
  MediaRepository,
  SingerRepository,
  QueueRepository,
  PlaybackRepository,
  KaraokeDatabase,
} from '@karaoke/database';
import { MediaFolderWatcher } from '@karaoke/media-indexer';
import { Database as DatabaseInstance } from 'better-sqlite3';
import { registerAllIpcHandlers } from './ipc/index.js';
import { syncFolderIncremental } from './ipc/library-handlers.js';
import { closeSfxWatcher } from './ipc/sfx-handlers.js';
import { registerMediaProtocol } from './protocols/media-protocol.js';
import { VolumesStore } from './storage/volumes-store.js';
import { createOperatorWindow } from './windows/operator-window.js';
import { setupSecurity } from './security.js';
import { IPC_CHANNELS } from '@karaoke/contracts';

export class AppLifecycle {
  private static instance: AppLifecycle;
  private db: KaraokeDatabase | null = null;
  private sqlite: DatabaseInstance | null = null;
  private operatorWindow: BrowserWindow | null = null;
  private publicWindow: BrowserWindow | null = null;
  private watcher: MediaFolderWatcher = new MediaFolderWatcher();

  public static getInstance(): AppLifecycle {
    if (!AppLifecycle.instance) {
      AppLifecycle.instance = new AppLifecycle();
    }
    return AppLifecycle.instance;
  }

  public async bootstrap(): Promise<void> {
    const gotTheLock = app.requestSingleInstanceLock();
    if (!gotTheLock) {
      console.warn('Ya existe otra instancia en ejecución. Cerrando esta instancia.');
      app.quit();
      return;
    }

    app.on('second-instance', () => {
      if (this.operatorWindow) {
        if (this.operatorWindow.isMinimized()) this.operatorWindow.restore();
        this.operatorWindow.focus();
      }
    });

    setupSecurity();
    this.initDatabase();

    this.operatorWindow = createOperatorWindow();

    this.operatorWindow.on('closed', () => {
      this.operatorWindow = null;
    });

    app.on('window-all-closed', () => {
      this.cleanup();
      if (process.platform !== 'darwin') {
        app.quit();
      }
    });
  }

  private initDatabase(): void {
    const userDataPath = app.getPath('userData');
    const dbPath = path.join(userDataPath, 'karaoke_total.sqlite');
    const backupDir = path.join(userDataPath, 'backups');

    console.log(`[Base de Datos] Conectando a SQLite en: ${dbPath}`);

    const conn = createDatabaseConnection({ filename: dbPath });
    this.sqlite = conn.sqlite;
    this.db = conn.db;

    try {
      const integrity = this.sqlite.pragma('quick_check', { simple: true });
      console.log(`[Base de Datos] Verificación de integridad (quick_check): ${integrity}`);
    } catch (integrityErr) {
      console.error('[Base de Datos] Advertencia en verificación quick_check:', integrityErr);
    }

    const migrationResult = runMigrations(this.sqlite, { dbPath, backupDir });
    console.log(
      `[Base de Datos] Migraciones aplicadas: ${migrationResult.applied.length > 0 ? migrationResult.applied.join(', ') : 'Ninguna nueva'}`,
    );

    const settingsRepo = new SettingsRepository(this.db);
    const sessionRepo = new SessionRepository(this.db);
    const mediaRepo = new MediaRepository(this.db);
    const singerRepo = new SingerRepository(this.db);
    const queueRepo = new QueueRepository(this.db);
    const playbackRepo = new PlaybackRepository(this.db);
    const volumesStore = new VolumesStore(userDataPath);

    // Reconciliar activos que pudieron quedar marcados erróneamente por portadas incrustadas o .dat/.avi
    const healedCount = mediaRepo.healFalseIncompatibleAssets();
    if (healedCount > 0) {
      console.log(`[Recuperación] Se reconciliaron ${healedCount} archivos multimedia a estado AVAILABLE.`);
    }

    // Registrar protocolo seguro 'karaoke-media://' (con soporte .dat/.avi/.cdg y fondo personalizado)
    registerMediaProtocol(mediaRepo, volumesStore);

    // Al abrir el programa debe iniciar limpio (sin sesión abierta heredada ni reproducción previa)
    const closedSessions = sessionRepo.closeAllActiveSessions();
    if (closedSessions > 0) {
      console.log(`[Inicio Limpio] Se cerraron ${closedSessions} sesión(es) anterior(es) para iniciar con cola limpia.`);
    }

    // Restablecer estado del reproductor a IDLE limpio
    playbackRepo.resetPlaybackState();
    playbackRepo.updatePlaybackState({ sessionId: null });

    // Reconstruir watchers y ejecutar sincronización incremental rápida de carpetas habilitadas (detecta nuevos .divx, .mp4, .dat, etc.)
    const startupScanMap = new Map<string, AbortController>();
    const sendStartupProgress = (progress: unknown) => {
      if (this.operatorWindow && !this.operatorWindow.isDestroyed()) {
        this.operatorWindow.webContents.send(IPC_CHANNELS.EVENT_SCAN_PROGRESS, progress);
      }
    };

    const folders = mediaRepo.listFolders();
    for (const folder of folders) {
      if (folder.enabled) {
        const fullFolder = mediaRepo.getFolderById(folder.id);
        if (fullFolder?.absolutePath) {
          this.watcher.watchFolder(folder.id, fullFolder.absolutePath, (event) => {
            if (!startupScanMap.has(event.folderId)) {
              syncFolderIncremental(mediaRepo, event.folderId, sendStartupProgress, startupScanMap);
            }
          });
        }
      }
    }

    // Lanzar escaneo incremental automático apenas cargue la interfaz para incorporar archivos nuevos (ej. .divx) sin reescanear los ya existentes
    setTimeout(() => {
      for (const folder of mediaRepo.listFolders()) {
        if (folder.enabled) {
          syncFolderIncremental(mediaRepo, folder.id, sendStartupProgress, startupScanMap);
        }
      }
    }, 1200);

    registerAllIpcHandlers({
      settingsRepo,
      sessionRepo,
      mediaRepo,
      singerRepo,
      queueRepo,
      playbackRepo,
      volumesStore,
      watcher: this.watcher,
      getOperatorWindow: () => this.operatorWindow,
      getPublicWindow: () => this.publicWindow,
      setPublicWindow: (win) => {
        this.publicWindow = win;
      },
      getAllWindows: () =>
        [this.operatorWindow, this.publicWindow].filter(
          (w): w is BrowserWindow => w !== null && !w.isDestroyed(),
        ),
    });
  }

  public cleanup(): void {
    this.watcher.closeAll();
    closeSfxWatcher();

    if (this.publicWindow && !this.publicWindow.isDestroyed()) {
      try {
        this.publicWindow.close();
      } catch {
        // Ignorar si ya estaba cerrada
      }
      this.publicWindow = null;
    }

    if (this.sqlite) {
      try {
        console.log('[Base de Datos] Cerrando conexión SQLite de forma segura.');
        this.sqlite.close();
      } catch (err) {
        console.error('Error al cerrar base de datos:', err);
      } finally {
        this.sqlite = null;
        this.db = null;
      }
    }
  }
}
