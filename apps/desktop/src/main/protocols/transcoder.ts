import { app } from 'electron';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const TRANSCODE_EXTENSIONS = new Set(['.dat', '.avi', '.divx', '.mpg', '.mpeg', '.cdg']);
const TRANSCODE_VIDEO_CODECS = new Set([
  'mpeg4',
  'mpeg1video',
  'mpeg2video',
  'msmpeg4',
  'msmpeg4v2',
  'msmpeg4v3',
  'msvideo1',
  'cdgraphics',
  'divx',
  'xvid',
  'wmv1',
  'wmv2',
  'wmv3',
]);

const TRANSCODE_CACHE_VERSION = 'v2';
const INITIAL_READY_BYTES = 128 * 1024; // 128 KB (~1.5s) para arranque instantáneo fMP4
let legacyCachePurged = false;

export interface ProgressiveTranscodeJob {
  tmpPath: string;
  targetMp4: string;
  done: boolean;
  error: Error | null;
  acquireReader: () => void;
  releaseReader: () => void;
  waitForDataOrEnd: (timeoutMs?: number) => Promise<void>;
  completionPromise: Promise<string>;
}

export type PlayableSourceResult =
  | { kind: 'file'; path: string; mimeType: string }
  | { kind: 'progressive'; tmpPath: string; job: ProgressiveTranscodeJob; mimeType: string };

const activeJobs = new Map<string, ProgressiveTranscodeJob>();

function purgeLegacyCacheFiles(cacheDir: string): void {
  if (legacyCachePurged) return;
  legacyCachePurged = true;
  try {
    if (!fs.existsSync(cacheDir)) return;
    const entries = fs.readdirSync(cacheDir);
    for (const name of entries) {
      const isCurrentCache = name.endsWith(`_${TRANSCODE_CACHE_VERSION}.mp4`);
      if (name.endsWith('.mp4') && !isCurrentCache) {
        try {
          fs.unlinkSync(path.join(cacheDir, name));
        } catch {
          // Ignorar si algún archivo temporal sigue abierto
        }
      }
    }
  } catch {
    // Ignorar error de lectura de directorio
  }
}

function resolveFfmpegPath(): string {
  try {
    const ffmpegStatic: unknown = require('ffmpeg-static');
    if (typeof ffmpegStatic === 'string' && ffmpegStatic.trim()) {
      return ffmpegStatic.replace('app.asar', 'app.asar.unpacked');
    }
  } catch {
    // Fallback al ffmpeg del sistema si no está ffmpeg-static
  }
  return 'ffmpeg';
}

export function needsTranscoding(extension: string, videoCodec?: string | null): boolean {
  const ext = (extension || '').toLowerCase();
  if (TRANSCODE_EXTENSIONS.has(ext)) return true;
  if (videoCodec && TRANSCODE_VIDEO_CODECS.has(videoCodec.toLowerCase())) return true;
  return false;
}

function getCachePaths(fingerprint: string): { cacheDir: string; safeFp: string; targetMp4: string } {
  const cacheDir = path.join(app.getPath('userData'), 'transcode-cache');
  if (!fs.existsSync(cacheDir)) {
    fs.mkdirSync(cacheDir, { recursive: true });
  }
  purgeLegacyCacheFiles(cacheDir);
  const safeFp = (fingerprint || 'track').replace(/[^a-zA-Z0-9_-]/g, '');
  const targetMp4 = path.join(cacheDir, `${safeFp}_${TRANSCODE_CACHE_VERSION}.mp4`);
  return { cacheDir, safeFp, targetMp4 };
}

function isValidCachedMp4(filePath: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  try {
    const stat = fs.statSync(filePath);
    return stat.size > 4096;
  } catch {
    return false;
  }
}

