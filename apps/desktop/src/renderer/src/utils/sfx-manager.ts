import type { SfxCategory, SfxFileEntryDTO, SfxManifestDTO } from '../../../preload/types.js';
import { audioMixerEngine } from './audio-mixer-engine.js';

interface PreloadedSfxBuffer {
  name: string;
  cacheKey: string;
  buffer: AudioBuffer;
}

interface ActiveSfxVoice {
  id: number;
  category: SfxCategory;
  source: AudioBufferSourceNode;
  gainNode: GainNode;
  fadingOut: boolean;
  onComplete?: () => void;
}

export interface SfxCountsSnapshot {
  rootPath: string;
  applause: number;
  ovation: number;
  laughs: number;
}

function toExactArrayBuffer(u8: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(u8.byteLength);
  new Uint8Array(copy).set(u8);
  return copy;
}

/**
 * SfxManager — Motor profesional 100% basado en los archivos reales del usuario en `sfx/{applause,ovation,laughs}`:
 * - Lee los bytes directamente desde el disco vía IPC (`readSfxFile`) sin caché de navegador ni errores con tildes/espacios.
 * - Soporta WAV 16-bit, 24-bit, 32-bit, MP3 y OGG (con reconversión transparente a PCM 16-bit en memoria si un encabezado WAV exótico no es aceptado por Chromium).
 * - Precarga todos los audios como `AudioBuffer` en memoria RAM al iniciar (latencia 0 ms).
 * - Recarga automática en caliente cuando cambian los archivos en disco + selección aleatoria sin repetir dos veces seguidas.
 * - Cero sonidos sintéticos antiguos: reproduce exclusivamente tus archivos reales de la carpeta `sfx/`.
 */
class SfxManager {
  private decodedByKey = new Map<string, AudioBuffer>();
  private bank: Record<SfxCategory, PreloadedSfxBuffer[]> = {
    applause: [],
    ovation: [],
    laughs: [],
  };
  private lastPlayedName: Record<SfxCategory, string | null> = {
    applause: null,
    ovation: null,
    laughs: null,
  };
  private activeVoices = new Set<ActiveSfxVoice>();
  private nextVoiceId = 1;

  private sfxVolumePercent = 80;
  private masterVolumePercent = 100;
  private masterMuted = false;
  private rootPath = '';
  private initialized = false;
  private loadingPromise: Promise<SfxCountsSnapshot> | null = null;
  private unsubSfxUpdated: (() => void) | null = null;
  private listeners = new Set<(counts: SfxCountsSnapshot) => void>();

  public async init(): Promise<SfxCountsSnapshot> {
    if (!this.initialized && window.karaokeAPI?.onSfxUpdated) {
      this.initialized = true;
      this.unsubSfxUpdated = window.karaokeAPI.onSfxUpdated((manifest) => {
        this.loadManifest(manifest).catch((err) => {
          console.warn('[SfxManager] Error recargando manifiesto SFX:', err);
        });
      });
    }
    return this.reloadFromDisk();
  }

  public dispose(): void {
    this.stopAll(0);
    if (this.unsubSfxUpdated) {
      this.unsubSfxUpdated();
      this.unsubSfxUpdated = null;
    }
    this.initialized = false;
  }

