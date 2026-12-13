import React, { useRef, useState } from 'react';
import {
  Camera,
  Package,
  Plus,
  ScanFace,
  Trash2,
  Upload,
  User,
  X,
} from 'lucide-react';
import { formatTimestamp, translations } from '../i18n';
import type { FamiliarProfile, UILanguage } from '../types';

interface FamiliarFacesViewProps {
  uiLang: UILanguage;
  profiles: FamiliarProfile[];
  onProfileAdded: (profile: FamiliarProfile) => void;
  onProfileDeleted: (id: string) => void;
}

export default function FamiliarFacesView({
  uiLang,
  profiles,
  onProfileAdded,
  onProfileDeleted,
}: FamiliarFacesViewProps) {
  const t = translations[uiLang].faces;

  const [name, setName] = useState('');
  const [category, setCategory] = useState<'person' | 'object'>('person');
  const [relationNote, setRelationNote] = useState('');
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);
  const [mimeType, setMimeType] = useState<string>('image/jpeg');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [camOpen, setCamOpen] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  function stopCamera() {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    }
    setCamOpen(false);
  }

  async function openCamera() {
    setErrorMsg(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 640 } },
        audio: false,
      });
      streamRef.current = stream;
      setCamOpen(true);
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
      }, 60);
    } catch {
      setErrorMsg(
        uiLang === 'ar'
          ? 'تعذر فتح الكاميرا. استخدم زر رفع صورة.'
          : 'Could not access camera. Use Upload Photo instead.'
      );
    }
  }

  function snapFromCamera() {
    if (!videoRef.current) return;
    const video = videoRef.current;
    const canvas = document.createElement('canvas');
    const srcSize = Math.min(video.videoWidth || 480, video.videoHeight || 480);
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const sx = ((video.videoWidth || srcSize) - srcSize) / 2;
    const sy = ((video.videoHeight || srcSize) - srcSize) / 2;
    ctx.drawImage(video, sx, sy, srcSize, srcSize, 0, 0, 256, 256);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
    setPreviewDataUrl(dataUrl);
    setMimeType('image/jpeg');
    stopCamera();
  }

  function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setPreviewDataUrl(reader.result);
        setMimeType(file.type || 'image/jpeg');
        setErrorMsg(null);
      }
    };
    reader.readAsDataURL(file);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);

    if (!name.trim() || !previewDataUrl) {
      setErrorMsg(
        uiLang === 'ar'
          ? 'يرجى إدخال الاسم وإضافة صورة مرجعية واضحة.'
          : 'Please enter a name and add a clear reference photo.'
      );
      return;
    }

    setSaving(true);
    try {
      const res = await fetch('/api/faces', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          category,
          relationNote: relationNote.trim(),
          imageBase64: previewDataUrl,
          mimeType,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to save profile');
      }

      onProfileAdded(data as FamiliarProfile);
      setName('');
      setRelationNote('');
      setPreviewDataUrl(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    const res = await fetch(`/api/faces/${id}`, { method: 'DELETE' });
    if (res.ok) {
      onProfileDeleted(id);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#2B3740] pb-5">
        <div>
          <h1 className="text-2xl font-bold text-[#F1F5F9] tracking-tight">
            {t.title}
          </h1>
          <p className="text-sm text-[#94A3B8] mt-1">{t.subtitle}</p>
        </div>
        <div className="text-xs text-[#94A3B8] font-mono-tabular">
          {profiles.length} {t.enrolledCount}
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Enrollment Form (4 cols) */}
        <form
          onSubmit={handleSubmit}
          className="xl:col-span-4 bg-[#1A2126] border border-[#2B3740] rounded-xl p-5 space-y-4"
        >
          <h2 className="text-base font-bold text-[#F1F5F9] flex items-center gap-2">
            <Plus className="w-4 h-4 text-[#24D1A9]" />
            <span>{t.addTitle}</span>
          </h2>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-[#CBD5E1] block">
              {t.nameLabel}
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t.namePlaceholder}
              className="w-full px-3 py-2 rounded-lg bg-[#13191E] border border-[#2B3740] text-sm text-[#F1F5F9] placeholder-[#64748B] focus:outline-none focus:border-[#2EA3F2]"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-[#CBD5E1] block">
              {t.categoryLabel}
            </label>
            <div className="grid grid-cols-2 gap-1 p-1 bg-[#13191E] border border-[#2B3740] rounded-lg">
              <button
                type="button"
                onClick={() => setCategory('person')}
                className={`flex items-center justify-center gap-1.5 py-2 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                  category === 'person'
                    ? 'bg-[#2EA3F2] text-[#0B1218]'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                <User className="w-3.5 h-3.5" />
                <span>{t.person}</span>
              </button>
              <button
                type="button"
                onClick={() => setCategory('object')}
                className={`flex items-center justify-center gap-1.5 py-2 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                  category === 'object'
                    ? 'bg-[#2EA3F2] text-[#0B1218]'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                <Package className="w-3.5 h-3.5" />
                <span>{t.object}</span>
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-[#CBD5E1] block">
              {t.relationLabel}
            </label>
            <input
              type="text"
              value={relationNote}
              onChange={(e) => setRelationNote(e.target.value)}
              placeholder={t.relationPlaceholder}
              className="w-full px-3 py-2 rounded-lg bg-[#13191E] border border-[#2B3740] text-sm text-[#F1F5F9] placeholder-[#64748B] focus:outline-none focus:border-[#2EA3F2]"
            />
          </div>

          <div className="space-y-2">
            <label className="text-xs font-semibold text-[#CBD5E1] block">
              {t.photoLabel}
            </label>

            {camOpen ? (
              <div className="space-y-2">
                <div className="relative aspect-square rounded-lg overflow-hidden bg-[#13191E] border border-[#2B3740]">
                  <video
                    ref={videoRef}
                    playsInline
                    muted
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={snapFromCamera}
                    className="flex-1 py-2 rounded-lg bg-[#24D1A9] text-[#0B1218] text-xs font-bold cursor-pointer"
                  >
                    {t.snapPhoto}
                  </button>
                  <button
                    type="button"
                    onClick={stopCamera}
                    className="px-3 py-2 rounded-lg border border-[#2B3740] text-xs text-[#CBD5E1] cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ) : previewDataUrl ? (
              <div className="relative aspect-square rounded-lg overflow-hidden bg-[#13191E] border border-[#2B3740]">
                <img
                  src={previewDataUrl}
                  alt="Reference preview"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
                <button
                  type="button"
                  onClick={() => setPreviewDataUrl(null)}
                  className="absolute top-2 end-2 p-1.5 rounded-md bg-[#13191E]/90 border border-[#2B3740] text-[#F1F5F9] hover:text-[#FCA5A5] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex flex-col items-center justify-center gap-2 p-4 rounded-lg border border-dashed border-[#394854] bg-[#13191E] text-xs font-semibold text-[#CBD5E1] hover:border-[#2EA3F2] transition-colors cursor-pointer"
                >
                  <Upload className="w-5 h-5 text-[#2EA3F2]" />
                  <span>{t.uploadPhoto}</span>
                </button>
                <button
                  type="button"
                  onClick={openCamera}
                  className="flex flex-col items-center justify-center gap-2 p-4 rounded-lg border border-dashed border-[#394854] bg-[#13191E] text-xs font-semibold text-[#CBD5E1] hover:border-[#24D1A9] transition-colors cursor-pointer"
                >
                  <Camera className="w-5 h-5 text-[#24D1A9]" />
                  <span>{t.snapPhoto}</span>
                </button>
              </div>
            )}

            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={handleUpload}
              className="hidden"
            />
          </div>

          {errorMsg && (
            <div className="p-2.5 rounded-lg border border-[#DC2626]/50 bg-[#DC2626]/10 text-xs text-[#FCA5A5]">
              {errorMsg}
            </div>
          )}

          <button
            type="submit"
            disabled={saving}
            className="w-full py-2.5 rounded-lg bg-[#24D1A9] text-[#0B1218] text-sm font-bold hover:bg-[#3CE0BA] disabled:opacity-50 transition-colors cursor-pointer"
          >
            {saving ? t.saving : t.saveProfile}
          </button>
        </form>

        {/* Profiles Grid (8 cols) */}
        <div className="xl:col-span-8">
          {profiles.length === 0 ? (
            <div className="bg-[#1A2126] border border-[#2B3740] rounded-xl p-12 text-center space-y-3">
              <ScanFace className="w-11 h-11 text-[#2EA3F2]/70 mx-auto" />
              <h3 className="text-base font-bold text-[#F1F5F9]">{t.emptyTitle}</h3>
              <p className="text-xs text-[#94A3B8] max-w-md mx-auto leading-relaxed">
                {t.emptyDesc}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {profiles.map((prof) => (
                <div
                  key={prof.id}
                  className="bg-[#1A2126] border border-[#2B3740] rounded-xl overflow-hidden flex flex-col"
                >
                  <div className="aspect-square bg-[#13191E] overflow-hidden">
                    <img
                      src={prof.imageDataUrl}
                      alt={prof.name}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                    <div>
                      <div className="text-sm font-bold text-[#F1F5F9] truncate">
                        {prof.name}
                      </div>
                      <div className="text-xs text-[#94A3B8] mt-1">
                        {prof.category === 'object' ? t.object : t.person}
                        {prof.relationNote ? ` · ${prof.relationNote}` : ''}
                      </div>
                    </div>
                    <div className="flex items-center justify-between pt-2 border-t border-[#2B3740] text-xs">
                      <span className="text-[#64748B] font-mono-tabular">
                        {formatTimestamp(prof.createdAt, uiLang)}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleDelete(prof.id)}
                        className="flex items-center gap-1 text-[#FCA5A5] hover:text-[#F87171] font-semibold cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{t.delete}</span>
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
