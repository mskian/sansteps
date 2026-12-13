import '@fontsource-variable/geist-mono';
import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useTransition,
} from 'react';
import { createRoot } from 'react-dom/client';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query';
import {
  Activity,
  AlertCircle,
  ArrowDownToLine,
  Award,
  CalendarDays,
  ChartColumn,
  CheckCircle,
  ChevronDown,
  Clock,
  Contrast,
  Database,
  Flame,
  Footprints,
  House,
  Moon,
  RefreshCw,
  Route,
  Smartphone,
  Sun,
  Target,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import './style.css';

/* ============================================================================
   1. TYPES & CONSTANTS
   ============================================================================ */

type ThemeMode = 'dark' | 'amoled' | 'light';
type PageId = 'Home' | 'Analytics' | 'History' | 'Sync';

type Day = {
  date: string;
  steps: number | null;
  distance: number | null;
};

type SyncMeta = ({
  timestamp: string;
} & Record<string, string | number>) | null;

type ActivityData = {
  days: Day[];
  last_sync: SyncMeta;
};

type RawRecord = {
  start: string;
  end: string;
  count: number;
  origin: string;
};

type RawData = {
  date: string;
  records: RawRecord[];
  last_sync: SyncMeta;
};

type SlotBucket = {
  count: number;
  records: number;
  items: RawRecord[];
};

/** Fixed IST offset (+05:30) in milliseconds for fast, allocation-free slot math */
const IST_OFFSET_MS = 330 * 60 * 1000;

/** Quarter-hour row labels used in the GitHub-style 24-hour commit dot grid */
const QUARTER_LABELS = [':00', ':15', ':30', ':45'] as const;

/** Two 12-hour halves covering the complete 12:00 AM – 11:59 PM timeline */
const DAY_HALVES = [
  { id: 'am', title: 'AM', span: '12:00 AM – 11:59 AM', startHour: 0 },
  { id: 'pm', title: 'PM', span: '12:00 PM – 11:59 PM', startHour: 12 },
] as const;

/** Bottom navigation configuration */
const NAV_ITEMS = [
  ['Home', House],
  ['Analytics', ChartColumn],
  ['History', CalendarDays],
  ['Sync', Database],
] as const;

/** Singleton QueryClient configured to avoid unnecessary background CPU wakeups */
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchInterval: 60_000,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: false,
      staleTime: 20_000,
      gcTime: 5 * 60_000,
      retry: 1,
    },
  },
});

/* ============================================================================
   2. FORMATTERS & PURE HELPER FUNCTIONS
   ============================================================================ */

const numberFormat = new Intl.NumberFormat('en-IN', {
  maximumFractionDigits: 2,
});

const compactFormat = new Intl.NumberFormat('en-IN', {
  notation: 'compact',
  maximumFractionDigits: 1,
});

const dateFormat = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'Asia/Kolkata',
});

const timeFormat = new Intl.DateTimeFormat('en-IN', {
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
  timeZone: 'Asia/Kolkata',
});

const dateTimeFormat = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
  timeZone: 'Asia/Kolkata',
});

const fmt = (n: number | null | undefined): string =>
  n == null ? '—' : numberFormat.format(n);

const compact = (n: number): string => compactFormat.format(n);

const stepText = (n: number | null | undefined): string =>
  n == null ? '—' : compact(n);

const humanDate = (isoDate: string): string =>
  dateFormat.format(new Date(`${isoDate}T00:00:00+05:30`));

const clock = (isoTimestamp: string): string =>
  timeFormat.format(new Date(isoTimestamp));

const statusColor = (n: number | null): string => {
  if (n === null) return 'var(--muted)';
  if (n >= 10_000) return 'var(--status-10k)';
  if (n >= 8_000) return 'var(--status-8k)';
  return 'var(--status-low)';
};

const statusLabel = (n: number | null): string => {
  if (n === null) return 'No data';
  if (n >= 10_000) return '10K reached';
  if (n >= 8_000) return '8K reached';
  return 'Below 8K';
};

/** Formats an hour (0..23) as compact 12-hour column label (12, 1..11) */
const hourColumnLabel = (hour24: number): string => {
  const h = hour24 % 12;
  return String(h === 0 ? 12 : h);
};

/** Formats minutes since midnight (0..1439) into 12-hour AM/PM clock text */
const formatMinuteClock = (minutes: number): string => {
  const clamped = Math.max(0, Math.min(1439, minutes));
  const h24 = Math.floor(clamped / 60);
  const mins = clamped % 60;
  const h12 = h24 % 12 || 12;
  const suffix = h24 < 12 ? 'AM' : 'PM';
  return `${h12}:${String(mins).padStart(2, '0')} ${suffix}`;
};

/**
 * Returns the readable 15-minute interval label for slot index 0..95.
 * Slot 0  -> "12:00 AM – 12:15 AM"
 * Slot 95 -> "11:45 PM – 11:59 PM"
 */
const formatSlotRange = (slotIndex: number): string => {
  const startMin = slotIndex * 15;
  const endMin = slotIndex === 95 ? 1439 : (slotIndex + 1) * 15;
  const endLabel =
    endMin === 1440 ? '11:59 PM' : formatMinuteClock(endMin);
  return `${formatMinuteClock(startMin)} – ${endLabel}`;
};

