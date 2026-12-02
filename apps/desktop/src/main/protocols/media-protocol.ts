import { protocol } from 'electron';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { MediaRepository } from '@karaoke/database';
import { assertSafePath, PathSecurityError } from '@karaoke/media-indexer';
import { parseByteRange, getMimeType } from '@karaoke/media-engine';
import { resolvePlayableSource } from './transcoder.js';
import { resolveSfxRootDir } from '../ipc/sfx-handlers.js';
import { VolumesStore } from '../storage/volumes-store.js';

const IMAGE_MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
};

const STREAM_PULL_CHUNK_BYTES = 256 * 1024;

/**
 * Registra el controlador de protocolo personalizado 'karaoke-media://'.
 * - Archivos nativos (.mp4 H.264, .mkv, .mp3) y transcodificados cacheados (_v2.mp4): HTTP 206 Partial Content con soporte completo de rangos.
 * - Archivos en proceso de transcodificación (.divx, .avi, .dat, mpeg4): streaming progresivo fMP4 inmediato (<1.5s) sin bloqueo ni timeout.
 * - karaoke-media://background -> imagen de fondo personalizada para la Pantalla Pública.
 */
export function registerMediaProtocol(
  mediaRepo: MediaRepository,
  volumesStore?: VolumesStore,
): void {
  protocol.handle('karaoke-media', async (request) => {
    try {
      const url = new URL(request.url);

      // Servir fondo personalizado de Pantalla Pública si está configurado
      if (url.hostname === 'background' || url.pathname === '/background') {
        const bgPath = volumesStore?.getAll().publicBackgroundPath;
        if (!bgPath || !fs.existsSync(bgPath)) {
          return new Response('Sin fondo personalizado', { status: 404 });
        }
        const ext = path.extname(bgPath).toLowerCase();
        const imgMime = IMAGE_MIME_MAP[ext] || 'image/png';
        const data = await fsp.readFile(bgPath);
        return new Response(new Uint8Array(data), {
          status: 200,
          headers: {
            'Content-Type': imgMime,
            'Cache-Control': 'no-cache',
            'Access-Control-Allow-Origin': '*',
          },
        });
      }

      // Servir archivos de efectos de sonido (SFX) desde carpeta externa sfx/{applause,ovation,laughs}
      if (url.hostname === 'sfx') {
        const segments = url.pathname
          .replace(/^\/+/, '')
          .split('/')
          .filter(Boolean);
        if (segments.length < 2) {
          return new Response('Ruta SFX inválida', { status: 400 });
        }
        const category = segments[0]!.toLowerCase();
        if (category !== 'applause' && category !== 'ovation' && category !== 'laughs') {
          return new Response('Categoría SFX no permitida', { status: 403 });
        }
        const rawFilename = decodeURIComponent(segments.slice(1).join('/'));
        const sfxRoot = resolveSfxRootDir();
        const categoryDir = path.join(sfxRoot, category);
        const candidatePath = path.join(categoryDir, rawFilename);

        let safeSfxPath: string;
        try {
          safeSfxPath = await assertSafePath(categoryDir, candidatePath);
        } catch {
          return new Response('Acceso SFX prohibido', { status: 403 });
        }

        if (!fs.existsSync(safeSfxPath)) {
          return new Response('Archivo SFX no encontrado', { status: 404 });
        }

        const sfxExt = path.extname(safeSfxPath).toLowerCase();
        const sfxMime =
          sfxExt === '.wav'
            ? 'audio/wav'
            : sfxExt === '.ogg'
              ? 'audio/ogg'
              : 'audio/mpeg';
        const sfxBytes = await fsp.readFile(safeSfxPath);

        return new Response(new Uint8Array(sfxBytes), {
          status: 200,
          headers: {
            'Content-Type': sfxMime,
            'Content-Length': String(sfxBytes.byteLength),
            'Cache-Control': 'no-cache',
            'Access-Control-Allow-Origin': '*',
          },
        });
      }

      // Formato esperado: karaoke-media://asset/<assetId>
      let assetId = url.pathname.replace(/^\//, '');
      if (!assetId || assetId === 'asset') {
        assetId = url.hostname;
      }

      if (!assetId || assetId === 'asset') {
        return new Response('Asset ID requerido', { status: 400 });
      }

      const fileDetails = mediaRepo.getAssetFileDetails(assetId);
      if (!fileDetails) {
        return new Response('Archivo multimedia no encontrado en catálogo', { status: 404 });
      }

      const { folderAbsolutePath, absolutePath, asset } = fileDetails;

      let safePath: string;
      try {
        safePath = await assertSafePath(folderAbsolutePath, absolutePath);
      } catch (err) {
        if (err instanceof PathSecurityError) {
          console.error(`[Seguridad de Protocolo] Intento de acceso no autorizado: ${err.message}`);
          return new Response('Acceso prohibido', { status: 403 });
        }
        throw err;
      }

      if (!fs.existsSync(safePath)) {
        return new Response('Archivo no encontrado físicamente en disco', { status: 404 });
      }

      let resolved;
      try {
        resolved = await resolvePlayableSource(
          safePath,
          asset.fingerprint,
          asset.extension,
          asset.videoCodec,
        );
      } catch (transcodeErr) {
        console.error('[Transcoder] Error convirtiendo archivo para reproducción:', transcodeErr);
        return new Response('Error al convertir archivo multimedia para reproducción', {
          status: 500,
        });
      }

      // MODO 1: Streaming progresivo fMP4 en vivo mientras FFmpeg escribe a disco (arranque en ~1.5s para .divx/.avi/.dat no cacheados)
      if (resolved.kind === 'progressive') {
        const { tmpPath, job, mimeType } = resolved;
        job.acquireReader();
        const fh = await fsp.open(tmpPath, 'r');
        let currentPos = 0;
        let closed = false;

        const cleanupReader = async () => {
          if (!closed) {
            closed = true;
            try {
              await fh.close();
            } catch {
              // Ignorar
            }
            job.releaseReader();
          }
        };

        if (request.signal) {
          request.signal.addEventListener(
            'abort',
            () => {
              cleanupReader().catch(() => {});
            },
            { once: true },
          );
        }

        const progressiveStream = new ReadableStream<Uint8Array>({
          async pull(controller) {
            while (!closed) {
              try {
                const st = await fh.stat();
                const available = st.size - currentPos;

                if (available > 0) {
                  const toRead = Math.min(STREAM_PULL_CHUNK_BYTES, available);
                  const buf = Buffer.allocUnsafe(toRead);
                  const { bytesRead } = await fh.read(buf, 0, toRead, currentPos);
                  if (bytesRead > 0) {
                    currentPos += bytesRead;
                    controller.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, bytesRead));
                    return;
                  }
                }

                if (job.done) {
                  await cleanupReader();
                  if (job.error) {
                    try {
                      controller.error(job.error);
                    } catch {
                      // Ignorar
                    }
                  } else {
                    try {
                      controller.close();
                    } catch {
                      // Ignorar
                    }
                  }
                  return;
                }

                await job.waitForDataOrEnd(100);
              } catch (err) {
                await cleanupReader();
                try {
                  controller.error(err);
                } catch {
                  // Ignorar
                }
                return;
              }
            }
          },
          async cancel() {
            await cleanupReader();
          },
        });

        return new Response(progressiveStream, {
          status: 200,
          headers: {
            'Content-Type': mimeType || 'video/mp4',
            'Cache-Control': 'no-cache',
            'Access-Control-Allow-Origin': '*',
          },
        });
      }

      // MODO 2: Archivo completo en disco (.mp4 original o _v2.mp4 cacheado) -> HTTP 206 Partial Content con seek instantáneo
      const playablePath = resolved.path;
      const mimeType = resolved.mimeType || getMimeType(safePath);

      const stat = await fsp.stat(playablePath);
      const fileSize = stat.size;
      const rangeHeader = request.headers.get('Range');

      const byteRange = parseByteRange(rangeHeader, fileSize);
      if (!byteRange) {
        return new Response('Range Not Satisfiable', {
          status: 416,
          headers: {
            'Content-Range': `bytes */${fileSize}`,
          },
        });
      }

      const isPartial =
        rangeHeader !== null && rangeHeader !== undefined && rangeHeader.trim() !== '';

      const fh = await fsp.open(playablePath, 'r');
      let currentPos = byteRange.start;
      const endPos = byteRange.end;
      let handleClosed = false;

      const closeHandle = async () => {
        if (!handleClosed) {
          handleClosed = true;
          try {
            await fh.close();
          } catch {
            // Ignorar error al cerrar descriptor
          }
        }
      };

      if (request.signal) {
        request.signal.addEventListener(
          'abort',
          () => {
            closeHandle().catch(() => {});
          },
          { once: true },
        );
      }

      const webStream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (handleClosed || currentPos > endPos) {
            await closeHandle();
            try {
              controller.close();
            } catch {
              // Ignorar si ya estaba cerrado
            }
            return;
          }

          try {
            const toRead = Math.min(STREAM_PULL_CHUNK_BYTES, endPos - currentPos + 1);
            const buf = Buffer.allocUnsafe(toRead);
            const { bytesRead } = await fh.read(buf, 0, toRead, currentPos);

            if (bytesRead <= 0) {
              await closeHandle();
              controller.close();
              return;
            }

            currentPos += bytesRead;
            controller.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, bytesRead));

            if (currentPos > endPos) {
              await closeHandle();
              controller.close();
            }
          } catch (readErr) {
            await closeHandle();
            try {
              controller.error(readErr);
            } catch {
              // Ignorar si la petición fue abortada
            }
          }
        },
        async cancel() {
          await closeHandle();
        },
      });

      const headers: Record<string, string> = {
        'Content-Type': mimeType,
        'Content-Length': String(byteRange.chunkSize),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-cache',
        'Access-Control-Allow-Origin': '*',
      };

      if (isPartial) {
        headers['Content-Range'] = `bytes ${byteRange.start}-${byteRange.end}/${fileSize}`;
      }

      return new Response(webStream, {
        status: isPartial ? 206 : 200,
        headers,
      });
    } catch (err) {
      console.error('[Error en protocolo karaoke-media]:', err);
      return new Response('Error interno del servidor de medios', { status: 500 });
    }
  });
}
