import React, { useState, useEffect, useRef } from 'react';
import { PlaybackSnapshotDTO, PlaybackStatus, QueueItemDTO } from '@karaoke/contracts';
import { MasterSyncPacketDTO, PublicOverlayStateDTO } from '../../../preload/types.js';
import { cleanDisplayTitle, formatCountdownMMSS } from '../utils/title-cleaner.js';
import { Disc, Pause, Sparkles } from 'lucide-react';

function canSeekVideoTo(video: HTMLVideoElement, targetSec: number): boolean {
  if (!Number.isFinite(targetSec) || targetSec < 0) return false;
  if (video.readyState < 1) return false;
  if (targetSec <= 0.1) return true;

  const tol = 0.5;
  const { seekable, buffered } = video;
  for (let i = 0; i < seekable.length; i += 1) {
    if (targetSec >= seekable.start(i) - tol && targetSec <= seekable.end(i) + tol) {
      return true;
    }
  }
  for (let i = 0; i < buffered.length; i += 1) {
    if (targetSec >= buffered.start(i) - tol && targetSec <= buffered.end(i) + tol) {
      return true;
    }
  }
  return false;
}

/**
 * Pantalla Pública Unificada — Katakana Karaoke (100% Sincronizada con la Pantalla en Miniatura):
 * - Usa por defecto la imagen oficial assets/fondo_katakana.png (o imagen personalizada de Configurar).
 * - Antes de iniciar sesión (sessionActive === false): muestra el fondo general limpio.
 * - Al iniciar sesión (sessionActive === true): muestra "Solicita tu canción".
 * - Durante el conteo regresivo (mode === 'COUNTDOWN'): muestra cantante, canción y contador regresivo.
 * - Durante la reproducción de vídeo: sincroniza cuadro a cuadro el vídeo, velocidad, pausa, banner inicial y mensajes.
 */
