import { useState } from 'react';
import { Upload, X, Check } from 'lucide-react';
import { api } from '../api';
import type { MediaAsset } from '../types';
import { formatBytes } from '../utils/time';

export function MediaPickerModal({
  workspaceId,
  media,
  selectedIds,
  onUploaded,
  onConfirm,
  onClose,
}: {
  workspaceId: string;
  media: MediaAsset[];
  selectedIds: string[];
  onUploaded: (newAssets: MediaAsset[]) => void;
  onConfirm: (ids: string[]) => void;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<string[]>(selectedIds);
  const [uploading, setUploading] = useState(false);
  const [msg, setMsg] = useState('');

  const toggle = (id: string) => {
    setPicked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    setMsg('');
    try {
      const fd = new FormData();
      Array.from(files).forEach((f) => fd.append('files', f));
      const res = await api.upload<{ items: Array<{ asset: MediaAsset; duplicate: boolean }> }>(
        `/api/media/upload?workspaceId=${encodeURIComponent(workspaceId)}`,
        fd
      );
      const fresh = res.items.filter((i) => !i.duplicate).map((i) => i.asset);
      const dupCount = res.items.filter((i) => i.duplicate).length;
      if (fresh.length) onUploaded(fresh);
      setPicked((prev) => Array.from(new Set([...prev, ...res.items.map((i) => i.asset.id)])));
      if (dupCount > 0) setMsg(`${dupCount} duplicate file(s) matched existing SHA-256 hash and were reused.`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 820 }}>
        <div className="modal-head">
          <h3 className="card-title">Select Media</h3>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">
          <label className="dropzone" style={{ display: 'block', padding: 18 }}>
            <input
              type="file"
              multiple
              accept="image/jpeg,image/png,image/gif,image/webp,video/mp4,video/quicktime,video/webm,application/pdf"
              style={{ display: 'none' }}
              onChange={(e) => void handleFiles(e.target.files)}
            />
            <Upload size={18} style={{ color: 'var(--accent)' }} />
            <div style={{ fontWeight: 600, marginTop: 4 }}>
              {uploading ? 'Uploading…' : 'Click to upload images, videos, or PDFs'}
            </div>
            <div className="faint" style={{ fontSize: 11.5 }}>
              SHA-256 duplicate detection automatically reuses identical files.
            </div>
          </label>
          {msg && <div className="alert alert-blue">{msg}</div>}
          {media.length === 0 ? (
            <div className="empty-state">No media assets in this workspace yet.</div>
          ) : (
            <div className="media-grid">
              {media.map((m) => {
                const isSel = picked.includes(m.id);
                return (
                  <div
                    key={m.id}
                    className={`media-tile ${isSel ? 'selected' : ''}`}
                    style={{ cursor: 'pointer', position: 'relative' }}
                    onClick={() => toggle(m.id)}
                  >
                    {isSel && (
                      <span
                        style={{
                          position: 'absolute',
                          top: 6,
                          right: 6,
                          background: 'var(--accent)',
                          color: '#fff',
                          borderRadius: '50%',
                          width: 22,
                          height: 22,
                          display: 'grid',
                          placeItems: 'center',
                          zIndex: 2,
                        }}
                      >
                        <Check size={13} />
                      </span>
                    )}
                    <div className="media-thumb">
                      {m.kind === 'image' ? (
                        <img src={m.url} alt={m.altText || m.filename} />
                      ) : m.kind === 'video' ? (
                        <video src={m.url} muted />
                      ) : (
                        <span className="pill pill-slate">PDF</span>
                      )}
                    </div>
                    <div className="media-meta">
                      <div className="media-name">{m.filename}</div>
                      <div className="faint">{formatBytes(m.sizeBytes)}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <div className="modal-foot">
          <span className="muted">{picked.length} selected</span>
          <div className="row">
            <button className="btn" onClick={onClose}>Cancel</button>
            <button className="btn btn-primary" onClick={() => onConfirm(picked)}>
              Attach Selected
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
