import React, { useState, useEffect } from 'react';
import {
  X,
  FolderPlus,
  RefreshCw,
  Trash2,
  Folder,
  StopCircle,
  Eye,
  EyeOff,
  Check,
  CheckSquare,
  Square,
} from 'lucide-react';
import { MediaFolderDTO } from '@karaoke/contracts';
import type { PickedSubfolderDTO } from '../../../preload/types.js';

interface PendingParentChoice {
  parentPath: string;
  parentName: string;
  subfolders: PickedSubfolderDTO[];
  selectedPaths: string[];
}

interface FolderManagerModalProps {
  isOpen: boolean;
  folders: MediaFolderDTO[];
  onClose: () => void;
  onSelectFolder: () => Promise<void>;
  onAddFolderPaths: (paths: string[]) => Promise<void>;
  onScanFolder: (folderId: string) => Promise<void>;
  onCancelScan: (folderId: string) => Promise<void>;
  onToggleFolder: (folderId: string, enabled: boolean) => Promise<void>;
  onRemoveFolder: (folderId: string) => Promise<void>;
}

export const FolderManagerModal: React.FC<FolderManagerModalProps> = ({
  isOpen,
  folders,
  onClose,
  onSelectFolder,
  onAddFolderPaths,
  onScanFolder,
  onCancelScan,
  onToggleFolder,
  onRemoveFolder,
}) => {
  const [busyFolderId, setBusyFolderId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [pickingFolders, setPickingFolders] = useState<boolean>(false);
  const [pendingParentChoice, setPendingParentChoice] = useState<PendingParentChoice | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setPendingParentChoice(null);
      setConfirmRemoveId(null);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleAddKaraokeFolders = async () => {
    if (!window.karaokeAPI?.pickKaraokeFolders) {
      await onSelectFolder();
      return;
    }

    setPickingFolders(true);
    try {
      const res = await window.karaokeAPI.pickKaraokeFolders();
      if (!res.success || res.data.cancelled || res.data.selectedPaths.length === 0) {
        return;
      }

      const { selectedPaths, parentPath, parentName, subfolders } = res.data;
      if (selectedPaths.length === 1 && parentPath && subfolders.length > 0) {
        // Preseleccionar únicamente subcarpetas que contienen archivos multimedia compatibles
        const defaultChecked = subfolders.filter((s) => s.hasMedia).map((s) => s.path);
        setPendingParentChoice({
          parentPath,
          parentName: parentName || parentPath,
          subfolders,
          selectedPaths: defaultChecked,
        });
        return;
      }

      await onAddFolderPaths(selectedPaths);
    } finally {
      setPickingFolders(false);
    }
  };

  const toggleSubfolderSelection = (subPath: string) => {
    setPendingParentChoice((prev) => {
      if (!prev) return null;
      const exists = prev.selectedPaths.includes(subPath);
      return {
        ...prev,
        selectedPaths: exists
          ? prev.selectedPaths.filter((p) => p !== subPath)
          : [...prev.selectedPaths, subPath],
      };
    });
  };

  const allSubfoldersSelected = pendingParentChoice
    ? pendingParentChoice.subfolders.length > 0 &&
      pendingParentChoice.selectedPaths.length === pendingParentChoice.subfolders.length
    : false;

  const handleToggleAllSubfolders = () => {
    setPendingParentChoice((prev) => {
      if (!prev) return null;
      const shouldUncheckAll = prev.selectedPaths.length === prev.subfolders.length;
      return {
        ...prev,
        selectedPaths: shouldUncheckAll ? [] : prev.subfolders.map((s) => s.path),
      };
    });
  };

  const handleConfirmParentFolder = async () => {
    if (!pendingParentChoice) return;
    const pathToAdd = pendingParentChoice.parentPath;
    setPendingParentChoice(null);
    await onAddFolderPaths([pathToAdd]);
  };

  const handleConfirmSubfolders = async () => {
    if (!pendingParentChoice || pendingParentChoice.selectedPaths.length === 0) return;
    const pathsToAdd = [...pendingParentChoice.selectedPaths];
    setPendingParentChoice(null);
    await onAddFolderPaths(pathsToAdd);
  };

  const handleScan = async (folderId: string) => {
    setBusyFolderId(folderId);
    try {
      await onScanFolder(folderId);
    } finally {
      setBusyFolderId(null);
    }
  };

  const handleCancel = async (folderId: string) => {
    await onCancelScan(folderId);
  };

  const handleToggle = async (folderId: string, enabled: boolean) => {
    setBusyFolderId(folderId);
    try {
      await onToggleFolder(folderId, enabled);
    } finally {
      setBusyFolderId(null);
    }
  };

  const handleConfirmRemove = async (folderId: string) => {
    setBusyFolderId(folderId);
    setConfirmRemoveId(null);
    try {
      await onRemoveFolder(folderId);
    } finally {
      setBusyFolderId(null);
    }
  };

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="folder-modal-title">
      <div className="modal-content" style={{ width: '780px', maxWidth: '94vw' }}>
        <div className="modal-header">
          <h2 id="folder-modal-title" style={{ fontSize: '20px', fontWeight: 900 }}>
            Carpetas del Catálogo y Música de Ambiente
          </h2>
          <button
            type="button"
            className="btn btn-icon"
            onClick={onClose}
            aria-label="Cerrar modal"
            style={{ backgroundColor: '#f6efe0' }}
          >
            <X size={20} />
          </button>
        </div>

        <div className="modal-body">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
            <p style={{ fontSize: '15px', color: 'var(--ink-secondary)', fontWeight: 600, flex: 1 }}>
              Agrega una o varias carpetas (con Ctrl+clic / Shift+clic), reescanea o quita carpetas del catálogo. Quitar una carpeta <strong>NUNCA borra tus archivos del disco duro</strong>.
            </p>
            <button
              type="button"
              className="btn btn-surf"
              onClick={handleAddKaraokeFolders}
              disabled={pickingFolders}
              style={{ whiteSpace: 'nowrap' }}
            >
              <FolderPlus size={18} />
              {pickingFolders ? 'Abriendo selector...' : 'Añadir Carpeta(s) de Karaoke'}
            </button>
          </div>

          {pendingParentChoice && (
            <div
              className="katakana-card"
              style={{
                border: '2px solid var(--accent-surf)',
                backgroundColor: '#16202e',
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
                padding: '12px 14px',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
                <div>
                  <div style={{ fontSize: '16px', fontWeight: 800, color: '#f3d285' }}>
                    &quot;{pendingParentChoice.parentName}&quot; contiene {pendingParentChoice.subfolders.length} subcarpeta(s)
                  </div>
                  <div style={{ fontSize: '13px', color: '#cbd5e1', marginTop: '2px' }}>
                    {pendingParentChoice.subfolders.filter((s) => s.hasMedia).length} con archivos multimedia detectados. Elige cómo importarla:
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-compact"
                  onClick={() => setPendingParentChoice(null)}
                >
                  <X size={15} />
                  Cancelar
                </button>
              </div>

              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                <button
                  type="button"
                  className="btn btn-dark btn-compact"
                  onClick={handleConfirmParentFolder}
                >
                  <Folder size={15} />
                  Agregar solo la carpeta padre (escaneo recursivo)
                </button>
                <button
                  type="button"
                  className="btn btn-compact"
                  onClick={handleToggleAllSubfolders}
                >
                  {allSubfoldersSelected ? <Square size={15} /> : <CheckSquare size={15} />}
                  {allSubfoldersSelected ? 'Desmarcar todas' : 'Marcar todas'}
                </button>
                <button
                  type="button"
                  className="btn btn-surf btn-compact"
                  disabled={pendingParentChoice.selectedPaths.length === 0}
                  onClick={handleConfirmSubfolders}
                >
                  <FolderPlus size={15} />
                  Importar seleccionadas ({pendingParentChoice.selectedPaths.length})
                </button>
              </div>

              <div
                style={{
                  maxHeight: '170px',
                  overflowY: 'auto',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px',
                  padding: '6px',
                  borderRadius: '8px',
                  backgroundColor: 'rgba(10, 14, 22, 0.7)',
                  border: '1px solid rgba(201, 160, 80, 0.3)',
                }}
              >
                {pendingParentChoice.subfolders.map((sub) => {
                  const checked = pendingParentChoice.selectedPaths.includes(sub.path);
                  return (
                    <label
                      key={sub.path}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                        padding: '6px 8px',
                        borderRadius: '6px',
                        cursor: 'pointer',
                        backgroundColor: checked ? 'rgba(0, 229, 209, 0.14)' : 'transparent',
                        fontSize: '14px',
                        color: sub.hasMedia ? '#f3efe6' : '#94a3b8',
                      }}
                    >
                      <span style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSubfolderSelection(sub.path)}
                          style={{ width: '16px', height: '16px', accentColor: 'var(--accent-surf)' }}
                        />
                        <Folder size={15} />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 700 }}>
                          {sub.name}
                        </span>
                      </span>
                      <span
                        className="pill"
                        style={{
                          fontSize: '11px',
                          backgroundColor: sub.hasMedia ? 'var(--accent-surf)' : '#334155',
                          color: sub.hasMedia ? '#0b1116' : '#e2e8f0',
                          flexShrink: 0,
                        }}
                      >
                        {sub.hasMedia ? 'Con medios' : 'Sin medios'}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '400px', overflowY: 'auto' }}>
            {folders.length === 0 ? (
              <div
                style={{
                  padding: '32px',
                  textAlign: 'center',
                  border: '2px dashed var(--border-strong)',
                  borderRadius: '10px',
                  color: 'var(--ink-muted)',
                  fontSize: '16px',
                  fontWeight: 700,
                }}
              >
                <Folder size={36} style={{ marginBottom: '8px', opacity: 0.6 }} />
                <p>No hay ninguna carpeta agregada.</p>
              </div>
            ) : (
              folders.map((folder) => {
                const isScanning = folder.scanStatus === 'SCANNING' || busyFolderId === folder.id;
                const isConfirming = confirmRemoveId === folder.id;

                return (
                  <div
                    key={folder.id}
                    className="katakana-card"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '10px',
                      padding: '12px 14px',
                      opacity: folder.enabled ? 1 : 0.65,
                      border: '2px solid var(--ink-piano)',
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontWeight: 800, fontSize: '17px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <Folder size={18} />
                        <span>{folder.displayName}</span>
                        <span
                          className="pill"
                          style={{
                            backgroundColor: folder.category === 'AMBIENT' ? '#0284c7' : 'var(--accent-surf)',
                            color: folder.category === 'AMBIENT' ? '#ffffff' : 'var(--ink-piano)',
                            border: '1px solid var(--ink-piano)',
                          }}
                        >
                          {folder.category === 'AMBIENT' ? 'AMBIENTE MP3' : 'KARAOKE'}
                        </span>
                        {!folder.enabled && (
                          <span className="pill" style={{ backgroundColor: '#555', color: '#fff' }}>
                            OCULTA
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: '13px', color: 'var(--ink-muted)', marginTop: '4px', fontWeight: 600 }}>
                        Estado: {folder.scanStatus}
                        {folder.lastScanCompletedAt
                          ? ` • Último escaneo: ${new Date(folder.lastScanCompletedAt).toLocaleString('es-ES')}`
                          : ''}
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexShrink: 0 }}>
                      {isConfirming ? (
                        <>
                          <button
                            type="button"
                            className="btn btn-danger btn-compact"
                            onClick={() => handleConfirmRemove(folder.id)}
                            disabled={busyFolderId === folder.id}
                          >
                            <Check size={15} />
                            Sí, quitar
                          </button>
                          <button
                            type="button"
                            className="btn btn-compact"
                            onClick={() => setConfirmRemoveId(null)}
                          >
                            No
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="btn btn-compact"
                            onClick={() => handleToggle(folder.id, !folder.enabled)}
                            disabled={isScanning}
                            title={folder.enabled ? 'Ocultar temporalmente' : 'Mostrar en el catálogo'}
                          >
                            {folder.enabled ? <Eye size={15} /> : <EyeOff size={15} />}
                            {folder.enabled ? 'Activa' : 'Oculta'}
                          </button>

                          {folder.scanStatus === 'SCANNING' ? (
                            <button
                              type="button"
                              className="btn btn-compact"
                              onClick={() => handleCancel(folder.id)}
                            >
                              <StopCircle size={15} />
                              Cancelar
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-compact"
                              onClick={() => handleScan(folder.id)}
                              disabled={isScanning}
                            >
                              <RefreshCw size={15} className={isScanning ? 'spin' : ''} />
                              Reescanear
                            </button>
                          )}

                          <button
                            type="button"
                            className="btn btn-danger btn-compact"
                            onClick={() => setConfirmRemoveId(folder.id)}
                            disabled={busyFolderId === folder.id}
                            title="Quitar esta carpeta del programa (tus archivos en disco NO se borran)"
                          >
                            <Trash2 size={15} />
                            Quitar
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-dark" onClick={onClose}>
            Cerrar
          </button>
        </div>
      </div>
    </div>
  );
};
