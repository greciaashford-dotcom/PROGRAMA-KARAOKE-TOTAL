import { app, ipcMain, shell, BrowserWindow } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { IPC_CHANNELS, ok, err, ErrorCode } from '@karaoke/contracts';

export type SfxCategory = 'applause' | 'ovation' | 'laughs';

export interface SfxFileEntry {
  name: string;
  category: SfxCategory;
  url: string;
  sizeBytes: number;
  mtimeMs: number;
}

export interface SfxManifest {
  rootPath: string;
  categories: Record<SfxCategory, SfxFileEntry[]>;
}

const SFX_CATEGORIES: SfxCategory[] = ['applause', 'ovation', 'laughs'];
const ALLOWED_SFX_EXTENSIONS = new Set(['.wav', '.mp3', '.ogg']);

/**
 * Resuelve la carpeta externa editable `sfx/`:
 * - En Producción (.exe empaquetado): prioriza `<carpeta_junto_al_exe>/sfx` (extraFiles) y como respaldo
 *   `<resourcesPath>/sfx` (extraResources), siempre fuera del binario para edición libre por el usuario.
 * - En Desarrollo: `<raíz_del_monorepo>/sfx`.
 * Garantiza siempre la existencia de las 3 subcarpetas (`applause`, `ovation`, `laughs`).
 */
export function resolveSfxRootDir(): string {
  let rootDir: string;

  if (app.isPackaged) {
    const besideExe = path.join(path.dirname(process.execPath), 'sfx');
    const inResources = path.join(process.resourcesPath, 'sfx');
    rootDir = fs.existsSync(besideExe) ? besideExe : inResources;
  } else {
    const appPath = app.getAppPath(); // .../apps/desktop en dev
    const fromAppPath = path.resolve(appPath, '..', '..', 'sfx');
    const fromCwd = path.resolve(process.cwd(), 'sfx');
    rootDir = fs.existsSync(fromAppPath) ? fromAppPath : fromCwd;
  }

  for (const cat of SFX_CATEGORIES) {
    const subDir = path.join(rootDir, cat);
    if (!fs.existsSync(subDir)) {
      try {
        fs.mkdirSync(subDir, { recursive: true });
      } catch {
        // Ignorar si el directorio es de solo lectura
      }
    }
  }

  return rootDir;
}

export function scanSfxDirectory(): SfxManifest {
  const rootPath = resolveSfxRootDir();
  const categories: Record<SfxCategory, SfxFileEntry[]> = {
    applause: [],
    ovation: [],
    laughs: [],
  };

  for (const category of SFX_CATEGORIES) {
    const subDir = path.join(rootPath, category);
    if (!fs.existsSync(subDir)) continue;

    try {
      const entries = fs.readdirSync(subDir, { withFileTypes: true });
      const files: SfxFileEntry[] = [];

      for (const entry of entries) {
        if (!entry.isFile() || entry.name.startsWith('.')) continue;
        if (entry.name.toLowerCase().endsWith('.norm.tmp.wav')) continue;

        const ext = path.extname(entry.name).toLowerCase();
        if (!ALLOWED_SFX_EXTENSIONS.has(ext)) continue;

        const fullPath = path.join(subDir, entry.name);
        const stat = fs.statSync(fullPath);
        if (stat.size <= 44) continue;

        const mtimeMs = Math.round(stat.mtimeMs);
        const encodedName = encodeURIComponent(entry.name);
        files.push({
          name: entry.name,
          category,
          url: `karaoke-media://sfx/${category}/${encodedName}?v=${mtimeMs}`,
          sizeBytes: stat.size,
          mtimeMs,
        });
      }

      // Ordenar dando prioridad a archivos .wav primero y luego alfabéticamente
      files.sort((a, b) => {
        const aWav = a.name.toLowerCase().endsWith('.wav') ? 0 : 1;
        const bWav = b.name.toLowerCase().endsWith('.wav') ? 0 : 1;
        if (aWav !== bWav) return aWav - bWav;
        return a.name.localeCompare(b.name, 'es');
      });

      categories[category] = files;
    } catch (error) {
      console.error(`[SFX] Error leyendo subcarpeta ${subDir}:`, error);
    }
  }

  return { rootPath, categories };
}

let sfxWatchers: fs.FSWatcher[] = [];

export function closeSfxWatcher(): void {
  for (const w of sfxWatchers) {
    try {
      w.close();
    } catch {
      // Ignorar
    }
  }
  sfxWatchers = [];
}

export function registerSfxHandlers(getAllWindows: () => BrowserWindow[]): void {
  const broadcastSfxUpdated = () => {
    try {
      const manifest = scanSfxDirectory();
      for (const win of getAllWindows()) {
        if (win && !win.isDestroyed()) {
          win.webContents.send(IPC_CHANNELS.EVENT_SFX_UPDATED, manifest);
        }
      }
    } catch (error) {
      console.error('[SFX] Error notificando cambios en carpeta sfx:', error);
    }
  };

  ipcMain.handle(IPC_CHANNELS.SFX_SCAN, async () => {
    try {
      const manifest = scanSfxDirectory();
      return ok(manifest);
    } catch (error) {
      console.error('[SFX] Error escaneando carpeta sfx:', error);
      return err(ErrorCode.INTERNAL_ERROR, 'No se pudo escanear la carpeta local de efectos sfx/.');
    }
  });

  ipcMain.handle(IPC_CHANNELS.SFX_OPEN_FOLDER, async () => {
    try {
      const rootPath = resolveSfxRootDir();
      await shell.openPath(rootPath);
      return ok({ path: rootPath });
    } catch (error) {
      console.error('[SFX] Error abriendo carpeta sfx en Explorador:', error);
      return err(ErrorCode.INTERNAL_ERROR, 'No se pudo abrir la carpeta sfx/ en el Explorador.');
    }
  });

  // Vigilar en caliente cualquier adición, reemplazo o borrado de archivos .wav/.mp3/.ogg en sfx/
  closeSfxWatcher();
  const rootDir = resolveSfxRootDir();
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  const scheduleBroadcast = (filename: string | null) => {
    if (filename) {
      const ext = path.extname(filename).toLowerCase();
      if (ext && !ALLOWED_SFX_EXTENSIONS.has(ext)) return;
      if (filename.toLowerCase().endsWith('.norm.tmp.wav')) return;
    }
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      broadcastSfxUpdated();
    }, 350);
  };

  for (const cat of SFX_CATEGORIES) {
    const subDir = path.join(rootDir, cat);
    if (!fs.existsSync(subDir)) continue;
    try {
      const watcher = fs.watch(subDir, (_eventType, filename) => {
        scheduleBroadcast(filename);
      });
      sfxWatchers.push(watcher);
    } catch (errWatch) {
      console.warn(`[SFX] No se pudo activar vigilancia en ${subDir}:`, errWatch);
    }
  }
}
