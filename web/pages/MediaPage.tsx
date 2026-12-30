import { useState, type DragEvent } from 'react';
import { Upload, Trash2, Copy, Search } from 'lucide-react';
import { api } from '../api';
import type { MediaAsset, Workspace } from '../types';
import { formatBytes } from '../utils/time';

export function MediaPage({
  workspace,
  media,
  onChanged,
  onToast,
}: {
  workspace: Workspace;
  media: MediaAsset[];
  onChanged: () => void;
  onToast: (msg: string, kind?: 'success' | 'error' | 'info') => void;
}) {
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [search, setSearch] = useState('');
  const [kindFilter, setKindFilter] = useState('all');
  const [editing, setEditing] = useState<MediaAsset | null>(null);
  const [altText, setAltText] = useState('');
  const [tagsRaw, setTagsRaw] = useState('');

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    try {
      const fd = new FormData();
      Array.from(files).forEach((f) => fd.append('files', f));
      const res = await api.upload<{ items: Array<{ asset: MediaAsset; duplicate: boolean }> }>(
        `/api/media/upload?workspaceId=${encodeURIComponent(workspace.id)}`,
        fd
      );
      const dupes = res.items.filter((i) => i.duplicate).length;
      const fresh = res.items.length - dupes;
      onToast(
        `Uploaded ${fresh} new file(s).${dupes ? ` Reused ${dupes} duplicate(s) via SHA-256 detection.` : ''}`,
        dupes && !fresh ? 'info' : 'success'
      );
      onChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Upload failed.', 'error');
    } finally {
      setUploading(false);
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    void handleFiles(e.dataTransfer.files);
  };

  const filtered = media.filter((m) => {
    if (kindFilter !== 'all' && m.kind !== kindFilter) return false;
    if (search.trim()) {
      const q = search.toLowerCase();
      return (
        m.filename.toLowerCase().includes(q) ||
        m.altText.toLowerCase().includes(q) ||
        m.tags.some((t) => t.toLowerCase().includes(q))
      );
    }
    return true;
  });

  const totalBytes = media.reduce((s, m) => s + m.sizeBytes, 0);

  return (
    <div>
      <label
        className={`dropzone ${dragging ? 'dragging' : ''}`}
        style={{ display: 'block' }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <input
          type="file"
          multiple
          accept="image/jpeg,image/png,image/gif,image/webp,video/mp4,video/quicktime,video/webm,application/pdf"
          style={{ display: 'none' }}
          onChange={(e) => void handleFiles(e.target.files)}
        />
        <Upload size={22} style={{ color: 'var(--accent)' }} />
        <div style={{ fontWeight: 700, marginTop: 6 }}>
          {uploading ? 'Streaming upload & computing SHA-256 hash…' : 'Drop images, videos, or PDFs here (or click to browse)'}
        </div>
        <div className="faint" style={{ fontSize: 12, marginTop: 2 }}>
          No artificial upload caps. Magic-byte verified (SVG &amp; executables blocked). Duplicates automatically detected.
        </div>
      </label>

      <div className="row-between mb-3">
        <div className="row">
          <div style={{ position: 'relative' }}>
            <Search size={14} style={{ position: 'absolute', left: 9, top: 10, color: 'var(--text-faint)' }} />
            <input
              className="input"
              style={{ paddingLeft: 30, width: 250 }}
              placeholder="Search filename, alt text, tags…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <select className="select" style={{ width: 130 }} value={kindFilter} onChange={(e) => setKindFilter(e.target.value)}>
            <option value="all">All types</option>
            <option value="image">Images</option>
            <option value="video">Videos</option>
            <option value="document">PDFs</option>
          </select>
        </div>
        <span className="muted" style={{ fontSize: 12.5 }}>
          {media.length} assets · {formatBytes(totalBytes)} total
        </span>
      </div>

      {filtered.length === 0 ? (
        <div className="card empty-state">No media assets match your filter.</div>
      ) : (
        <div className="media-grid">
          {filtered.map((m) => (
            <div key={m.id} className="media-tile">
              <div className="media-thumb">
                {m.kind === 'image' ? (
                  <img src={m.url} alt={m.altText || m.filename} loading="lazy" />
                ) : m.kind === 'video' ? (
                  <video src={m.url} controls muted preload="metadata" />
                ) : (
                  <span className="pill pill-slate">PDF Document</span>
                )}
              </div>
              <div className="media-meta">
                <div className="media-name" title={m.filename}>{m.filename}</div>
                <div className="faint" style={{ fontSize: 11 }}>
                  {formatBytes(m.sizeBytes)}
                  {m.width && m.height ? ` · ${m.width}×${m.height}` : ''}
                </div>
                <div className="faint mono" style={{ fontSize: 10 }} title={`SHA-256: ${m.sha256}`}>
                  #{m.sha256.slice(0, 10)}
                </div>
                <div className="row mt-2" style={{ justifyContent: 'space-between' }}>
                  <button
                    className="btn btn-sm"
                    onClick={() => {
                      setEditing(m);
                      setAltText(m.altText);
                      setTagsRaw(m.tags.join(', '));
                    }}
                  >
                    Alt / Tags
                  </button>
                  <div className="row" style={{ gap: 2 }}>
                    <button
                      className="icon-btn"
                      title="Copy SHA-256 hash"
                      onClick={() => {
                        void navigator.clipboard.writeText(m.sha256);
                        onToast('Copied SHA-256 hash.', 'info');
                      }}
                    >
                      <Copy size={13} />
                    </button>
                    <button
                      className="icon-btn"
                      title="Delete asset"
                      onClick={async () => {
                        if (!window.confirm(`Delete "${m.filename}"?`)) return;
                        try {
                          await api.del(`/api/media/${m.id}`);
                          onToast('Media deleted.', 'success');
                          onChanged();
                        } catch (err) {
                          onToast(err instanceof Error ? err.message : 'Cannot delete.', 'error');
                        }
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {editing && (
        <div className="modal-backdrop" onClick={() => setEditing(null)}>
          <div className="modal modal-sm" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3 className="card-title">Edit Metadata: {editing.filename}</h3>
              <button className="btn btn-sm btn-ghost" onClick={() => setEditing(null)}>Close</button>
            </div>
            <div className="modal-body">
              <div className="field">
                <label>Alt Text (sent to Bluesky, Instagram, Threads, LinkedIn, Pinterest)</label>
                <textarea className="textarea" value={altText} onChange={(e) => setAltText(e.target.value)} />
              </div>
              <div className="field">
                <label>Tags (comma separated)</label>
                <input className="input" value={tagsRaw} onChange={(e) => setTagsRaw(e.target.value)} placeholder="campaign, graphic, reel" />
              </div>
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => setEditing(null)}>Cancel</button>
              <button
                className="btn btn-primary"
                onClick={async () => {
                  try {
                    await api.patch(`/api/media/${editing.id}`, {
                      altText,
                      tags: tagsRaw.split(',').map((s) => s.trim()).filter(Boolean),
                    });
                    setEditing(null);
                    onToast('Metadata updated.', 'success');
                    onChanged();
                  } catch (err) {
                    onToast(err instanceof Error ? err.message : 'Update failed.', 'error');
                  }
                }}
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