/** Maps a 15-minute slot bucket into GitHub-style intensity levels (0..4) */
const getHeatLevel = (bucket: SlotBucket): 0 | 1 | 2 | 3 | 4 => {
  if (!bucket.records) return 0;
  if (bucket.count < 50) return 1;
  if (bucket.count < 250) return 2;
  if (bucket.count < 700) return 3;
  return 4;
};

const LEVEL_NAMES = ['No activity', 'Light', 'Moderate', 'Active', 'Peak'] as const;

/** Returns friendly app name for Health Connect data origin package IDs */
const formatOrigin = (origin: string): string => {
  const known: Record<string, string> = {
    'com.fitbit.FitbitMobile': 'Fitbit',
    'com.google.android.apps.fitness': 'Google Fit',
    'com.sec.android.app.shealth': 'Samsung Health',
    'com.huami.watch.hmwatchmanager': 'Zepp',
    'com.zepp.zlife': 'Zepp',
    unknown: 'Unknown source',
  };
  if (known[origin]) return known[origin];
  const segment = origin.split('.').at(-1) || origin;
  return segment.charAt(0).toUpperCase() + segment.slice(1);
};

/** Returns current IST calendar date string (YYYY-MM-DD) and current 15-min slot (0..95) */
const getCurrentIstPosition = (): { istDate: string; slotIndex: number } => {
  const istNow = new Date(Date.now() + IST_OFFSET_MS);
  const year = istNow.getUTCFullYear();
  const month = String(istNow.getUTCMonth() + 1).padStart(2, '0');
  const day = String(istNow.getUTCDate()).padStart(2, '0');
  const minutes = istNow.getUTCHours() * 60 + istNow.getUTCMinutes();
  return {
    istDate: `${year}-${month}-${day}`,
    slotIndex: Math.min(95, Math.floor(minutes / 15)),
  };
};

/**
 * Buckets raw step records into all 96 15-minute slots (12:00 AM to 11:59 PM IST).
 * Records spanning multiple 15-minute blocks are distributed proportionally so
 * long continuous walks/runs appear accurately across the full timeline.
 */
const buildTimelineSlots = (records?: RawRecord[]): SlotBucket[] => {
  const slots: SlotBucket[] = Array.from({ length: 96 }, () => ({
    count: 0,
    records: 0,
    items: [],
  }));

  if (!records?.length) return slots;

  for (const record of records) {
    const startMs = Date.parse(record.start);
    if (Number.isNaN(startMs)) continue;

    const istStart = new Date(startMs + IST_OFFSET_MS);
    const startMin =
      istStart.getUTCHours() * 60 +
      istStart.getUTCMinutes() +
      istStart.getUTCSeconds() / 60;

    const endMs = Date.parse(record.end);
    const durationMin =
      !Number.isNaN(endMs) && endMs > startMs ? (endMs - startMs) / 60_000 : 0;
    const endMin = Math.min(1440, startMin + durationMin);

    const startSlot = Math.min(95, Math.max(0, Math.floor(startMin / 15)));
    const endSlot =
      durationMin > 0
        ? Math.min(
            95,
            Math.max(startSlot, Math.floor(Math.max(startMin, endMin - 0.0001) / 15)),
          )
        : startSlot;

    // Fast path: record fits within a single 15-minute slot
    if (startSlot === endSlot) {
      slots[startSlot].count += record.count;
      slots[startSlot].records += 1;
      slots[startSlot].items.push(record);
      continue;
    }

    // Multi-slot path: distribute steps proportionally by overlapped minutes
    const overlaps: { idx: number; weight: number }[] = [];
    let totalWeight = 0;

    for (let idx = startSlot; idx <= endSlot; idx++) {
      const slotStart = idx * 15;
      const slotEnd = slotStart + 15;
      const overlap = Math.max(
        0,
        Math.min(endMin, slotEnd) - Math.max(startMin, slotStart),
      );
      if (overlap > 0) {
        overlaps.push({ idx, weight: overlap });
        totalWeight += overlap;
      }
    }

    if (!overlaps.length || totalWeight <= 0) {
      slots[startSlot].count += record.count;
      slots[startSlot].records += 1;
      slots[startSlot].items.push(record);
      continue;
    }

    // Largest-remainder rounding preserves the exact step sum across slots
    let assigned = 0;
    const shares = overlaps.map(({ idx, weight }) => {
      const exact = (record.count * weight) / totalWeight;
      const floor = Math.floor(exact);
      assigned += floor;
      return { idx, floor, frac: exact - floor };
    });

    let remainder = record.count - assigned;
    shares
      .slice()
      .sort((a, b) => b.frac - a.frac)
      .forEach((share) => {
        if (remainder > 0) {
          share.floor += 1;
          remainder -= 1;
        }
      });

    for (const share of shares) {
      slots[share.idx].count += share.floor;
      slots[share.idx].records += 1;
      slots[share.idx].items.push(record);
    }
  }

  return slots;
};

/* ============================================================================
   3. REUSABLE UI COMPONENTS
   ============================================================================ */

/** Compact KPI card with optional icon and accent tone */
const Tile = memo(function Tile({
  label,
  value,
  sublabel,
  icon,
  tone = 'emerald',
}: {
  label: string;
  value: string;
  sublabel?: string;
  icon?: React.ReactNode;
  tone?: 'emerald' | 'sky' | 'amber' | 'coral';
}) {
  return (
    <div className="panel tile">
      <div className="tile-head">
        {icon && <span className={`tile-icon tone-${tone}`}>{icon}</span>}
        <span className="muted text-xs font-medium">{label}</span>
      </div>
      <p className="tile-value tabular-nums">{value}</p>
      {sublabel && <p className="muted text-[11px] mt-1">{sublabel}</p>}
    </div>
  );
});

