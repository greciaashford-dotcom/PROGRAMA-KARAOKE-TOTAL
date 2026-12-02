import type { SfxCategory, SfxFileEntryDTO, SfxManifestDTO } from '../../../preload/types.js';
import { audioMixerEngine } from './audio-mixer-engine.js';
import {
  playApplause as playSynthApplause,
  playCheers as playSynthCheers,
  playLaughter as playSynthLaughter,
  stopAllEffects as stopSynthEffects,
} from './sound-effects.js';

interface PreloadedSfxBuffer {
  name: string;
  url: string;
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

/**
 * SfxManager — Motor profesional de baja latencia (0 ms) para archivos .wav / .mp3 / .ogg en disco:
 * - Precarga todos los audios de `sfx/{applause,ovation,laughs}` decodificados como PCM `AudioBuffer` en memoria RAM.
 * - Recarga incremental en caliente cuando el usuario añade, reemplaza o borra archivos en `sfx/`.
 * - Selección aleatoria sin repetir el mismo archivo dos veces seguidas (`lastPlayedByCategory`).
 * - Control de volumen independiente en tiempo real + `stopAll(fadeMs = 400)` con rampa suave sin chasquidos.
 */
class SfxManager {
  private decodedByUrl = new Map<string, AudioBuffer>();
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

  public async reloadFromDisk(): Promise<SfxCountsSnapshot> {
    if (!window.karaokeAPI?.scanSfx) {
      return this.getCounts();
    }
    const res = await window.karaokeAPI.scanSfx();
    if (res.success && res.data) {
      await this.loadManifest(res.data);
    }
    return this.getCounts();
  }

  private async loadManifest(manifest: SfxManifestDTO): Promise<void> {
    this.rootPath = manifest.rootPath;
    const ctx = audioMixerEngine.getAudioContext();
    if (!ctx) return;

    const validUrls = new Set<string>();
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
          validUrls.add(entry.url);
          let audioBuf = this.decodedByUrl.get(entry.url);
          if (!audioBuf) {
            try {
              const resp = await fetch(entry.url);
              if (!resp.ok) return;
              const arrayBuf = await resp.arrayBuffer();
              audioBuf = await ctx.decodeAudioData(arrayBuf.slice(0));
              this.decodedByUrl.set(entry.url, audioBuf);
            } catch (err) {
              console.warn(`[SfxManager] No se pudo decodificar ${entry.name}:`, err);
              return;
            }
          }
          loadedList.push({
            name: entry.name,
            url: entry.url,
            buffer: audioBuf,
          });
        }),
      );

      // Mantener orden determinista para la bolsa de candidatos
      loadedList.sort((a, b) => a.name.localeCompare(b.name, 'es'));
      nextBank[cat] = loadedList;
    }

    // Liberar de RAM audios antiguos que fueron eliminados o reemplazados en disco
    for (const cachedUrl of Array.from(this.decodedByUrl.keys())) {
      if (!validUrls.has(cachedUrl)) {
        this.decodedByUrl.delete(cachedUrl);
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

  /**
   * Reproduce un efecto de la categoría indicada con latencia 0 ms desde RAM.
   * Si había otro efecto sonando, realiza un fade-out rápido de 140 ms sobre el anterior para evitar saturación.
   */
  public play(
    category: SfxCategory,
    onEnded?: () => void,
  ): { playedFile: string | null; durationMs: number } {
    // Cortar con fade rápido cualquier efecto previo para evitar superposición o saturación
    this.fadeOutExistingVoices(140, false);
    stopSynthEffects();

    const chosen = this.pickRandomWithoutRepeat(category);
    const ctx = audioMixerEngine.getAudioContext();
    const dest = audioMixerEngine.getSfxDestinationNode() || ctx?.destination || null;

    if (!chosen || !ctx || !dest) {
      // Respaldo sintético si el usuario dejó la subcarpeta temporalmente sin archivos .wav
      const gain = this.getEffectiveGain();
      if (category === 'applause') {
        playSynthApplause(5000, gain, onEnded);
        return { playedFile: null, durationMs: 5000 };
      }
      if (category === 'ovation') {
        playSynthCheers(gain, onEnded);
        return { playedFile: null, durationMs: 4500 };
      }
      playSynthLaughter(gain, onEnded);
      return { playedFile: null, durationMs: 3500 };
    }

    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    const source = ctx.createBufferSource();
    source.buffer = chosen.buffer;

    const gainNode = ctx.createGain();
    const now = ctx.currentTime;
    const targetGain = this.getEffectiveGain();
    // Micro-ataque de 4 ms para evitar cualquier clic digital si la muestra arranca fuera de cruce por cero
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

  /**
   * Detiene todos los efectos activos con un fade-out suave (por defecto 400 ms) para cortar sin chasquidos.
   */
  public stopAll(fadeMs: number = 400): void {
    stopSynthEffects();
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
