import React, { useState } from 'react';
import {
  ListOrdered,
  Users,
  History,
  Play,
  Edit2,
  Trash2,
  ArrowUp,
  ArrowDown,
  Sparkles,
  PartyPopper,
  Smile,
  RotateCcw,
  BookmarkCheck,
  Volume2,
  FolderOpen,
  RefreshCw,
  Square,
} from 'lucide-react';
import { QueueItemDTO, QueueStatus } from '@karaoke/contracts';
import { cleanDisplayTitle } from '../utils/title-cleaner.js';

export interface BottomQueueAndEffectsProps {
  queue: QueueItemDTO[];
  memorizedSongs: Record<string, number>;
  defaultKaraokeVolume: number;
  sfxVolume: number;
  isSfxPlaying: boolean;
  onChangeSfxVolume: (vol: number) => void;
  onStopSfx: () => void;
  onReloadSfx: () => void;
  onOpenSfxFolder: () => void;
  onLaunchItem: (item: QueueItemDTO) => Promise<void>;
  onEditItem: (item: QueueItemDTO) => void;
  onRemoveItem: (item: QueueItemDTO) => Promise<void>;
  onMoveItem: (index: number, direction: 'UP' | 'DOWN') => Promise<void>;
  onRequeueItem: (itemId: string, nextStatus: QueueStatus) => Promise<void>;
  onTriggerApplause: () => void;
  onTriggerCheers: () => void;
  onTriggerLaughter: () => void;
}