/** Circular daily step ring with 8K milestone marker and goal progress cards */
const GoalRing = memo(function GoalRing({ today }: { today?: Day }) {
  const steps = today?.steps ?? null;
  const progress = Math.min(Math.max((steps ?? 0) / 10_000, 0), 1);
  const accent = statusColor(steps);
  const pct = steps === null ? null : Math.round((steps / 10_000) * 100);

  // 80% (8,000 steps) clockwise from 12 o'clock (-90deg) lands at 198deg (1.1 * PI)
  const milestoneX = 60 + 51 * Math.cos(1.1 * Math.PI);
  const milestoneY = 60 + 51 * Math.sin(1.1 * Math.PI);

  return (
    <section className="panel text-center">
      <p className="muted text-xs flex items-center justify-center gap-2 tracking-wide">
        <CalendarDays size={14} className="text-[var(--accent)]" />
        <span>TODAY · {today ? humanDate(today.date) : '—'}</span>
      </p>

      <div
        className="ring-wrap mx-auto my-5"
        role="img"
        aria-label={
          steps === null
            ? 'No step data recorded today'
            : `${fmt(steps)} of 10,000 steps (${pct}%)`
        }
      >
        <svg viewBox="0 0 120 120" className="block w-full h-full" aria-hidden="true">
          {/* Background track */}
          <circle
            cx="60"
            cy="60"
            r="51"
            fill="none"
            stroke="var(--ring-track)"
            strokeWidth="7.5"
          />
          {/* Animated progress arc */}
          <circle
            cx="60"
            cy="60"
            r="51"
            pathLength="100"
            fill="none"
            stroke={accent}
            strokeWidth="7.5"
            strokeLinecap="round"
            strokeDasharray="100"
            strokeDashoffset={100 - progress * 100}
            transform="rotate(-90 60 60)"
            className="ring-arc"
          />
          {/* 8K goal milestone tick */}
          <circle
            cx={milestoneX}
            cy={milestoneY}
            r="2.4"
            fill="var(--text)"
            stroke="var(--panel)"
            strokeWidth="1.2"
          />
        </svg>

        <div
          className="absolute inset-0 flex flex-col items-center justify-center gap-1 leading-none"
          aria-hidden="true"
        >
          <span className="muted text-[11px] tracking-[0.18em]">STEPS</span>
          <strong className="ring-count tabular-nums">{stepText(steps)}</strong>
          <span className="muted text-xs">of 10K goal</span>
          <span className="ring-pct tabular-nums" style={{ color: accent }}>
            {pct === null ? '—' : `${pct}%`}
          </span>
        </div>
      </div>

      <div className="status-pill" style={{ color: accent }}>
        <Footprints size={16} />
        <span>{statusLabel(steps)}</span>
      </div>

      {steps === null ? (
        <p className="muted text-xs mt-3">
          Push activity from Health Connect to start tracking today.
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-2.5 mt-4 text-left">
          {[8_000, 10_000].map((goal) => {
            const reached = steps >= goal;
            const remaining = Math.max(0, goal - steps);
            const ratio = Math.min(100, (steps / goal) * 100);
            const barColor =
              goal === 10_000 ? 'var(--status-10k)' : 'var(--status-8k)';

            return (
              <div key={goal} className="goal-card">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="muted flex items-center gap-1.5">
                    {reached ? (
                      <CheckCircle size={14} style={{ color: barColor }} />
                    ) : (
                      <Target size={14} className="text-[var(--muted)]" />
                    )}
                    {compact(goal)} goal
                  </span>
                  <span
                    className="text-[11px] font-medium tabular-nums"
                    style={{ color: reached ? barColor : 'var(--muted)' }}
                  >
                    {Math.round(ratio)}%
                  </span>
                </div>

                <p
                  className="font-semibold text-sm mt-1.5 tabular-nums"
                  title={`${fmt(remaining)} steps remaining`}
                >
                  {reached ? 'Reached' : `${compact(remaining)} left`}
                </p>

                <div className="mini-bar" aria-hidden="true">
                  <div
                    className="mini-bar-fill"
                    style={{ width: `${ratio}%`, backgroundColor: barColor }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
});

/**
 * Today's Step Timeline — Full 12:00 AM to 11:59 PM GitHub-style commit dot UI.
 * Displays 24 hour columns x 4 quarter-hour rows (:00, :15, :30, :45),
 * split into responsive AM + PM halves that sit side-by-side on desktop and stack on mobile.
 */
const RawTimeline = memo(function RawTimeline({
  data,
  pending,
  error,
}: {
  data?: RawData;
  pending: boolean;
  error: boolean;
}) {
  const [limit, setLimit] = useState(25);
  const [selectedSlot, setSelectedSlot] = useState<number | null>(null);
  const [nowPos, setNowPos] = useState(() => getCurrentIstPosition());

  // Reset UI selection when the date rolls over
  useEffect(() => {
    setSelectedSlot(null);
    setLimit(25);
  }, [data?.date]);

  // Lightweight 60s tick to keep the current IST "Now" dot indicator fresh
  useEffect(() => {
    const id = window.setInterval(() => {
      setNowPos(getCurrentIstPosition());
    }, 60_000);
    return () => window.clearInterval(id);
  }, []);

  // Build all 96 15-minute buckets (12:00 AM through 11:59 PM IST)
  const slots = useMemo(
    () => buildTimelineSlots(data?.records),
    [data?.records],
  );

  // Derived summary metrics for the timeline header strip
  const summary = useMemo(() => {
    let activeBlocks = 0;
    let amSteps = 0;
    let pmSteps = 0;
    let peakIdx = -1;
    let peakSteps = 0;

    for (let i = 0; i < slots.length; i++) {
      const bucket = slots[i];
      if (bucket.records > 0) activeBlocks += 1;
      if (i < 48) amSteps += bucket.count;
      else pmSteps += bucket.count;

      if (bucket.count > peakSteps) {
        peakSteps = bucket.count;
        peakIdx = i;
      }
    }

    return {
      activeBlocks,
      amSteps,
      pmSteps,
      totalRaw: amSteps + pmSteps,
      peakIdx,
      peakSteps,
    };
  }, [slots]);

  // Determine if the timeline represents today (IST) so future slots can be softly distinguished
  const isToday = !data?.date || data.date === nowPos.istDate;
  const activeNowSlot = isToday ? nowPos.slotIndex : -1;

  // Stable click handler via data-slot attribute (avoids creating 96 inline closures per render)
  const handleDotClick = useCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    const idx = Number(e.currentTarget.dataset.slot);
    if (!Number.isNaN(idx)) {
      setSelectedSlot((prev) => (prev === idx ? null : idx));
    }
  }, []);

  const selectedBucket = selectedSlot !== null ? slots[selectedSlot] : null;
  const selectedLevel = selectedBucket ? getHeatLevel(selectedBucket) : 0;
  const isSelectedFuture =
    selectedSlot !== null && isToday && selectedSlot > activeNowSlot;

  return (
    <section className="panel mt-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="section-title">
            <Activity size={19} />
            <span>Today’s step timeline</span>
          </h2>
          <p className="muted text-xs mt-1">
            Full 24-hour GitHub activity map · 12:00 AM – 11:59 PM IST
          </p>
        </div>

        <span className="pill-badge tabular-nums">
          <Clock size={12} />
          {summary.activeBlocks} / 96 active
        </span>
      </div>

      {pending ? (
        <div className="state-box mt-4">
          <RefreshCw size={16} className="animate-spin text-[var(--accent)]" />
          <span>Loading 24-hour timeline…</span>
        </div>
      ) : error && !data ? (
        <div className="state-box state-error mt-4">
          <AlertCircle size={16} />
          <span>Unable to load timeline. Tap refresh to retry.</span>
        </div>
      ) : (
        <>
          {/* Quick summary strip */}
          <div className="timeline-stats mt-4">
            <div className="timeline-stat">
              <span className="muted">Raw total</span>
              <strong className="tabular-nums">
                {summary.totalRaw ? `${compact(summary.totalRaw)} steps` : '—'}
              </strong>
            </div>
            <div className="timeline-stat">
              <span className="muted">Peak 15m</span>
              <strong className="tabular-nums">
                {summary.peakIdx >= 0
                  ? `${compact(summary.peakSteps)} · ${formatMinuteClock(summary.peakIdx * 15)}`
                  : '—'}
              </strong>
            </div>
            <div className="timeline-stat">
              <span className="muted">Records</span>
              <strong className="tabular-nums">
                {fmt(data?.records.length ?? 0)}
              </strong>
            </div>
          </div>

          {/* Responsive GitHub-style 24h Commit Dot Grid (AM + PM halves) */}
          <div
            className="timeline-halves mt-4"
            role="group"
            aria-label="Today's 24-hour step activity from 12:00 AM to 11:59 PM in 15-minute blocks"
          >
            {DAY_HALVES.map((half) => {
              const halfTotal = half.id === 'am' ? summary.amSteps : summary.pmSteps;

              return (
                <div key={half.id} className="half-block">
                  <div className="half-header">
                    <span className="half-title">
                      <strong>{half.title}</strong>
                      <span className="muted">{half.span}</span>
                    </span>
                    <span className="half-total tabular-nums">
                      {halfTotal > 0 ? `${compact(halfTotal)} steps` : '0 steps'}
                    </span>
                  </div>

                  {/* 13-column CSS Grid: 1 quarter-axis column + 12 hour columns */}
                  <div className="gh-matrix">
                    {/* Top-left corner spacer */}
                    <span className="gh-corner" aria-hidden="true" />

                    {/* 12 Hour column headers */}
                    {Array.from({ length: 12 }, (_, hOffset) => {
                      const hour24 = half.startHour + hOffset;
                      return (
                        <span
                          key={`h-${hour24}`}
                          className="gh-hour-label tabular-nums"
                          aria-hidden="true"
                        >
                          {hourColumnLabel(hour24)}
                        </span>
                      );
                    })}

                    {/* 4 Quarter-hour rows (:00, :15, :30, :45) x 12 hours */}
                    {QUARTER_LABELS.map((qLabel, qIdx) => (
                      <React.Fragment key={`${half.id}-q-${qIdx}`}>
                        <span className="gh-quarter-label tabular-nums" aria-hidden="true">
                          {qLabel}
                        </span>

                        {Array.from({ length: 12 }, (_, hOffset) => {
                          const hour24 = half.startHour + hOffset;
                          const slotIdx = hour24 * 4 + qIdx;
                          const bucket = slots[slotIdx];
                          const level = getHeatLevel(bucket);
                          const isNow = slotIdx === activeNowSlot;
                          const isFuture = isToday && slotIdx > activeNowSlot;
                          const isSelected = selectedSlot === slotIdx;
                          const label = formatSlotRange(slotIdx);

                          return (
                            <button
                              key={slotIdx}
                              type="button"
                              data-slot={slotIdx}
                              onClick={handleDotClick}
                              aria-pressed={isSelected}
                              aria-label={`${label}: ${
                                bucket.records
                                  ? `${fmt(bucket.count)} steps, ${bucket.records} records`
                                  : isFuture
                                    ? 'Upcoming interval'
                                    : 'No recorded activity'
                              }`}
                              title={`${label} · ${
                                bucket.records
                                  ? `${fmt(bucket.count)} steps (${bucket.records} rec)`
                                  : isFuture
                                    ? 'Upcoming'
                                    : 'No activity'
                              }`}
                              className={`gh-dot level-${level}${isNow ? ' is-now' : ''}${isFuture && level === 0 ? ' is-future' : ''}`}
                            />
                          );
                        })}
                      </React.Fragment>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Heatmap legend + Current slot key */}
          <div className="activity-legend">
            {isToday && (
              <span className="legend-now">
                <span className="legend-dot level-0 is-now" />
                Now ({formatMinuteClock(activeNowSlot * 15)})
              </span>
            )}
            <div className="legend-scale">
              <span>Less</span>
              {[0, 1, 2, 3, 4].map((lvl) => (
                <span
                  key={lvl}
                  className={`legend-dot level-${lvl}`}
                  title={LEVEL_NAMES[lvl]}
                />
              ))}
              <span>More</span>
            </div>
          </div>

          {/* Selected 15-minute slot detail inspector */}
          <div className="activity-detail" aria-live="polite">
            {selectedSlot === null || !selectedBucket ? (
              <div className="flex items-center gap-2 muted text-xs">
                <Clock size={14} className="shrink-0 text-[var(--accent)]" />
                <span>
                  Tap any dot above to inspect its 15-minute window between 12:00 AM and 11:59 PM.
                </span>
              </div>
            ) : (
              <>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <strong className="text-xs sm:text-sm tabular-nums">
                      {formatSlotRange(selectedSlot)}
                    </strong>
                    <span className={`level-chip level-chip-${selectedLevel}`}>
                      {isSelectedFuture && selectedBucket.records === 0
                        ? 'Upcoming'
                        : LEVEL_NAMES[selectedLevel]}
                    </span>
                  </div>
                  <p className="muted text-xs mt-1">
                    {selectedBucket.records
                      ? `${fmt(selectedBucket.records)} ${selectedBucket.records === 1 ? 'record' : 'records'} · ${[
                          ...new Set(selectedBucket.items.map((r) => formatOrigin(r.origin))),
                        ].join(', ')}`
                      : isSelectedFuture
                        ? 'Later today · no data yet'
                        : 'No recorded activity in this 15-minute slot'}
                  </p>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <strong className="text-sm sm:text-base tabular-nums text-[var(--accent)]">
                    {selectedBucket.records ? `${fmt(selectedBucket.count)} steps` : '—'}
                  </strong>
                  <button
                    type="button"
                    className="icon-btn-sm"
                    aria-label="Clear selected block"
                    onClick={() => setSelectedSlot(null)}
                  >
                    <X size={15} />
                  </button>
                </div>
              </>
            )}
          </div>

          {/* Raw recorded intervals list */}
          <div className="mt-4">
            <div className="flex items-center justify-between gap-2 mb-2">
              <p className="muted text-xs">
                Recorded intervals · separate from daily totals
              </p>
              <span className="muted text-[11px] tabular-nums">
                Showing {Math.min(limit, data?.records.length ?? 0)} of{' '}
                {fmt(data?.records.length ?? 0)}
              </span>
            </div>

            {!data?.records.length ? (
              <p className="muted text-xs py-3">No raw intervals synced yet today.</p>
            ) : (
              <div className="timeline-list">
                {data.records.slice(0, limit).map((record, i) => {
                  const rowLevel =
                    record.count < 50
                      ? 1
                      : record.count < 250
                        ? 2
                        : record.count < 700
                          ? 3
                          : 4;

                  return (
                    <div className="timeline-row" key={`${record.start}-${i}`}>
                      <span className={`timeline-dot level-${rowLevel}`} />
                      <div className="min-w-0">
                        <strong className="block truncate tabular-nums">
                          {clock(record.start)} – {clock(record.end)}
                        </strong>
                        <p className="muted text-[11px] flex items-center gap-1 mt-0.5">
                          <Smartphone size={11} className="shrink-0" />
                          <span className="truncate">{formatOrigin(record.origin)}</span>
                        </p>
                      </div>
                      <strong className="tabular-nums text-right">
                        {compact(record.count)}{' '}
                        <span className="muted font-normal text-[11px]">steps</span>
                      </strong>
                    </div>
                  );
                })}
              </div>
            )}

            {limit < (data?.records.length ?? 0) && (
              <button
                type="button"
                className="load-more-btn mt-3 w-full"
                onClick={() => setLimit((prev) => prev + 30)}
              >
                <ChevronDown size={15} />
                <span>Show more records</span>
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
});

/** Analytics tab — isolated with memo so theme/other state changes don't redraw charts */
const AnalyticsView = memo(function AnalyticsView({
  days,
  todayDate,
}: {
  days: Day[];
  todayDate?: string;
}) {
  const [period, setPeriod] = useState<7 | 14 | 30>(30);
  const [metric, setMetric] = useState<'steps' | 'distance'>('steps');

  const stats = useMemo(() => {
    const selected = days.slice(-period);
    const known = selected.filter((d) => d.steps !== null);
    const totalSteps = known.reduce((sum, d) => sum + (d.steps ?? 0), 0);
    const distances = selected.filter((d) => d.distance !== null);
    const totalKm = distances.reduce((sum, d) => sum + (d.distance ?? 0), 0);
    const completed = known.filter((d) => d.date !== todayDate);
    const avgCompleted = completed.length
      ? Math.round(
          completed.reduce((sum, d) => sum + (d.steps ?? 0), 0) / completed.length,
        )
      : null;
    const reached8k = known.filter((d) => (d.steps ?? 0) >= 8_000).length;
    const reached10k = known.filter((d) => (d.steps ?? 0) >= 10_000).length;

    return {
      selected,
      knownCount: known.length,
      totalSteps,
      distanceCount: distances.length,
      totalKm,
      avgCompleted,
      reached8k,
      reached10k,
    };
  }, [days, period, todayDate]);

  return (
    <>
      <div className="flex flex-wrap justify-between items-center gap-3 mb-3">
        <h2 className="section-title">
          <ChartColumn size={19} />
          <span>Activity overview</span>
        </h2>

        <div className="segmented" role="group" aria-label="Select time range">
          {([7, 14, 30] as const).map((p) => (
            <button
              key={p}
              type="button"
              className={p === period ? 'active' : ''}
              onClick={() => setPeriod(p)}
            >
              {p}D
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Tile
          label="Total steps"
          value={stats.knownCount ? compact(stats.totalSteps) : '—'}
          icon={<Footprints size={15} />}
          tone="emerald"
        />
        <Tile
          label="Total distance"
          value={stats.distanceCount ? `${fmt(stats.totalKm)} km` : '—'}
          icon={<Route size={15} />}
          tone="sky"
        />
        <Tile
          label="Avg. completed"
          value={stepText(stats.avgCompleted)}
          icon={<TrendingUp size={15} />}
          tone="amber"
        />
        <Tile
          label="8K / 10K days"
          value={`${stats.reached8k} / ${stats.reached10k}`}
          icon={<Award size={15} />}
          tone="coral"
        />
      </div>

      <section className="panel mt-3">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-5">
          <div className="segmented" role="group" aria-label="Select chart metric">
            <button
              type="button"
              className={metric === 'steps' ? 'active' : ''}
              onClick={() => setMetric('steps')}
            >
              Steps
            </button>
            <button
              type="button"
              className={metric === 'distance' ? 'active' : ''}
              onClick={() => setMetric('distance')}
            >
              Distance
            </button>
          </div>
          <span className="muted text-[11px] tabular-nums">
            {stats.knownCount} / {period} days logged
          </span>
        </div>

        <ResponsiveContainer width="100%" height={280}>
          <BarChart data={stats.selected} margin={{ top: 8, right: 6, left: -6, bottom: 0 }}>
            <CartesianGrid
              vertical={false}
              stroke="var(--line)"
              strokeDasharray="3 4"
              opacity={0.65}
            />
            <XAxis
              dataKey="date"
              tickFormatter={(v: string) => `${v.slice(8)}/${v.slice(5, 7)}`}
              stroke="var(--muted)"
              tickLine={false}
              axisLine={{ stroke: 'var(--line)' }}
            />
            <YAxis
              stroke="var(--muted)"
              width={62}
              tickLine={false}
              axisLine={false}
              domain={[
                0,
                metric === 'steps'
                  ? (max: number) => Math.max(10_000, max)
                  : 'auto',
              ]}
              tickFormatter={(v: number) =>
                metric === 'steps' ? compact(v) : `${fmt(v)} km`
              }
            />
            <Tooltip
              cursor={{ fill: 'var(--line)', opacity: 0.3 }}
              contentStyle={{
                background: 'var(--panel-elevated)',
                border: '1px solid var(--line-strong)',
                color: 'var(--text)',
                borderRadius: 12,
              }}
              itemStyle={{ color: 'var(--text)' }}
              labelStyle={{ color: 'var(--muted)', marginBottom: 4 }}
              labelFormatter={(v) => humanDate(String(v))}
              formatter={(v) => [
                typeof v === 'number'
                  ? `${fmt(v)} ${metric === 'distance' ? 'km' : 'steps'}`
                  : 'No data',
                metric === 'distance' ? 'Distance' : 'Steps',
              ]}
            />
            {metric === 'steps' && (
              <>
                <ReferenceLine
                  y={8_000}
                  stroke="var(--status-8k)"
                  strokeDasharray="4 4"
                  strokeOpacity={0.85}
                />
                <ReferenceLine
                  y={10_000}
                  stroke="var(--status-10k)"
                  strokeDasharray="4 4"
                  strokeOpacity={0.9}
                />
              </>
            )}
            <Bar
              dataKey={metric}
              isAnimationActive={false}
              maxBarSize={32}
              radius={[5, 5, 0, 0]}
            >
              {stats.selected.map((d) => (
                <Cell
                  key={d.date}
                  fill={metric === 'steps' ? statusColor(d.steps) : 'var(--sky)'}
                />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>

        <p className="muted text-xs mt-3">
          Step average excludes today and missing days. Totals include today.
        </p>
      </section>
    </>
  );
});

/** 30-Day History tab — calendar heat tiles + tabular breakdown */
const HistoryView = memo(function HistoryView({ days }: { days: Day[] }) {
  const reversedDays = useMemo(() => [...days].reverse(), [days]);

  return (
    <section className="panel">
      <div className="flex items-center justify-between gap-2 mb-4">
        <h2 className="section-title">
          <CalendarDays size={19} />
          <span>30-day history</span>
        </h2>
        <span className="muted text-xs tabular-nums">{days.length} days</span>
      </div>

      {/* Compact calendar heatmap strip */}
      <div className="grid grid-cols-7 gap-1.5 mb-5">
        {days.map((d) => {
          const badgeTone =
            d.steps === null
              ? 'none'
              : d.steps >= 10_000
                ? '10k'
                : d.steps >= 8_000
                  ? '8k'
                  : 'low';

          return (
            <div
              key={d.date}
              title={`${humanDate(d.date)}: ${fmt(d.steps)} steps`}
              className={`history-chip tone-${badgeTone} tabular-nums`}
            >
              {d.date.slice(8)}
            </div>
          );
        })}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr>
              <th>Date</th>
              <th>Steps</th>
              <th>KM</th>
              <th>Goal</th>
            </tr>
          </thead>
          <tbody>
            {reversedDays.map((d) => (
              <tr key={d.date}>
                <td>{humanDate(d.date)}</td>
                <td className="font-semibold">{stepText(d.steps)}</td>
                <td className="muted">{fmt(d.distance)}</td>
                <td>
                  <span
                    className="goal-tag"
                    style={{ color: statusColor(d.steps) }}
                  >
                    {statusLabel(d.steps)}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
});

/** Sync status tab — Daily JSON bulk sync & Raw steps sync metadata */
const SyncView = memo(function SyncView({
  dailySync,
  rawSync,
}: {
  dailySync: SyncMeta;
  rawSync: SyncMeta;
}) {
  const renderMetaValue = (key: string, value: string | number) => {
    if (key === 'timestamp') {
      return dateTimeFormat.format(new Date(String(value)));
    }
    return typeof value === 'number' ? fmt(value) : String(value);
  };

  return (
    <div className="grid gap-4">
      <section className="panel">
        <h2 className="section-title mb-2">
          <Database size={19} />
          <span>Daily sync status</span>
        </h2>
        <p className="muted text-xs mb-4">
          Manual 30-day bulk sync · JSON — send a manual sync from your Android app, then refresh.
        </p>

        {dailySync ? (
          Object.entries(dailySync).map(([k, v]) => (
            <div className="sync-row" key={k}>
              <span className="capitalize muted flex items-center gap-2">
                {k === 'timestamp' ? (
                  <Clock size={15} className="text-[var(--accent)]" />
                ) : k === 'inserted' ? (
                  <ArrowDownToLine size={15} className="text-[var(--accent)]" />
                ) : (
                  <CheckCircle size={15} className="text-[var(--accent)]" />
                )}
                {k}
              </span>
              <span className="font-medium tabular-nums">
                {renderMetaValue(k, v)}
              </span>
            </div>
          ))
        ) : (
          <p className="muted text-xs">No successful daily sync recorded yet.</p>
        )}
      </section>

      <section className="panel">
        <h2 className="section-title mb-3">
          <Activity size={19} />
          <span>Raw steps sync</span>
        </h2>

        {rawSync ? (
          Object.entries(rawSync).map(([k, v]) => (
            <div className="sync-row" key={k}>
              <span className="capitalize muted flex items-center gap-2">
                {k === 'timestamp' ? (
                  <Clock size={15} className="text-[var(--accent)]" />
                ) : (
                  <CheckCircle size={15} className="text-[var(--accent)]" />
                )}
                {k}
              </span>
              <span className="font-medium tabular-nums">
                {renderMetaValue(k, v)}
              </span>
            </div>
          ))
        ) : (
          <p className="muted text-xs">No raw sync recorded today.</p>
        )}
      </section>
    </div>
  );
});

/* ============================================================================
   4. MAIN APPLICATION SHELL
   ============================================================================ */

function App() {
  const [page, setPage] = useState<PageId>('Home');
  const [, startTransition] = useTransition();
  const [theme, setTheme] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem('theme');
    return saved === 'amoled' || saved === 'light' ? saved : 'dark';
  });

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, [page]);

  const activityQuery = useQuery<ActivityData>({
    queryKey: ['activity'],
    queryFn: async () => {
      const res = await fetch('/api/activity');
      if (!res.ok) throw new Error('Unable to load activity');
      return res.json();
    },
  });

  const rawQuery = useQuery<RawData>({
    queryKey: ['raw'],
    queryFn: async () => {
      const res = await fetch('/api/raw');
      if (!res.ok) throw new Error('Unable to load timeline');
      return res.json();
    },
  });

  const refreshing = activityQuery.isFetching || rawQuery.isFetching;

  const handleRefresh = useCallback(() => {
    void Promise.all([activityQuery.refetch(), rawQuery.refetch()]);
  }, [activityQuery, rawQuery]);

  const cycleTheme = useCallback(() => {
    setTheme((prev) => {
      const next: ThemeMode =
        prev === 'dark' ? 'amoled' : prev === 'amoled' ? 'light' : 'dark';
      localStorage.setItem('theme', next);
      return next;
    });
  }, []);

  const days = activityQuery.data?.days ?? [];
  const today = days.at(-1);

  // Memoized 8K+ streak calculation
  const streak = useMemo(() => {
    let count = 0;
    for (let i = days.length - 1; i >= 0; i--) {
      const d = days[i];
      const steps = d.steps ?? 0;
      if (i === days.length - 1 && steps < 8_000) continue;
      if (steps < 8_000) break;
      count += 1;
    }
    return count;
  }, [days]);

  const themeLabel =
    theme === 'dark' ? 'Dark' : theme === 'amoled' ? 'AMOLED' : 'Light';

  return (
    <main className="shell">
      {/* Top App Bar */}
      <header className="topbar">
        <div className="flex items-center gap-3 min-w-0">
          <div className="brand-badge" aria-hidden="true">
            <Footprints size={22} />
          </div>
          <div className="min-w-0">
            <h1 className="brand-title">SanSteps</h1>
            <p className="muted text-[11px] tracking-wider">
              DAILY MOVEMENT · IST
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            className="action-btn"
            aria-label={`Switch theme (current: ${themeLabel})`}
            title={`Theme: ${themeLabel}`}
            onClick={cycleTheme}
          >
            {theme === 'light' ? (
              <Sun size={18} />
            ) : theme === 'amoled' ? (
              <Contrast size={18} />
            ) : (
              <Moon size={18} />
            )}
            <span className="hidden sm:inline text-xs">{themeLabel}</span>
          </button>

          <button
            type="button"
            className="action-btn"
            aria-label="Refresh activity"
            title="Refresh activity"
            disabled={refreshing}
            onClick={handleRefresh}
          >
            <RefreshCw size={18} className={refreshing ? 'animate-spin' : ''} />
          </button>
        </div>
      </header>

      {/* Live Sync Status Strip */}
      <div className="sync-note" role="status">
        <span
          className={`sync-indicator ${
            activityQuery.isError
              ? 'is-error'
              : refreshing
                ? 'is-busy'
                : 'is-ok'
          }`}
        />
        <span>
          {refreshing
            ? 'Refreshing activity…'
            : activityQuery.isError
              ? 'Refresh failed — tap refresh to retry.'
              : activityQuery.dataUpdatedAt
                ? `Updated ${new Date(activityQuery.dataUpdatedAt).toLocaleTimeString('en-IN', {
                    timeZone: 'Asia/Kolkata',
                  })} IST`
                : 'Waiting for activity'}
        </span>
      </div>

      {/* Main Content Area */}
      {activityQuery.isPending ? (
        <section className="panel state-box">
          <RefreshCw size={18} className="animate-spin text-[var(--accent)]" />
          <span>Loading activity…</span>
        </section>
      ) : activityQuery.isError && !activityQuery.data ? (
        <section className="panel state-box state-error justify-between">
          <span className="flex items-center gap-2">
            <AlertCircle size={18} />
            Unable to load activity.
          </span>
          <button
            type="button"
            className="active"
            onClick={() => activityQuery.refetch()}
          >
            Retry
          </button>
        </section>
      ) : (
        <>
          {page === 'Home' && (
            <>
              <GoalRing today={today} />

              <div className="grid grid-cols-2 gap-3 mt-3">
                <Tile
                  label="Today’s distance"
                  value={today?.distance == null ? '—' : `${fmt(today.distance)} km`}
                  icon={<Route size={16} />}
                  tone="sky"
                />
                <Tile
                  label="Goal streak"
                  value={`${streak} ${streak === 1 ? 'day' : 'days'}`}
                  sublabel="8K+ daily target"
                  icon={<Flame size={16} />}
                  tone="coral"
                />
              </div>

              <RawTimeline
                data={rawQuery.data}
                pending={rawQuery.isPending}
                error={rawQuery.isError}
              />
            </>
          )}

          {page === 'Analytics' && (
            <AnalyticsView days={days} todayDate={today?.date} />
          )}

          {page === 'History' && <HistoryView days={days} />}

          {page === 'Sync' && (
            <SyncView
              dailySync={activityQuery.data?.last_sync ?? null}
              rawSync={rawQuery.data?.last_sync ?? null}
            />
          )}
        </>
      )}

      {/* Fixed Bottom Navigation */}
      <nav className="nav" aria-label="Primary navigation">
        <div className="nav-inner">
          {NAV_ITEMS.map(([name, Icon]) => {
            const isSelected = page === name;
            return (
              <button
                key={name}
                type="button"
                aria-current={isSelected ? 'page' : undefined}
                onClick={() => startTransition(() => setPage(name))}
                className={isSelected ? 'selected' : ''}
              >
                <Icon size={20} strokeWidth={isSelected ? 2.25 : 1.9} />
                <span>{name}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queryClient}>
    <App />
  </QueryClientProvider>,
);