function startOrGetTranscodeJob(
  safePath: string,
  safeFp: string,
  targetMp4: string,
  extension: string,
): ProgressiveTranscodeJob {
  const existing = activeJobs.get(safeFp);
  if (existing) return existing;

  const tmpPath = `${targetMp4}.stream.tmp.mp4`;
  cleanupTmp(tmpPath);

  let readers = 0;
  const waiters = new Set<() => void>();

  const notifyWaiters = () => {
    for (const w of waiters) {
      w();
    }
    waiters.clear();
  };

  const tryCleanupTmp = () => {
    if (job.done && readers <= 0) {
      cleanupTmp(tmpPath);
    }
  };

  const job: ProgressiveTranscodeJob = {
    tmpPath,
    targetMp4,
    done: false,
    error: null,
    acquireReader() {
      readers += 1;
    },
    releaseReader() {
      readers = Math.max(0, readers - 1);
      tryCleanupTmp();
    },
    waitForDataOrEnd(timeoutMs = 120) {
      if (job.done) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          waiters.delete(onWake);
          resolve();
        }, timeoutMs);
        const onWake = () => {
          clearTimeout(timer);
          resolve();
        };
        waiters.add(onWake);
      });
    },
    completionPromise: Promise.resolve(targetMp4),
  };

  job.completionPromise = runFfmpegProgressiveTranscode(
    safePath,
    tmpPath,
    targetMp4,
    extension.toLowerCase(),
  )
    .then((finalPath) => {
      job.done = true;
      notifyWaiters();
      tryCleanupTmp();
      return finalPath;
    })
    .catch((err) => {
      job.error = err instanceof Error ? err : new Error(String(err));
      job.done = true;
      notifyWaiters();
      tryCleanupTmp();
      throw job.error;
    })
    .finally(() => {
      activeJobs.delete(safeFp);
    });

  // Evitar unhandledRejection cuando se precalienta en segundo plano
  job.completionPromise.catch(() => {});

  activeJobs.set(safeFp, job);
  return job;
}

/**
 * Resuelve de inmediato el archivo reproducible:
 * - Si no requiere transcodificación (.mp4 H.264/HEVC) o ya existe en caché (_v2.mp4), devuelve kind: 'file' al instante.
 * - Si requiere transcodificación (.divx, .avi, .dat, .mpg, mpeg4) y aún no está en caché, arranca fMP4 progresivo
 *   y devuelve kind: 'progressive' apenas están listos los primeros 128 KB (~1.5s), mientras guarda el _v2.mp4 completo en caché.
 */
export async function resolvePlayableSource(
  safePath: string,
  fingerprint: string,
  extension: string,
  videoCodec?: string | null,
): Promise<PlayableSourceResult> {
  if (!needsTranscoding(extension, videoCodec)) {
    return { kind: 'file', path: safePath, mimeType: '' };
  }

  const { safeFp, targetMp4 } = getCachePaths(fingerprint);

  if (isValidCachedMp4(targetMp4)) {
    return { kind: 'file', path: targetMp4, mimeType: 'video/mp4' };
  }

  const job = startOrGetTranscodeJob(safePath, safeFp, targetMp4, extension);

  // Esperar únicamente a que los primeros 128 KB del fMP4 estén en disco (~1.5s) para iniciar reproducción al instante
  while (!job.done) {
    try {
      if (fs.existsSync(job.tmpPath)) {
        const st = fs.statSync(job.tmpPath);
        if (st.size >= INITIAL_READY_BYTES) {
          break;
        }
      }
    } catch {
      // Continuar esperando
    }
    await job.waitForDataOrEnd(80);
  }

  if (job.error) {
    throw job.error;
  }

  if (job.done && isValidCachedMp4(targetMp4)) {
    return { kind: 'file', path: targetMp4, mimeType: 'video/mp4' };
  }

  return { kind: 'progressive', tmpPath: job.tmpPath, job, mimeType: 'video/mp4' };
}

/**
 * Precalienta en segundo plano un archivo que requiera transcodificación (ej. al añadirlo a la Cola),
 * para que esté 100% cacheado antes de que termine la cuenta regresiva.
 */
export function prewarmPlayableFile(
  safePath: string,
  fingerprint: string,
  extension: string,
  videoCodec?: string | null,
): void {
  if (!needsTranscoding(extension, videoCodec)) return;
  if (!fs.existsSync(safePath)) return;
  const { safeFp, targetMp4 } = getCachePaths(fingerprint);
  if (isValidCachedMp4(targetMp4)) return;
  startOrGetTranscodeJob(safePath, safeFp, targetMp4, extension);
}

/**
 * Compatibilidad directa cuando se requiere esperar el archivo completo en disco.
 */
