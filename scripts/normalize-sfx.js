#!/usr/bin/env node
/**
 * Script offline de normalización profesional de efectos de sonido (SFX) para Katakana Karaoke.
 * Procesa recursivamente todos los archivos .wav dentro de sfx/ (applause, ovation, laughs):
 *   1) Elimina silencios muertos al inicio (silenceremove) para garantizar latencia 0 ms al disparar.
 *   2) Normaliza sonoridad integrada a -14 LUFS con pico verdadero máximo de -2 dBTP (loudnorm).
 *   3) Exporta manteniendo formato WAV sin compresión (pcm_s16le, 44100 Hz, estéreo)
 *      reemplazando el archivo original de forma atómica y segura mediante archivo temporal.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const sfxRoot = path.join(repoRoot, 'sfx');

function resolveFfmpegBinary() {
  const candidates = [
    path.join(repoRoot, 'apps', 'desktop', 'package.json'),
    path.join(repoRoot, 'package.json'),
  ];

  for (const pkgJson of candidates) {
    if (!fs.existsSync(pkgJson)) continue;
    try {
      const req = createRequire(pkgJson);
      const bin = req('ffmpeg-static');
      if (typeof bin === 'string' && fs.existsSync(bin)) {
        return bin;
      }
    } catch {
      // Probar siguiente candidato
    }
  }
  return 'ffmpeg';
}

function collectWavFiles(dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectWavFiles(fullPath, acc);
    } else if (
      entry.isFile() &&
      entry.name.toLowerCase().endsWith('.wav') &&
      !entry.name.toLowerCase().endsWith('.norm.tmp.wav')
    ) {
      acc.push(fullPath);
    }
  }
  return acc;
}

function normalizeSingleWav(ffmpegBin, wavPath) {
  return new Promise((resolve, reject) => {
    const tmpPath = `${wavPath}.norm.tmp.wav`;
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // Ignorar
      }
    }

    // 1. Eliminar silencio inicial por debajo de -50dB
    // 2. Normalizar sonoridad a -14 LUFS con pico máximo -2 dBTP
    // 3. Formato WAV sin compresión: pcm_s16le, 44100 Hz, 2 canales (estéreo)
    const audioFilter =
      'silenceremove=start_periods=1:start_duration=0.015:start_threshold=-50dB,' +
      'loudnorm=I=-14:TP=-2:LRA=11';

    const args = [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      wavPath,
      '-af',
      audioFilter,
      '-c:a',
      'pcm_s16le',
      '-ar',
      '44100',
      '-ac',
      '2',
      tmpPath,
    ];

    const child = spawn(ffmpegBin, args, { windowsHide: true });
    let stderr = '';

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    child.on('error', (err) => {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Ignorar
      }
      reject(new Error(`No se pudo ejecutar FFmpeg (${ffmpegBin}): ${err.message}`));
    });

    child.on('close', (code) => {
      if (code === 0 && fs.existsSync(tmpPath)) {
        const stat = fs.statSync(tmpPath);
        if (stat.size > 44) {
          fs.copyFileSync(tmpPath, wavPath);
          fs.unlinkSync(tmpPath);
          resolve(stat.size);
          return;
        }
      }
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Ignorar
      }
      reject(
        new Error(
          `FFmpeg devolvió código ${code} en "${path.basename(wavPath)}": ${stderr.trim()}`,
        ),
      );
    });
  });
}

async function main() {
  const subfolders = ['applause', 'ovation', 'laughs'];
  for (const sub of subfolders) {
    const dir = path.join(sfxRoot, sub);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const ffmpegBin = resolveFfmpegBinary();
  console.log(`[SFX Normalizer] Usando FFmpeg: ${ffmpegBin}`);
  console.log(`[SFX Normalizer] Escaneando carpeta: ${sfxRoot}`);

  const wavFiles = collectWavFiles(sfxRoot);
  if (wavFiles.length === 0) {
    console.log(
      '[SFX Normalizer] No se encontraron archivos .wav en sfx/{applause,ovation,laughs}.',
    );
    return;
  }

  console.log(`[SFX Normalizer] Procesando ${wavFiles.length} archivo(s) .wav...`);
  let okCount = 0;
  let failCount = 0;

  for (const file of wavFiles) {
    const rel = path.relative(sfxRoot, file);
    try {
      const finalBytes = await normalizeSingleWav(ffmpegBin, file);
      okCount += 1;
      console.log(
        `  [OK] ${rel} -> ${(finalBytes / 1024).toFixed(1)} KB (WAV pcm_s16le, 44.1 kHz, Estéreo, -14 LUFS / -2 dBTP)`,
      );
    } catch (err) {
      failCount += 1;
      console.error(`  [ERROR] ${rel}:`, err instanceof Error ? err.message : err);
    }
  }

  console.log(
    `[SFX Normalizer] Completado: ${okCount} normalizado(s), ${failCount} con error.`,
  );
  if (failCount > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('[SFX Normalizer] Error fatal:', err);
  process.exit(1);
});
