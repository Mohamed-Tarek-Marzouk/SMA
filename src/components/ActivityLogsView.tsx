import React, { useMemo, useRef, useState } from 'react';
import {
  Download,
  Pause,
  Play,
  Search,
  Trash2,
  Volume2,
} from 'lucide-react';
import {
  formatTimestamp,
  getHazardLabel,
  getModeLabel,
  translations,
} from '../i18n';
import type {
  ActiveView,
  HazardLevel,
  UILanguage,
  VisionEvent,
  VisionMode,
} from '../types';

interface ActivityLogsViewProps {
  uiLang: UILanguage;
  events: VisionEvent[];
  onDeleteEvent: (id: string) => void;
  onNavigate: (view: ActiveView) => void;
}

export default function ActivityLogsView({
  uiLang,
  events,
  onDeleteEvent,
  onNavigate,
}: ActivityLogsViewProps) {
  const t = translations[uiLang].logs;
  const tv = translations[uiLang].vision;

  const [query, setQuery] = useState('');
  const [modeFilter, setModeFilter] = useState<'all' | VisionMode>('all');
  const [hazardFilter, setHazardFilter] = useState<'all' | HazardLevel>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return events.filter((ev) => {
      if (modeFilter !== 'all' && ev.mode !== modeFilter) return false;
      if (hazardFilter !== 'all' && ev.hazardLevel !== hazardFilter) return false;
      if (q) {
        const hay = [
          ev.spokenText,
          ev.details?.sceneSummary || '',
          ev.details?.ocrText || '',
          ev.details?.currencyDetected || '',
        ]
          .join(' ')
          .toLowerCase();
        return hay.includes(q);
      }
      return true;
    });
  }, [events, query, modeFilter, hazardFilter]);

  function togglePlay(ev: VisionEvent) {
    if (!ev.audioUrl) return;
    if (playingId === ev.id && audioRef.current) {
      audioRef.current.pause();
      setPlayingId(null);
      return;
    }
    if (!audioRef.current) {
      audioRef.current = new Audio();
      audioRef.current.onended = () => setPlayingId(null);
      audioRef.current.onerror = () => setPlayingId(null);
    }
    audioRef.current.src = ev.audioUrl;
    audioRef.current
      .play()
      .then(() => setPlayingId(ev.id))
      .catch(() => setPlayingId(null));
  }

  async function handleDelete(id: string) {
    const res = await fetch(`/api/logs/${id}`, { method: 'DELETE' });
    if (res.ok) {
      onDeleteEvent(id);
    }
  }

  function hazardColor(level: string) {
    if (level === 'danger') return 'text-[#F87171]';
    if (level === 'caution') return 'text-[#FCD34D]';
    return 'text-[#24D1A9]';
  }

  return (
    <div className="space-y-6">
      <div className="border-b border-[#2B3740] pb-5">
        <h1 className="text-2xl font-bold text-[#F1F5F9] tracking-tight">
          {t.title}
        </h1>
        <p className="text-sm text-[#94A3B8] mt-1">{t.subtitle}</p>
      </div>

      {/* Filters Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-[#64748B] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.searchPlaceholder}
            className="w-full ps-9 pe-3 py-2 rounded-lg bg-[#1A2126] border border-[#2B3740] text-xs text-[#F1F5F9] placeholder-[#64748B] focus:outline-none focus:border-[#2EA3F2]"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 bg-[#1A2126] border border-[#2B3740] rounded-lg">
            {(
              ['all', 'unified', 'obstacle', 'ocr_currency', 'scene', 'familiar_faces'] as const
            ).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setModeFilter(m)}
                className={`px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  modeFilter === m
                    ? 'bg-[#2EA3F2] text-[#0B1218]'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                {m === 'all' ? t.allModes : getModeLabel(m, uiLang)}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 p-1 bg-[#1A2126] border border-[#2B3740] rounded-lg">
            {(['all', 'safe', 'caution', 'danger'] as const).map((h) => (
              <button
                key={h}
                type="button"
                onClick={() => setHazardFilter(h)}
                className={`px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  hazardFilter === h
                    ? 'bg-[#202930] text-[#F1F5F9]'
                    : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                {h === 'all' ? t.allHazards : getHazardLabel(h, uiLang)}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Table or Empty State */}
      {filtered.length === 0 ? (
        <div className="bg-[#1A2126] border border-[#2B3740] rounded-xl p-12 text-center space-y-3">
          <Volume2 className="w-10 h-10 text-[#2EA3F2]/70 mx-auto" />
          <h3 className="text-base font-bold text-[#F1F5F9]">{t.emptyTitle}</h3>
          <p className="text-xs text-[#94A3B8] max-w-md mx-auto">{t.emptyDesc}</p>
          <button
            type="button"
            onClick={() => onNavigate('vision')}
            className="mt-2 px-4 py-2 rounded-lg bg-[#24D1A9] text-[#0B1218] text-xs font-bold hover:bg-[#3CE0BA] transition-colors cursor-pointer"
          >
            {t.goToVision}
          </button>
        </div>
      ) : (
        <div className="bg-[#1A2126] border border-[#2B3740] rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-start">
              <thead className="bg-[#13191E] text-[#94A3B8] border-b border-[#2B3740]">
                <tr>
                  <th className="py-3 px-4 font-semibold text-start">{t.colTime}</th>
                  <th className="py-3 px-4 font-semibold text-start">{t.colSource}</th>
                  <th className="py-3 px-4 font-semibold text-start">{t.colMode}</th>
                  <th className="py-3 px-4 font-semibold text-start">{t.colHazard}</th>
                  <th className="py-3 px-4 font-semibold text-start">{t.colGuidance}</th>
                  <th className="py-3 px-4 font-semibold text-end">{t.colDistance}</th>
                  <th className="py-3 px-4 font-semibold text-end">{t.colLatency}</th>
                  <th className="py-3 px-4 font-semibold text-end">{t.colAudio}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#2B3740]">
                {filtered.map((ev) => {
                  const expanded = expandedId === ev.id;
                  return (
                    <React.Fragment key={ev.id}>
                      <tr
                        onClick={() => setExpandedId(expanded ? null : ev.id)}
                        className="hover:bg-[#202930]/60 transition-colors cursor-pointer"
                      >
                        <td className="py-3 px-4 font-mono-tabular text-[#94A3B8] whitespace-nowrap">
                          {formatTimestamp(ev.createdAt, uiLang)}
                        </td>
                        <td className="py-3 px-4 font-mono-tabular text-[#CBD5E1] whitespace-nowrap">
                          {ev.source === 'esp32'
                            ? tv.sourceTagEsp
                            : ev.source === 'esp32_sim'
                              ? tv.sourceTagSim
                              : tv.sourceTagWeb}
                        </td>
                        <td className="py-3 px-4 text-[#CBD5E1] whitespace-nowrap">
                          {getModeLabel(ev.mode, uiLang)}
                        </td>
                        <td
                          className={`py-3 px-4 font-bold whitespace-nowrap ${hazardColor(ev.hazardLevel)}`}
                        >
                          {getHazardLabel(ev.hazardLevel, uiLang)}
                        </td>
                        <td className="py-3 px-4 text-[#F1F5F9] max-w-sm truncate">
                          {ev.spokenText}
                        </td>
                        <td className="py-3 px-4 font-mono-tabular text-end text-[#CBD5E1] whitespace-nowrap">
                          {ev.caneDistanceCm !== null
                            ? `${ev.caneDistanceCm} ${tv.cm}`
                            : '—'}
                        </td>
                        <td className="py-3 px-4 font-mono-tabular text-end text-[#94A3B8] whitespace-nowrap">
                          {ev.latencyMs} {tv.ms}
                        </td>
                        <td
                          className="py-3 px-4 text-end whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center gap-2">
                            {ev.audioUrl && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => togglePlay(ev)}
                                  className="p-1.5 rounded-md bg-[#13191E] border border-[#2B3740] text-[#2EA3F2] hover:border-[#2EA3F2] cursor-pointer"
                                  title={tv.playAudio}
                                >
                                  {playingId === ev.id ? (
                                    <Pause className="w-3.5 h-3.5" />
                                  ) : (
                                    <Play className="w-3.5 h-3.5" />
                                  )}
                                </button>
                                <a
                                  href={ev.audioUrl}
                                  download={`${ev.id}.wav`}
                                  className="p-1.5 rounded-md bg-[#13191E] border border-[#2B3740] text-[#CBD5E1] hover:text-white"
                                  title={tv.downloadWav}
                                >
                                  <Download className="w-3.5 h-3.5" />
                                </a>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => handleDelete(ev.id)}
                              className="p-1.5 rounded-md bg-[#13191E] border border-[#2B3740] text-[#94A3B8] hover:text-[#FCA5A5] cursor-pointer"
                              title="Delete"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>

                      {expanded && (
                        <tr className="bg-[#13191E]">
                          <td colSpan={8} className="p-4">
                            <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
                              {ev.imageDataUrl && (
                                <div className="md:col-span-4 rounded-lg overflow-hidden border border-[#2B3740] bg-[#1A2126]">
                                  <img
                                    src={ev.imageDataUrl}
                                    alt="Captured frame"
                                    referrerPolicy="no-referrer"
                                    className="w-full h-44 object-contain"
                                  />
                                </div>
                              )}
                              <div
                                className={`${ev.imageDataUrl ? 'md:col-span-8' : 'md:col-span-12'} space-y-2 text-xs`}
                              >
                                <div className="text-[#F1F5F9] font-semibold">
                                  {ev.spokenText}
                                </div>
                                {ev.details?.sceneSummary && (
                                  <p className="text-[#94A3B8]">
                                    {ev.details.sceneSummary}
                                  </p>
                                )}
                                {ev.details?.ocrText && (
                                  <div className="text-[#CBD5E1] font-mono-tabular bg-[#1A2126] p-2.5 rounded border border-[#2B3740]">
                                    OCR: {ev.details.ocrText}
                                  </div>
                                )}
                                {ev.details?.currencyDetected && (
                                  <div className="text-[#24D1A9] font-semibold">
                                    Currency: {ev.details.currencyDetected}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
