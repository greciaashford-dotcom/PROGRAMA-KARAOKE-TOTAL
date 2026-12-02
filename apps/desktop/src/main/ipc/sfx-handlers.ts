import { app, ipcMain, shell, BrowserWindow } from 'electron';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { IPC_CHANNELS, ok, err, ErrorCode } from '@karaoke/contracts';
import { assertSafePath } from '@karaoke/media-indexer';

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

function resolveFfmpegPath(): string {
  try {
    const ffmpegStatic: unknown = require('ffmpeg-static');
    if (typeof ffmpegStatic === 'string' && ffmpegStatic.trim()) {
      return ffmpegStatic.replace('app.asar', 'app.asar.unpacked');
    }
  } catch {
    // Fallback al ffmpeg del sistema
  }
  return 'ffmpeg';
}

function convertAudioToPcm16WavBuffer(inputPath: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const ffmpegBin = resolveFfmpegPath();
    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      inputPath,
      '-c:a',
      'pcm_s16le',
      '-ar',
      '44100',
      '-ac',
      '2',
      '-f',
      'wav',
      'pipe:1',
    ];
    const child = spawn(ffmpegBin, args, { windowsHide: true });
    const chunks: Buffer[] = [];
    let stderr = '';

    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0 && chunks.length > 0) {
        resolve(Buffer.concat(chunks));
      } else {
        reject(new Error(`FFmpeg SFX decode falló (${code}): ${stderr.trim()}`));
      }
    });
  });
}

/**
 * Resuelve la carpeta externa editable `sfx/`:
 * - En Producción (.exe):
 *   1) Si se ejecuta desde `<proyecto>/release/win-unpacked/Karaoke Total.exe` y existe `<proyecto>/sfx`
 *      (ej. `D:\PROGRAMA KARAOKE\sfx`), usa directamente `<proyecto>/sfx` para que cualquier cambio del usuario
 *      en la raíz del proyecto suene de inmediato sin duplicidades.
 *   2) En instalaciones independientes, usa `<carpeta_junto_al_exe>/sfx` (extraFiles) o `<resourcesPath>/sfx` (extraResources).
 * - En Desarrollo: `<raíz_del_monorepo>/sfx`.
 */
export function resolveSfxRootDir(): string {
  let rootDir: string;

  if (app.isPackaged) {
    const exeDir = path.dirname(process.execPath);
    const parentProjectSfx = path.resolve(exeDir, '..', '..', 'sfx');
    const parentPkgJson = path.resolve(exeDir, '..', '..', 'package.json');
    const besideExe = path.join(exeDir, 'sfx');
    const inResources = path.join(process.resourcesPath, 'sfx');

    if (fs.existsSync(parentPkgJson) && fs.existsSync(parentProjectSfx)) {
      rootDir = parentProjectSfx;
    } else if (fs.existsSync(besideExe)) {
      rootDir = besideExe;
    } else {
      rootDir = inResources;
    }
  } else {
    const appPath = app.getAppPath();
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
          url: `karaoke-media://sfx/${category}/${encodedName}?v=${mtimeMs}&s=${stat.size}`,
          sizeBytes: stat.size,
          mtimeMs,
        });
      }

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

  // Lectura binaria directa desde el disco duro (cero caché de URL, soporte total de tildes/espacios y conversión automática de WAV 24/32-bit si hace falta)
  ipcMain.handle(
    IPC_CHANNELS.SFX_READ_FILE,
    async (
      _event,
      payload: { category: SfxCategory; name: string; transcodeToWav16?: boolean },
    ) => {
      try {
        if (
          !payload ||
          (payload.category !== 'applause' &&
            payload.category !== 'ovation' &&
            payload.category !== 'laughs') ||
          !payload.name
        ) {
          return err(ErrorCode.VALIDATION_ERROR, 'Parámetros de archivo SFX inválidos.');
        }

        const rootPath = resolveSfxRootDir();
        const subDir = path.join(rootPath, payload.category);
        const candidatePath = path.join(subDir, payload.name);
        const safePath = await assertSafePath(subDir, candidatePath);

        if (!fs.existsSync(safePath)) {
          return err(ErrorCode.NOT_FOUND, `Archivo SFX no encontrado: ${payload.name}`);
        }

        if (payload.transcodeToWav16) {
          const pcm16Buf = await convertAudioToPcm16WavBuffer(safePath);
          return ok(new Uint8Array(pcm16Buf));
        }

        const rawBytes = await fsp.readFile(safePath);
        return ok(new Uint8Array(rawBytes));
      } catch (error) {
        console.error('[SFX] Error leyendo archivo SFX desde disco:', error);
        return err(ErrorCode.INTERNAL_ERROR, 'No se pudo leer el archivo de efecto desde disco.');
      }
    },
  );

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