  public subscribe(listener: (counts: SfxCountsSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getCounts());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getCounts(): SfxCountsSnapshot {
    return {
      rootPath: this.rootPath,
      applause: this.bank.applause.length,
      ovation: this.bank.ovation.length,
      laughs: this.bank.laughs.length,
    };
  }

  private notifyListeners(): void {
    const snap = this.getCounts();
    for (const fn of this.listeners) {
      fn(snap);
    }
  }

  public async reloadFromDisk(forceClearCache = false): Promise<SfxCountsSnapshot> {
    if (forceClearCache) {
      this.decodedByKey.clear();
    }
    if (!window.karaokeAPI?.scanSfx) {
      return this.getCounts();
    }

    const runLoad = async () => {
      const res = await window.karaokeAPI.scanSfx();
      if (res.success && res.data) {
        await this.loadManifest(res.data);
      }
      return this.getCounts();
    };

    this.loadingPromise = runLoad().finally(() => {
      this.loadingPromise = null;
    });

    return this.loadingPromise;
  }

  private async decodeSingleEntry(
    ctx: AudioContext,
    cat: SfxCategory,
    entry: SfxFileEntryDTO,
  ): Promise<AudioBuffer | null> {
    if (window.karaokeAPI?.readSfxFile) {
      const rawRes = await window.karaokeAPI.readSfxFile(cat, entry.name, false);
      if (rawRes.success && rawRes.data && rawRes.data.byteLength > 44) {
        try {
          return await ctx.decodeAudioData(toExactArrayBuffer(rawRes.data));
        } catch {
          // Si el WAV tiene encabezado extensible/24-bit/32-bit no soportado por Chromium, convertir a PCM 16-bit al vuelo
          const pcmRes = await window.karaokeAPI.readSfxFile(cat, entry.name, true);
          if (pcmRes.success && pcmRes.data && pcmRes.data.byteLength > 44) {
            return await ctx.decodeAudioData(toExactArrayBuffer(pcmRes.data));
          }
        }
      }
    }

    // Fallback secundario por protocolo si no estuviera readSfxFile
    const resp = await fetch(entry.url, { cache: 'no-store' });
    if (!resp.ok) return null;
    const arr = await resp.arrayBuffer();
    return await ctx.decodeAudioData(arr.slice(0));
  }

  private async loadManifest(manifest: SfxManifestDTO): Promise<void> {
    this.rootPath = manifest.rootPath;
    const ctx = audioMixerEngine.getAudioContext();
    if (!ctx) return;

    const validKeys = new Set<string>();
    const nextBank: Record<SfxCategory, PreloadedSfxBuffer[]> = {
      applause: [],
      ovation: [],
      laughs: [],
    };

    const categories: SfxCategory[] = ['applause', 'ovation', 'laughs'];

    for (const cat of categories) {
      const entries: SfxFileEntryDTO[] = manifest.categories[cat] || [];
      const loadedList: PreloadedSfxBuffer[] = [];

      await Promise.all(
        entries.map(async (entry) => {
          const cacheKey = `${cat}/${entry.name}|${entry.sizeBytes}|${entry.mtimeMs}`;
          validKeys.add(cacheKey);

          let audioBuf = this.decodedByKey.get(cacheKey);
          if (!audioBuf) {
            try {
              const decoded = await this.decodeSingleEntry(ctx, cat, entry);
              if (!decoded) return;
              audioBuf = decoded;
              this.decodedByKey.set(cacheKey, audioBuf);
            } catch (err) {
              console.warn(`[SfxManager] No se pudo decodificar ${entry.name}:`, err);
              return;
            }
          }

          loadedList.push({
            name: entry.name,
            cacheKey,
            buffer: audioBuf,
          });
        }),
      );

      loadedList.sort((a, b) => a.name.localeCompare(b.name, 'es'));
      nextBank[cat] = loadedList;
    }

    // Liberar de RAM cualquier versión anterior reemplazada o borrada
    for (const key of Array.from(this.decodedByKey.keys())) {
      if (!validKeys.has(key)) {
        this.decodedByKey.delete(key);
      }
    }

    this.bank = nextBank;
    this.notifyListeners();
  }

  public setVolume(sfxVolPercent: number): void {
    this.sfxVolumePercent = Math.max(0, Math.min(100, Math.round(sfxVolPercent)));
    this.refreshActiveGains();
  }

  public setMasterState(masterVolumePercent: number, masterMuted: boolean): void {
    this.masterVolumePercent = Math.max(0, Math.min(100, Math.round(masterVolumePercent)));
    this.masterMuted = Boolean(masterMuted);
    this.refreshActiveGains();
  }

  public getEffectiveGain(): number {
    if (this.masterMuted) return 0;
    return Math.max(
      0,
      Math.min(1, (this.sfxVolumePercent / 100) * (this.masterVolumePercent / 100)),
    );
  }

  private refreshActiveGains(): void {
    const ctx = audioMixerEngine.getAudioContext();
    if (!ctx) return;
    const targetGain = this.getEffectiveGain();
    const now = ctx.currentTime;
    for (const voice of this.activeVoices) {
      if (!voice.fadingOut) {
        voice.gainNode.gain.cancelScheduledValues(now);
        voice.gainNode.gain.setTargetAtTime(targetGain, now, 0.015);
      }
    }
  }

  private pickRandomWithoutRepeat(category: SfxCategory): PreloadedSfxBuffer | null {
    const items = this.bank[category];
    if (!items || items.length === 0) return null;
    if (items.length === 1) {
      const only = items[0]!;
      this.lastPlayedName[category] = only.name;
      return only;
    }

    const lastName = this.lastPlayedName[category];
    const pool = items.filter((item) => item.name !== lastName);
    const candidates = pool.length > 0 ? pool : items;
    const chosen = candidates[Math.floor(Math.random() * candidates.length)]!;
    this.lastPlayedName[category] = chosen.name;
    return chosen;
  }

  private startBufferPlayback(
    category: SfxCategory,
    chosen: PreloadedSfxBuffer,
    onEnded?: () => void,
  ): { playedFile: string | null; durationMs: number } {
    const ctx = audioMixerEngine.getAudioContext();
    const dest = audioMixerEngine.getSfxDestinationNode() || ctx?.destination || null;
    if (!ctx || !dest) {
      if (onEnded) onEnded();
      return { playedFile: null, durationMs: 0 };
    }

    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    const source = ctx.createBufferSource();
    source.buffer = chosen.buffer;

    const gainNode = ctx.createGain();
    const now = ctx.currentTime;
    const targetGain = this.getEffectiveGain();
    gainNode.gain.setValueAtTime(0.0001, now);
    gainNode.gain.linearRampToValueAtTime(targetGain, now + 0.004);

    source.connect(gainNode);
    gainNode.connect(dest);

    const voice: ActiveSfxVoice = {
      id: this.nextVoiceId++,
      category,
      source,
      gainNode,
      fadingOut: false,
      onComplete: onEnded,
    };

    this.activeVoices.add(voice);

    source.onended = () => {
      const wasTracked = this.activeVoices.delete(voice);
      try {
        source.disconnect();
        gainNode.disconnect();
      } catch {
        // Ignorar
      }
      if (wasTracked && !voice.fadingOut && voice.onComplete) {
        voice.onComplete();
      }
    };

    source.start(0);
    return {
      playedFile: chosen.name,
      durationMs: Math.round(chosen.buffer.duration * 1000),
    };
  }

  /**
   * Reproduce exclusivamente los archivos reales del usuario en `sfx/{applause,ovation,laughs}` con latencia 0 ms.
   */
  public play(
    category: SfxCategory,
    onEnded?: () => void,
  ): { playedFile: string | null; durationMs: number } {
    this.fadeOutExistingVoices(140, false);

    const chosen = this.pickRandomWithoutRepeat(category);
    if (chosen) {
      return this.startBufferPlayback(category, chosen, onEnded);
    }

    // Si aún está terminando la carga inicial desde disco, esperar e iniciar en cuanto esté en RAM
    const pending = this.loadingPromise || this.reloadFromDisk();
    pending
      .then(() => {
        const loaded = this.pickRandomWithoutRepeat(category);
        if (loaded) {
          this.startBufferPlayback(category, loaded, onEnded);
        } else if (onEnded) {
          onEnded();
        }
      })
      .catch(() => {
        if (onEnded) onEnded();
      });

    return { playedFile: null, durationMs: 0 };
  }

  private fadeOutExistingVoices(fadeMs: number, invokeCallbacks: boolean): void {
    const ctx = audioMixerEngine.getAudioContext();
    const voices = Array.from(this.activeVoices);
    if (voices.length === 0) return;

    if (!ctx || fadeMs <= 0) {
      this.activeVoices.clear();
      for (const v of voices) {
        v.fadingOut = true;
        try {
          v.source.onended = null;
          v.source.stop();
          v.source.disconnect();
          v.gainNode.disconnect();
        } catch {
          // Ignorar
        }
        if (invokeCallbacks && v.onComplete) v.onComplete();
      }
      return;
    }

    const now = ctx.currentTime;
    const fadeSec = Math.max(0.02, fadeMs / 1000);

    for (const v of voices) {
      if (v.fadingOut) continue;
      v.fadingOut = true;
      const cb = v.onComplete;
      v.onComplete = undefined;

      try {
        const currentVal = Math.max(0.0001, v.gainNode.gain.value);
        v.gainNode.gain.cancelScheduledValues(now);
        v.gainNode.gain.setValueAtTime(currentVal, now);
        v.gainNode.gain.linearRampToValueAtTime(0.0001, now + fadeSec);
      } catch {
        // Ignorar
      }

      setTimeout(() => {
        this.activeVoices.delete(v);
        try {
          v.source.onended = null;
          v.source.stop();
          v.source.disconnect();
          v.gainNode.disconnect();
        } catch {
          // Ignorar
        }
        if (invokeCallbacks && cb) cb();
      }, fadeMs + 25);
    }
  }

  public stopAll(fadeMs: number = 400): void {
    this.fadeOutExistingVoices(fadeMs, false);
  }

  public isPlaying(): boolean {
    for (const v of this.activeVoices) {
      if (!v.fadingOut) return true;
    }
    return false;
  }
}

export const sfxManager = new SfxManager();