export const PublicScreen: React.FC = () => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [playbackState, setPlaybackState] = useState<PlaybackStatus>('IDLE');
  const playbackStateRef = useRef<PlaybackStatus>('IDLE');
  const positionMsRef = useRef<number>(0);
  const lastSeekSeqRef = useRef<number>(0);
  const initialSyncedUrlRef = useRef<string | null>(null);
  const latestPacketRef = useRef<MasterSyncPacketDTO | null>(null);
  const pendingInitialSyncRef = useRef<boolean>(false);
  const lastHardSeekAtRef = useRef<number>(0);
  const requestedReadySyncUrlRef = useRef<string | null>(null);

  const [currentMediaUrl, setCurrentMediaUrl] = useState<string | null>(null);
  const currentMediaUrlRef = useRef<string | null>(null);
  const [currentQueueItem, setCurrentQueueItem] = useState<QueueItemDTO | null>(null);
  const [nextQueueItem, setNextQueueItem] = useState<QueueItemDTO | null>(null);
  const [isAudioOnlyTrack, setIsAudioOnlyTrack] = useState<boolean>(false);
  const [isCursorHidden, setIsCursorHidden] = useState<boolean>(false);
  const [showIntroBanner, setShowIntroBanner] = useState<boolean>(false);

  const [overlay, setOverlay] = useState<PublicOverlayStateDTO>({
    mode: 'IDLE',
    sessionActive: false,
    countdownSec: null,
    singerName: null,
    songTitle: null,
    quickMessage: null,
    isApplauseActive: false,
    playbackSpeed: 1,
    hasCustomBackground: false,
    backgroundVersion: 0,
  });
  const overlayRef = useRef<PublicOverlayStateDTO>(overlay);

  useEffect(() => {
    overlayRef.current = overlay;
    if (videoRef.current && overlay.playbackSpeed && !latestPacketRef.current) {
      videoRef.current.playbackRate = overlay.playbackSpeed;
      (videoRef.current as HTMLVideoElement & { preservesPitch?: boolean }).preservesPitch = true;
    }
  }, [overlay]);

  const cursorTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const introTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Ocultar cursor tras 2s de inactividad
  useEffect(() => {
    const handleMouseMove = () => {
      setIsCursorHidden(false);
      if (cursorTimeoutRef.current) clearTimeout(cursorTimeoutRef.current);
      cursorTimeoutRef.current = setTimeout(() => setIsCursorHidden(true), 2000);
    };
    window.addEventListener('mousemove', handleMouseMove);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      if (cursorTimeoutRef.current) clearTimeout(cursorTimeoutRef.current);
    };
  }, []);

  const updateQueueItems = (items: QueueItemDTO[]) => {
    const activePlaying = items.find(
      (i) => i.status === 'PLAYING' || i.status === 'PAUSED' || i.status === 'READY',
    );
    setCurrentQueueItem(activePlaying || null);

    const pending = items.filter(
      (i) => !['COMPLETED', 'CANCELLED', 'SKIPPED', 'FAILED', 'PLAYING'].includes(i.status),
    );
    setNextQueueItem(pending[0] || null);
  };

  const applyMasterSync = (packet: MasterSyncPacketDTO, opts?: { forceSeek?: boolean }) => {
    latestPacketRef.current = packet;

    const url =
      packet.mediaUrl ||
      (packet.mediaAssetId ? `karaoke-media://asset/${packet.mediaAssetId}` : null);

    const prevState = playbackStateRef.current;
    playbackStateRef.current = packet.playbackState;
    if (prevState !== packet.playbackState) {
      setPlaybackState(packet.playbackState);
    }

    if (
      !url ||
      packet.playbackState === 'STOPPED' ||
      packet.playbackState === 'IDLE' ||
      packet.playbackState === 'ENDED'
    ) {
      pendingInitialSyncRef.current = false;
      requestedReadySyncUrlRef.current = null;
      if (currentMediaUrlRef.current !== null) {
        currentMediaUrlRef.current = null;
        initialSyncedUrlRef.current = null;
        setCurrentMediaUrl(null);
        setShowIntroBanner(false);
      }
      if (videoRef.current) {
        if (!videoRef.current.paused) {
          videoRef.current.pause();
        }
        try {
          videoRef.current.currentTime = 0;
        } catch {
          // Ignorar si no hay fuente cargada
        }
      }
      return;
    }

    if (currentMediaUrlRef.current !== url) {
      currentMediaUrlRef.current = url;
      initialSyncedUrlRef.current = null;
      pendingInitialSyncRef.current = true;
      requestedReadySyncUrlRef.current = null;
      setCurrentMediaUrl(url);
      setIsAudioOnlyTrack(false);

      if (introTimeoutRef.current) clearTimeout(introTimeoutRef.current);
      setShowIntroBanner(true);
      introTimeoutRef.current = setTimeout(() => {
        setShowIntroBanner(false);
      }, 5500);
    }

    const video = videoRef.current;
    if (!video) {
      pendingInitialSyncRef.current = true;
      return;
    }

    video.muted = true; // Audio maestro gestionado exclusivamente por la Consola Central
    (video as HTMLVideoElement & { preservesPitch?: boolean }).preservesPitch = true;

    if (video.readyState < 1) {
      pendingInitialSyncRef.current = true;
      return;
    }

    const baseRate =
      Number.isFinite(packet.playbackRate) && packet.playbackRate > 0 ? packet.playbackRate : 1;
    const rawElapsedSec = packet.isPlaying ? (Date.now() - packet.sentAtEpochMs) / 1000 : 0;
    const clampedElapsedSec = Math.max(0, Math.min(1.5, rawElapsedSec));
    const compensatedSec = Math.max(0, packet.currentTimeSec + clampedElapsedSec * baseRate);
    const targetSec =
      packet.durationSec > 0 ? Math.min(packet.durationSec, compensatedSec) : compensatedSec;

    positionMsRef.current = Math.round(targetSec * 1000);
    const driftSec = targetSec - video.currentTime;
    const absDrift = Math.abs(driftSec);
    const forceSeek = Boolean(
      packet.forceSeek || opts?.forceSeek || pendingInitialSyncRef.current,
    );

    if (!packet.isPlaying) {
      if (!video.paused) {
        video.pause();
      }
      if (Math.abs(video.playbackRate - baseRate) > 0.005) {
        video.playbackRate = baseRate;
      }
      if ((forceSeek || absDrift > 0.08) && !video.seeking && canSeekVideoTo(video, targetSec)) {
        video.currentTime = targetSec;
        lastHardSeekAtRef.current = Date.now();
        pendingInitialSyncRef.current = false;
      } else if (absDrift <= 0.08) {
        pendingInitialSyncRef.current = false;
      }
      return;
    }

    const now = Date.now();
    const canHardSeek = forceSeek || now - lastHardSeekAtRef.current > 1200;

    if (
      (forceSeek || absDrift > 0.4) &&
      canHardSeek &&
      !video.seeking &&
      canSeekVideoTo(video, targetSec)
    ) {
      video.currentTime = targetSec;
      video.playbackRate = baseRate;
      lastHardSeekAtRef.current = now;
      pendingInitialSyncRef.current = false;
    } else if (absDrift > 0.08 && absDrift <= 0.4) {
      const nudge = driftSec > 0 ? 1.035 : 0.965;
      video.playbackRate = Math.max(0.5, Math.min(2.0, baseRate * nudge));
      pendingInitialSyncRef.current = false;
    } else if (absDrift <= 0.08) {
      if (Math.abs(video.playbackRate - baseRate) > 0.005) {
        video.playbackRate = baseRate;
      }
      pendingInitialSyncRef.current = false;
    }

    if (video.paused) {
      video.play().catch(() => {});
    }
  };

  const handleSnapshot = (snapshot: PlaybackSnapshotDTO & { seekSeq?: number }) => {
    const prevState = playbackStateRef.current;
    playbackStateRef.current = snapshot.state;
    positionMsRef.current = snapshot.positionMs;

    // Solo re-renderizar React si cambió el estado real del reproductor
    if (prevState !== snapshot.state) {
      setPlaybackState(snapshot.state);
    }

    const isExplicitSeek =
      typeof snapshot.seekSeq === 'number' && snapshot.seekSeq !== lastSeekSeqRef.current;
    if (typeof snapshot.seekSeq === 'number') {
      lastSeekSeqRef.current = snapshot.seekSeq;
    }

    if (
      snapshot.state === 'STOPPED' ||
      snapshot.state === 'IDLE' ||
      snapshot.state === 'ENDED'
    ) {
      latestPacketRef.current = null;
      pendingInitialSyncRef.current = false;
      requestedReadySyncUrlRef.current = null;
      if (currentMediaUrlRef.current !== null) {
        currentMediaUrlRef.current = null;
        initialSyncedUrlRef.current = null;
        setCurrentMediaUrl(null);
        setShowIntroBanner(false);
      }
      if (videoRef.current) {
        if (!videoRef.current.paused) {
          videoRef.current.pause();
        }
        try {
          videoRef.current.currentTime = 0;
        } catch {
          // Ignorar
        }
      }
      return;
    }

    if (
      snapshot.mediaAssetId &&
      (snapshot.state === 'PLAYING' || snapshot.state === 'PAUSED' || snapshot.state === 'READY')
    ) {
      const url = `karaoke-media://asset/${snapshot.mediaAssetId}`;
      if (currentMediaUrlRef.current !== url) {
        currentMediaUrlRef.current = url;
        initialSyncedUrlRef.current = null;
        pendingInitialSyncRef.current = true;
        requestedReadySyncUrlRef.current = null;
        setCurrentMediaUrl(url);
        setIsAudioOnlyTrack(false);

        if (introTimeoutRef.current) clearTimeout(introTimeoutRef.current);
        setShowIntroBanner(true);
        introTimeoutRef.current = setTimeout(() => {
          setShowIntroBanner(false);
        }, 5500);
      }

      // Si ya recibimos paquetes Maestro vivos para esta misma pista, dejar que applyMasterSync gobierne el tiempo y playbackRate
      const hasFreshMaster =
        latestPacketRef.current !== null &&
        latestPacketRef.current.mediaAssetId === snapshot.mediaAssetId;
      if (hasFreshMaster) {
        return;
      }
    }

    if (videoRef.current) {
      videoRef.current.muted = true; // Audio maestro gestionado por la Consola
      const targetSpeed = overlayRef.current.playbackSpeed || 1;
      if (videoRef.current.playbackRate !== targetSpeed) {
        videoRef.current.playbackRate = targetSpeed;
      }

      if (snapshot.state === 'PLAYING') {
        const targetSec = snapshot.positionMs / 1000;
        if (isExplicitSeek && canSeekVideoTo(videoRef.current, targetSec)) {
          videoRef.current.currentTime = targetSec;
        }
        if (videoRef.current.paused) {
          videoRef.current.play().catch(() => {});
        }
      } else if (snapshot.state === 'PAUSED') {
        if (!videoRef.current.paused) {
          videoRef.current.pause();
        }
        const targetSec = snapshot.positionMs / 1000;
        const drift = Math.abs(videoRef.current.currentTime - targetSec);
        if ((isExplicitSeek || drift > 0.25) && canSeekVideoTo(videoRef.current, targetSec)) {
          videoRef.current.currentTime = targetSec;
        }
      }
    }
  };

  useEffect(() => {
    const init = async () => {
      if (!window.karaokeAPI) return;

      // 1. Hidratar inmediatamente el estado exacto del overlay desde el proceso principal
      const overlayRes = await window.karaokeAPI.broadcastPublicOverlay({});
      if (overlayRes.success && overlayRes.data) {
        setOverlay(overlayRes.data);
        overlayRef.current = overlayRes.data;
      } else {
        const volRes = await window.karaokeAPI.getVolumes();
        if (volRes.success && volRes.data) {
          setOverlay((prev) => ({
            ...prev,
            hasCustomBackground: Boolean(volRes.data.publicBackgroundPath),
            backgroundVersion: Date.now(),
          }));
        }
      }

      // 2. Hidratar cola si hay sesión activa
      const sessionRes = await window.karaokeAPI.getCurrentSession();
      if (sessionRes.success && sessionRes.data) {
        const queueRes = await window.karaokeAPI.getQueue(sessionRes.data.id);
        if (queueRes.success) updateQueueItems(queueRes.data);
      }

      // 3. Solicitar sincronización exacta Maestro -> Esclavo y respaldo por snapshot
      const syncRes = await window.karaokeAPI.requestPublicSync();
      if (syncRes.success && syncRes.data) {
        applyMasterSync(syncRes.data, { forceSeek: true });
      } else {
        const playerRes = await window.karaokeAPI.getPlayerState();
        if (playerRes.success && playerRes.data) {
          handleSnapshot(playerRes.data);
        }
      }
    };

    init();

    const unsubMasterSync = window.karaokeAPI.onMasterSync((packet) => {
      applyMasterSync(packet);
    });
    const unsubPlayer = window.karaokeAPI.onPlayerStateChanged(handleSnapshot);
    const unsubQueue = window.karaokeAPI.onQueueUpdated((payload) => {
      if (payload && Array.isArray(payload.items)) {
        updateQueueItems(payload.items);
      }
    });
    const unsubOverlay = window.karaokeAPI.onPublicOverlayChanged((nextOverlay) => {
      setOverlay(nextOverlay);
      overlayRef.current = nextOverlay;
    });

    return () => {
      unsubMasterSync();
      unsubPlayer();
      unsubQueue();
      unsubOverlay();
      if (introTimeoutRef.current) clearTimeout(introTimeoutRef.current);
    };
  }, []);

  const handleLoadedMetadata = () => {
    if (!videoRef.current) return;
    videoRef.current.muted = true;
    (videoRef.current as HTMLVideoElement & { preservesPitch?: boolean }).preservesPitch = true;

    if (latestPacketRef.current) {
      applyMasterSync(latestPacketRef.current, { forceSeek: true });
    }
  };

  const handleCanPlay = () => {
    if (!videoRef.current) return;
    videoRef.current.muted = true;
    (videoRef.current as HTMLVideoElement & { preservesPitch?: boolean }).preservesPitch = true;

    if (videoRef.current.videoWidth === 0 && videoRef.current.videoHeight === 0) {
      setIsAudioOnlyTrack(true);
    } else {
      setIsAudioOnlyTrack(false);
    }

    if (latestPacketRef.current) {
      applyMasterSync(latestPacketRef.current, { forceSeek: pendingInitialSyncRef.current });
    } else if (
      initialSyncedUrlRef.current !== currentMediaUrlRef.current &&
      currentMediaUrlRef.current !== null
    ) {
      initialSyncedUrlRef.current = currentMediaUrlRef.current;
      const targetSec = positionMsRef.current / 1000;
      if (targetSec > 0.1 && canSeekVideoTo(videoRef.current, targetSec)) {
        videoRef.current.currentTime = targetSec;
      }
      videoRef.current.playbackRate = overlayRef.current.playbackSpeed || 1;
      if (playbackStateRef.current === 'PLAYING' && videoRef.current.paused) {
        videoRef.current.play().catch(() => {});
      }
    }

    // Al estar listo por primera vez el <video> de esta URL, pedir un paquete fresco para absorber latencia de apertura
    if (
      currentMediaUrlRef.current !== null &&
      requestedReadySyncUrlRef.current !== currentMediaUrlRef.current
    ) {
      requestedReadySyncUrlRef.current = currentMediaUrlRef.current;
      window.karaokeAPI
        ?.requestPublicSync()
        .then((res) => {
          if (res.success && res.data) {
            applyMasterSync(res.data, { forceSeek: true });
          }
        })
        .catch(() => {});
    }
  };

  const isVideoActive =
    (playbackState === 'PLAYING' || playbackState === 'PAUSED') && !!currentMediaUrl;

  const bgImageSrc = overlay.hasCustomBackground
    ? `karaoke-media://background?v=${overlay.backgroundVersion}`
    : './assets/fondo_katakana.png';

  const activeSingerName =
    overlay.singerName || currentQueueItem?.singer?.displayName || null;
  const activeSongTitleClean = cleanDisplayTitle(
    overlay.songTitle || currentQueueItem?.song?.title || '',
  );

  const isCountdownActive = overlay.mode === 'COUNTDOWN' && overlay.countdownSec !== null;
  const displaySinger = isCountdownActive
    ? overlay.singerName || nextQueueItem?.singer?.displayName || null
    : null;
  const displaySongTitle = isCountdownActive
    ? cleanDisplayTitle(overlay.songTitle || nextQueueItem?.song?.title || '')
    : '';

  return (
    <div
      style={{
        width: '100vw',
        height: '100vh',
        backgroundColor: '#000000',
        color: '#ffffff',
        overflow: 'hidden',
        position: 'relative',
        cursor: isCursorHidden ? 'none' : 'default',
      }}
    >
      {/* 1. Reproducción de Vídeo a Pantalla Completa Sincronizada */}
      {currentMediaUrl && (
        <video
          ref={videoRef}
          src={currentMediaUrl}
          preload="auto"
          muted
          playsInline
          onLoadedMetadata={handleLoadedMetadata}
          onCanPlay={handleCanPlay}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'contain',
            display: isVideoActive ? 'block' : 'none',
            willChange: 'transform',
            backfaceVisibility: 'hidden',
          }}
        />
      )}

      {/* Visualizador sobre fondo Katakana si la pista en reproducción es solo audio */}
      {isVideoActive && isAudioOnlyTrack && (
        <div style={{ position: 'absolute', inset: 0, zIndex: 5 }}>
          <img
            src={bgImageSrc}
            alt=""
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              objectPosition: 'top center',
            }}
          />
          <div
            style={{
              position: 'absolute',
              top: '34%',
              height: '54%',
              left: '9%',
              width: '82%',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              textAlign: 'center',
              fontFamily: 'Georgia, Cambria, "Times New Roman", serif',
              gap: '16px',
            }}
          >
            <Disc
              size={84}
              color="#F5C76B"
              className={playbackState === 'PLAYING' ? 'spin' : ''}
              style={{ filter: 'drop-shadow(0 4px 16px rgba(0,0,0,0.9))' }}
            />
            {activeSingerName && (
              <div
                style={{
                  fontSize: 'clamp(28px, 3.6vw, 54px)',
                  fontWeight: 700,
                  color: '#F5C76B',
                  textShadow: '0 4px 18px rgba(0,0,0,0.95)',
                }}
              >
                {activeSingerName}
              </div>
            )}
            <div
              style={{
                fontSize: 'clamp(36px, 5vw, 72px)',
                fontWeight: 800,
                color: '#FFFFFF',
                textShadow: '0 4px 20px rgba(0,0,0,0.95)',
                lineHeight: 1.15,
              }}
            >
              {activeSongTitleClean}
            </div>
          </div>
        </div>
      )}

      {/* Aviso discreto al inicio de vídeo (5.5s) sincronizado con Pantalla en Miniatura */}
      {isVideoActive && !isAudioOnlyTrack && showIntroBanner && activeSingerName && activeSongTitleClean && (
        <div
          style={{
            position: 'absolute',
            bottom: '44px',
            left: '48px',
            fontFamily: 'Georgia, Cambria, "Times New Roman", serif',
            textShadow: '0 3px 16px rgba(0,0,0,0.98), 0 0 8px rgba(0,0,0,0.95)',
            zIndex: 15,
          }}
        >
          <div style={{ fontSize: '22px', color: '#F5C76B', fontWeight: 700, letterSpacing: '1px' }}>
            Cantado por:
          </div>
          <div style={{ fontSize: '42px', color: '#FFFFFF', fontWeight: 800, lineHeight: 1.1 }}>
            {activeSingerName}
          </div>
          <div style={{ fontSize: '30px', color: '#FFB830', fontWeight: 700, marginTop: '4px' }}>
            {activeSongTitleClean}
          </div>
        </div>
      )}

      {/* Indicador discreto de PAUSA sincronizado con Pantalla en Miniatura */}
      {isVideoActive && playbackState === 'PAUSED' && (
        <div
          style={{
            position: 'absolute',
            top: '36px',
            right: '44px',
            color: '#F5C76B',
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            fontSize: '28px',
            fontWeight: 800,
            fontFamily: 'Georgia, Cambria, serif',
            textShadow: '0 3px 16px rgba(0,0,0,0.98)',
            zIndex: 20,
          }}
        >
          <Pause size={30} />
          <span>PAUSA</span>
        </div>
      )}

      {/* Mensaje Rápido del Operador superpuesto durante vídeo */}
      {isVideoActive && overlay.quickMessage && (
        <div
          style={{
            position: 'absolute',
            bottom: '34px',
            left: '9%',
            width: '82%',
            textAlign: 'center',
            fontFamily: 'Georgia, Cambria, "Times New Roman", serif',
            fontSize: 'clamp(28px, 3.8vw, 54px)',
            fontWeight: 800,
            color: '#FFFFFF',
            textShadow: '0 4px 20px rgba(0,0,0,0.98), 0 0 12px rgba(0,0,0,0.95)',
            zIndex: 25,
          }}
        >
          {overlay.quickMessage}
        </div>
      )}

      {/* 2. Vista Unificada 100% Sincronizada con la Pantalla en Miniatura cuando no hay vídeo activo */}
      {!isVideoActive && (
        <div style={{ position: 'absolute', inset: 0 }}>
          <img
            src={bgImageSrc}
            alt="Katakana Karaoke"
            style={{
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              objectPosition: 'top center',
              display: 'block',
            }}
          />

          {/* ZONA PROHIBIDA: 0% a 32% de altura -> 100% libre para logo Katakana KARAOKE, siluetas y onda dorada */}

          {/* ZONA LIBRE: 34% a 88% de altura, 82% de ancho centrado */}
          <div
            style={{
              position: 'absolute',
              top: '34%',
              height: '54%',
              left: '9%',
              width: '82%',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: isCountdownActive ? 'space-between' : 'center',
              textAlign: 'center',
              fontFamily: 'Georgia, Cambria, "Times New Roman", serif',
              padding: '1vh 0',
            }}
          >
            {overlay.quickMessage ? (
              <div
                style={{
                  fontSize: 'clamp(38px, 5vw, 76px)',
                  fontWeight: 800,
                  color: '#FFFFFF',
                  textShadow: '0 4px 22px rgba(0, 0, 0, 0.92), 0 2px 6px rgba(0, 0, 0, 0.95)',
                  lineHeight: 1.2,
                  margin: 'auto 0',
                }}
              >
                {overlay.quickMessage}
              </div>
            ) : overlay.isApplauseActive ? (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '1.8vh',
                  color: '#F5C76B',
                  textShadow: '0 4px 20px rgba(0, 0, 0, 0.95)',
                }}
              >
                <Sparkles size={72} />
                <span style={{ fontSize: 'clamp(38px, 5vw, 74px)', fontWeight: 800 }}>
                  ¡APLAUSOS EN SALA!
                </span>
              </div>
            ) : isCountdownActive && displaySinger && displaySongTitle ? (
              <>
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '1.8vh',
                    flex: 1,
                    width: '100%',
                  }}
                >
                  <div
                    style={{
                      fontSize: 'clamp(22px, 2.5vw, 38px)',
                      fontWeight: 700,
                      letterSpacing: '2.5px',
                      textTransform: 'uppercase',
                      color: '#F5C76B',
                      textShadow: '0 3px 16px rgba(0, 0, 0, 0.95)',
                    }}
                  >
                    A CONTINUACIÓN EN EL ESCENARIO
                  </div>

                  <div
                    style={{
                      fontSize: 'clamp(46px, 6.2vw, 96px)',
                      fontWeight: 800,
                      color: '#FFFFFF',
                      lineHeight: 1.08,
                      textShadow: '0 5px 24px rgba(0, 0, 0, 0.96), 0 2px 8px rgba(0, 0, 0, 0.95)',
                      maxWidth: '100%',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {displaySinger}
                  </div>

                  <div
                    style={{
                      fontSize: 'clamp(34px, 4.4vw, 68px)',
                      fontWeight: 700,
                      color: '#FFB830',
                      lineHeight: 1.18,
                      textShadow: '0 4px 20px rgba(0, 0, 0, 0.95)',
                      maxWidth: '100%',
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden',
                    }}
                  >
                    {displaySongTitle}
                  </div>
                </div>

                {overlay.countdownSec !== null && (
                  <div
                    style={{
                      fontSize: 'clamp(48px, 6.5vw, 96px)',
                      fontWeight: 900,
                      color: '#FF9E2C',
                      fontFamily: 'Georgia, Cambria, "Times New Roman", serif',
                      letterSpacing: '4px',
                      lineHeight: 1,
                      textShadow: '0 5px 24px rgba(0, 0, 0, 0.98), 0 0 18px rgba(255, 158, 44, 0.35)',
                      paddingTop: '1vh',
                    }}
                  >
                    {formatCountdownMMSS(overlay.countdownSec)}
                  </div>
                )}
              </>
            ) : overlay.sessionActive ? (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '2.2vh',
                }}
              >
                <div
                  style={{
                    fontSize: 'clamp(44px, 5.8vw, 88px)',
                    fontWeight: 900,
                    color: '#FFFFFF',
                    textShadow: '0 5px 24px rgba(0, 0, 0, 0.95)',
                    lineHeight: 1.15,
                  }}
                >
                  Solicita tu canción
                </div>
                <div
                  style={{
                    fontSize: 'clamp(22px, 2.6vw, 40px)',
                    fontWeight: 600,
                    color: '#F5C76B',
                    textShadow: '0 3px 16px rgba(0, 0, 0, 0.95)',
                  }}
                >
                  ¡El escenario de Katakana Karaoke está abierto!
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
};