export async function ensurePlayableFile(
  safePath: string,
  fingerprint: string,
  extension: string,
  videoCodec?: string | null,
): Promise<{ path: string; mimeType: string }> {
  if (!needsTranscoding(extension, videoCodec)) {
    return { path: safePath, mimeType: '' };
  }
  const { safeFp, targetMp4 } = getCachePaths(fingerprint);
  if (isValidCachedMp4(targetMp4)) {
    return { path: targetMp4, mimeType: 'video/mp4' };
  }
  const job = startOrGetTranscodeJob(safePath, safeFp, targetMp4, extension);
  const finalPath = await job.completionPromise;
  return { path: finalPath, mimeType: 'video/mp4' };
}

function findSiblingAudioForCdg(cdgPath: string): string | null {
  const dir = path.dirname(cdgPath);
  const base = path.basename(cdgPath, path.extname(cdgPath));
  const candidates = ['.mp3', '.MP3', '.wav', '.WAV', '.ogg', '.m4a'];
  for (const ext of candidates) {
    const candidate = path.join(dir, `${base}${ext}`);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function runFfmpegProgressiveTranscode(
  inputPath: string,
  tmpOutput: string,
  outputMp4: string,
  ext: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const ffmpegBin = resolveFfmpegPath();

    const args: string[] = ['-y', '-hide_banner', '-loglevel', 'error'];

    if (ext === '.cdg') {
      const siblingAudio = findSiblingAudioForCdg(inputPath);
      args.push('-i', inputPath);
      if (siblingAudio) {
        args.push('-i', siblingAudio);
      }
      args.push(
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '18',
        '-threads',
        '2',
        '-g',
        '50',
        '-pix_fmt',
        'yuv420p',
      );
      if (siblingAudio) {
        args.push('-c:a', 'aac', '-b:a', '192k', '-shortest');
      }
      args.push(
        '-f',
        'mp4',
        '-movflags',
        'frag_keyframe+empty_moov+default_base_moof',
        tmpOutput,
      );
    } else {
      // .dat (VCD/MPEG-1), .avi, .divx, .mpg, .mpeg y mpeg4 (con yadif=0:-1:1, veryfast, crf 18 y fMP4 progresivo)
      args.push(
        '-fflags',
        '+genpts+discardcorrupt',
        '-i',
        inputPath,
        '-map',
        '0:v:0?',
        '-map',
        '0:a:0?',
        '-vf',
        'yadif=0:-1:1',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '18',
        '-threads',
        '2',
        '-g',
        '50',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-ac',
        '2',
        '-f',
        'mp4',
        '-movflags',
        'frag_keyframe+empty_moov+default_base_moof',
        tmpOutput,
      );
    }

    const child = spawn(ffmpegBin, args, { windowsHide: true });
    let stderr = '';

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    child.on('error', (err) => {
      reject(new Error(`No se pudo iniciar FFmpeg para reproducir ${ext}: ${err.message}`));
    });

    child.on('close', (code) => {
      if (code === 0 && fs.existsSync(tmpOutput)) {
        const fastTmp = `${outputMp4}.fast.tmp.mp4`;
        cleanupTmp(fastTmp);
        const remux = spawn(
          ffmpegBin,
          ['-y', '-hide_banner', '-loglevel', 'error', '-i', tmpOutput, '-c', 'copy', '-movflags', '+faststart', fastTmp],
          { windowsHide: true },
        );

        const fallbackCopy = () => {
          cleanupTmp(fastTmp);
          try {
            // copyFileSync es 100% seguro en Windows aunque tmpOutput esté abierto en lectura por <video>
            fs.copyFileSync(tmpOutput, outputMp4);
            resolve(outputMp4);
          } catch (copyErr) {
            reject(copyErr);
          }
        };

        remux.on('error', fallbackCopy);
        remux.on('close', (remuxCode) => {
          if (remuxCode === 0 && isValidCachedMp4(fastTmp)) {
            try {
              fs.copyFileSync(fastTmp, outputMp4);
              cleanupTmp(fastTmp);
              resolve(outputMp4);
              return;
            } catch {
              // Fallback a tmpOutput si no se pudo copiar fastTmp
            }
          }
          fallbackCopy();
        });
      } else {
        reject(new Error(`FFmpeg falló al convertir el archivo (${code}): ${stderr.trim()}`));
      }
    });
  });
}

function cleanupTmp(file: string): void {
  try {
    if (fs.existsSync(file)) fs.unlinkSync(file);
  } catch {
    // Ignorar si algún lector aún no cerró el descriptor
  }
}