export const BottomQueueAndEffects: React.FC<BottomQueueAndEffectsProps> = ({
  queue,
  memorizedSongs,
  defaultKaraokeVolume,
  sfxVolume,
  isSfxPlaying,
  onChangeSfxVolume,
  onStopSfx,
  onReloadSfx,
  onOpenSfxFolder,
  onLaunchItem,
  onEditItem,
  onRemoveItem,
  onMoveItem,
  onRequeueItem,
  onTriggerApplause,
  onTriggerCheers,
  onTriggerLaughter,
}) => {
  const [activeTab, setActiveTab] = useState<'ACTIVE' | 'HISTORY'>('ACTIVE');

  const safeQueue = Array.isArray(queue) ? queue : [];
  const activeItems = safeQueue.filter(
    (item) => !['COMPLETED', 'CANCELLED', 'SKIPPED'].includes(item.status),
  );
  const historyItems = safeQueue.filter((item) =>
    ['COMPLETED', 'CANCELLED', 'SKIPPED', 'FAILED'].includes(item.status),
  );

  return (
    <section className="katakana-bottom-section" aria-label="Cola de Escenario y Efectos Rápidos">
      <div className="katakana-panel" style={{ flex: 1 }}>
        {/* Cabecera compartida: Cola + Pestañas + Barra de Efectos Rápidos */}
        <div className="katakana-panel-header" style={{ padding: '6px 12px', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <ListOrdered size={20} color="#F3D285" />
            <span style={{ fontSize: '18px', fontWeight: 900 }}>
              COLA Y ESCENARIO ({activeItems.length})
            </span>

            <div style={{ display: 'flex', gap: '6px', marginLeft: '8px' }}>
              <button
                type="button"
                className={`btn btn-compact ${activeTab === 'ACTIVE' ? 'btn-surf' : 'btn-dark'}`}
                onClick={() => setActiveTab('ACTIVE')}
              >
                <Users size={15} />
                Activos ({activeItems.length})
              </button>
              <button
                type="button"
                className={`btn btn-compact ${activeTab === 'HISTORY' ? 'btn-surf' : 'btn-dark'}`}
                onClick={() => setActiveTab('HISTORY')}
              >
                <History size={15} />
                Historial ({historyItems.length})
              </button>
            </div>
          </div>

          {/* Barra profesional de efectos SFX en RAM (.WAV) + Volumen SFX + Carpeta externa */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '13px', fontWeight: 900, color: '#F3D285', marginRight: '2px' }}>
              SFX:
            </span>
            <button
              type="button"
              className="btn btn-dark btn-compact"
              onClick={onTriggerApplause}
              title="Reproducir Aplausos aleatorio desde sfx/applause (Atajo: F1)"
            >
              <Sparkles size={15} color="#F3D285" />
              Aplausos (F1)
            </button>
            <button
              type="button"
              className="btn btn-dark btn-compact"
              onClick={onTriggerCheers}
              title="Reproducir Ovación aleatoria desde sfx/ovation (Atajo: F2)"
            >
              <PartyPopper size={15} color="#F3D285" />
              Ovación (F2)
            </button>
            <button
              type="button"
              className="btn btn-dark btn-compact"
              onClick={onTriggerLaughter}
              title="Reproducir Risas aleatorias desde sfx/laughs (Atajo: F3)"
            >
              <Smile size={15} color="#F3D285" />
              Risas (F3)
            </button>

            {isSfxPlaying && (
              <button
                type="button"
                className="btn btn-danger btn-compact"
                onClick={onStopSfx}
                title="Detener efecto actual con fade-out suave (400 ms)"
                style={{ padding: '0 8px' }}
              >
                <Square size={13} fill="currentColor" />
                Cortar
              </button>
            )}

            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                backgroundColor: 'rgba(11, 16, 24, 0.72)',
                border: '1px solid rgba(201, 160, 80, 0.4)',
                borderRadius: '8px',
                padding: '3px 8px',
                marginLeft: '2px',
              }}
              title="Volumen independiente de Efectos de Sonido (SFX)"
            >
              <Volume2 size={14} color="#26F2E2" />
              <input
                type="range"
                min={0}
                max={100}
                value={sfxVolume}
                onChange={(e) => onChangeSfxVolume(Number(e.target.value))}
                style={{ width: '78px' }}
                aria-label="Volumen de efectos SFX"
              />
              <span
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: '12px',
                  fontWeight: 800,
                  minWidth: '34px',
                  textAlign: 'right',
                  color: '#F3EFE6',
                }}
              >
                {sfxVolume}%
              </span>
            </div>

            <button
              type="button"
              className="btn btn-dark btn-compact"
              onClick={onReloadSfx}
              title="Recargar en memoria los archivos .wav actuales de la carpeta sfx/"
              style={{ padding: '0 8px' }}
            >
              <RefreshCw size={14} color="#F3D285" />
            </button>

            <button
              type="button"
              className="btn btn-dark btn-compact"
              onClick={onOpenSfxFolder}
              title="Abrir carpeta externa sfx/ en el Explorador para añadir o reemplazar archivos .wav"
              style={{ padding: '0 8px' }}
            >
              <FolderOpen size={15} color="#26F2E2" />
            </button>
          </div>
        </div>

        {/* Tabla de Cola */}
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
          {activeTab === 'ACTIVE' ? (
            activeItems.length === 0 ? (
              <div
                style={{
                  height: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#95A3B8',
                  fontSize: '17px',
                  fontWeight: 700,
                  padding: '16px',
                  textAlign: 'center',
                }}
              >
                La Cola está vacía. Pulsa &quot;Abrir Catálogo / Buscar&quot; (F4 o Ctrl+B) para agregar cantantes.
              </div>
            ) : (
              <table className="katakana-table">
                <thead>
                  <tr>
                    <th style={{ width: '115px' }}>Orden</th>
                    <th>Título</th>
                    <th style={{ width: '210px' }}>Cantante</th>
                    <th style={{ width: '105px', textAlign: 'center' }}>Tono</th>
                    <th style={{ width: '120px', textAlign: 'center' }}>Volumen</th>
                    <th style={{ width: '285px', textAlign: 'right' }}>Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {safeQueue.map((item, globalIndex) => {
                    if (['COMPLETED', 'CANCELLED', 'SKIPPED'].includes(item.status)) return null;
                    const isPlaying = item.status === 'PLAYING';
                    const cleanTitle = cleanDisplayTitle(item.song?.title);
                    const assetKey = item.song?.mediaAssetId || '';
                    const memVol =
                      assetKey && memorizedSongs[assetKey] !== undefined
                        ? memorizedSongs[assetKey]
                        : null;
                    const displayVol = memVol !== null ? memVol : defaultKaraokeVolume;

                    return (
                      <tr key={item.id} className={isPlaying ? 'row-selected' : ''}>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                            <span
                              style={{
                                fontFamily: 'var(--font-mono)',
                                fontWeight: 900,
                                fontSize: '18px',
                                minWidth: '30px',
                                color: '#151515',
                              }}
                            >
                              #{item.position}
                            </span>
                            <button
                              type="button"
                              className="btn btn-dark btn-compact"
                              onClick={() => onMoveItem(globalIndex, 'UP')}
                              disabled={globalIndex === 0 || isPlaying}
                              style={{
                                minWidth: '28px',
                                height: '28px',
                                minHeight: '28px',
                                padding: 0,
                              }}
                              title="Subir en la cola"
                            >
                              <ArrowUp size={14} />
                            </button>
                            <button
                              type="button"
                              className="btn btn-dark btn-compact"
                              onClick={() => onMoveItem(globalIndex, 'DOWN')}
                              disabled={globalIndex === safeQueue.length - 1 || isPlaying}
                              style={{
                                minWidth: '28px',
                                height: '28px',
                                minHeight: '28px',
                                padding: 0,
                              }}
                              title="Bajar en la cola"
                            >
                              <ArrowDown size={14} />
                            </button>
                          </div>
                        </td>

                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <span style={{ fontWeight: 900, fontSize: '18px', color: '#151515' }}>
                              {cleanTitle}
                            </span>
                            {isPlaying && (
                              <span
                                className="pill"
                                style={{
                                  backgroundColor: '#00E5D1',
                                  color: '#071F1D',
                                  border: '1.5px solid #071F1D',
                                }}
                              >
                                EN ESCENARIO
                              </span>
                            )}
                          </div>
                        </td>

                        <td style={{ fontWeight: 900, fontSize: '18px', color: '#151515' }}>
                          {item.singer?.displayName || 'Cantante'}
                        </td>

                        <td style={{ textAlign: 'center' }}>
                          <span className="katakana-value-box">
                            {item.keyShift > 0 ? `+${item.keyShift}` : item.keyShift}
                          </span>
                        </td>

                        <td style={{ textAlign: 'center' }}>
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              fontFamily: 'var(--font-mono)',
                              fontSize: '17px',
                              fontWeight: 900,
                              color: '#151515',
                            }}
                            title={
                              memVol !== null
                                ? 'Volumen memorizado para esta canción'
                                : 'Volumen general'
                            }
                          >
                            {memVol !== null && <BookmarkCheck size={15} color="#007F77" />}
                            {displayVol}%
                          </span>
                        </td>

                        <td style={{ textAlign: 'right' }}>
                          <div style={{ display: 'inline-flex', gap: '6px' }}>
                            <button
                              type="button"
                              className="btn btn-surf btn-compact"
                              onClick={() => onLaunchItem(item)}
                              title="Lanzar este turno al escenario ahora"
                            >
                              <Play size={15} fill="currentColor" />
                              Lanzar
                            </button>

                            <button
                              type="button"
                              className="btn btn-dark btn-compact"
                              onClick={() => onEditItem(item)}
                              title="Editar cantante o tono de este turno"
                            >
                              <Edit2 size={15} />
                              Editar
                            </button>

                            <button
                              type="button"
                              className="btn btn-danger btn-compact"
                              onClick={() => onRemoveItem(item)}
                              title="Quitar de la cola (si está sonando también la detiene)"
                            >
                              <Trash2 size={15} />
                              Quitar
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )
          ) : historyItems.length === 0 ? (
            <div
              style={{
                height: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#95A3B8',
                fontSize: '17px',
                fontWeight: 600,
              }}
            >
              Aún no hay actuaciones finalizadas en esta sesión.
            </div>
          ) : (
            <table className="katakana-table">
              <thead>
                <tr>
                  <th style={{ width: '90px' }}>Orden</th>
                  <th>Título</th>
                  <th style={{ width: '220px' }}>Cantante</th>
                  <th style={{ width: '140px' }}>Estado</th>
                  <th style={{ width: '160px', textAlign: 'right' }}>Acción</th>
                </tr>
              </thead>
              <tbody>
                {historyItems.map((item) => (
                  <tr key={item.id}>
                    <td style={{ fontFamily: 'var(--font-mono)', color: '#151515' }}>
                      #{item.position}
                    </td>
                    <td style={{ color: '#151515' }}>{cleanDisplayTitle(item.song?.title)}</td>
                    <td style={{ color: '#151515' }}>{item.singer?.displayName}</td>
                    <td>
                      <span className="katakana-value-box" style={{ fontSize: '12px' }}>
                        {item.status === 'COMPLETED'
                          ? 'COMPLETADO'
                          : item.status === 'SKIPPED'
                            ? 'SALTADO'
                            : item.status === 'CANCELLED'
                              ? 'QUITADO'
                              : 'ERROR'}
                      </span>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      {item.status !== 'COMPLETED' && (
                        <button
                          type="button"
                          className="btn btn-dark btn-compact"
                          onClick={() => onRequeueItem(item.id, 'QUEUED')}
                        >
                          <RotateCcw size={14} />
                          Reencolar
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </section>
  );
};
