import '@fontsource-variable/geist-mono';
import React, { useState, useEffect, useMemo, memo, useTransition } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { Footprints, Route, RefreshCw, Target, CalendarDays, ChartColumn, House, Moon, Sun, Database, Clock, CheckCircle, ArrowDownToLine, Activity } from 'lucide-react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, ReferenceLine, Cell } from 'recharts';
import './style.css';
type Day = {
    date: string;
    steps: number | null;
    distance: number | null;
};
type Data = {
    days: Day[];
    last_sync: ({
        timestamp: string;
    } & Record<string, string | number>) | null;
};
const numberFormat = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
const compactFormat = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 });
const dateFormat = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
const timeFormat = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });
const fmt = (n: number | null) => n === null ? '—' : numberFormat.format(n);
const color = (n: number | null) => n === null ? '#64748b' : n >= 10000 ? '#059669' : n >= 8000 ? '#34d399' : '#f59e0b';
const status = (n: number | null) => n === null ? 'No data' : n >= 10000 ? '10K reached' : n >= 8000 ? '8K reached' : 'Below 8K';
type Raw = {
    date: string;
    records: {
        start: string;
        end: string;
        count: number;
        origin: string;
    }[];
    last_sync: Data['last_sync'];
};
const compact = (n: number) => compactFormat.format(n);
const humanDate = (s: string) => dateFormat.format(new Date(s + 'T00:00:00+05:30'));
const clock = (s: string) => timeFormat.format(new Date(s));
const stepText = (n: number | null) => n === null ? '—' : compact(n);
const GoalRing = memo(function GoalRing({ today }: { today?: Day }) {
    const steps = today?.steps ?? null;
    const progress = Math.min(Math.max((steps ?? 0) / 10000, 0), 1);
    const accent = color(steps);
    return <section className="panel text-center">
        <p className="muted text-xs flex items-center justify-center gap-2"><CalendarDays size={15}/> TODAY · {today ? humanDate(today.date) : '—'}</p>
        <div className="relative mx-auto my-5 aspect-square w-full" style={{ maxWidth: 'clamp(160px, 52vw, 240px)' }} role="img" aria-label={steps === null ? 'No step data' : `${fmt(steps)} of 10,000 steps`}>
            <svg viewBox="0 0 120 120" className="block w-full h-full" aria-hidden="true">
                <circle cx="60" cy="60" r="51" fill="none" stroke="var(--line)" strokeWidth="7"/>
                {progress > 0 && <circle cx="60" cy="60" r="51" pathLength="100" fill="none" stroke={accent} strokeWidth="7" strokeLinecap="round" strokeDasharray={`${progress * 100} 100`} transform="rotate(-90 60 60)"/>}
                <circle cx={60 + 51 * Math.cos(1.1 * Math.PI)} cy={60 + 51 * Math.sin(1.1 * Math.PI)} r="2" fill="var(--text)"/>
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 leading-none" aria-hidden="true">
                <span className="muted text-xs tracking-widest">STEPS</span>
                <strong className="font-semibold tabular-nums" style={{ fontSize: 'clamp(1.4rem, 5vw, 2rem)' }}>{stepText(steps)}</strong>
                <span className="muted text-xs">of 10K</span>
                <span className="text-xs mt-1" style={{ color: accent }}>{steps === null ? '—' : `${Math.round((steps / 10000) * 100)}%`}</span>
            </div>
        </div>
        <div className="flex items-center justify-center gap-2 text-sm font-medium" style={{ color: accent }}><Footprints size={17}/>{status(steps)}</div>
        {steps === null ? <p className="muted text-xs mt-3">Push data from Health Connect</p> : <div className="grid grid-cols-2 gap-2 mt-4 text-left">
            {[8000, 10000].map(goal => <div key={goal} className="rounded-xl border border-[var(--line)] p-3 min-w-0">
                <div className="muted flex items-center gap-1 text-xs">{steps >= goal ? <CheckCircle size={15}/> : <Target size={15}/>} {compact(goal)} goal</div>
                <p className="font-semibold text-sm mt-2" title={`${fmt(Math.max(0, goal - steps))} steps remaining`}>{steps >= goal ? 'Reached' : `${compact(goal - steps)} left`}</p>
            </div>)}
        </div>}
    </section>;
});
const RawList = memo(function RawList({ data, pending, error }: {
    data?: Raw;
    pending: boolean;
    error: boolean;
}) {
    const [limit, setLimit] = useState(30);
    const [selected, setSelected] = useState<number | null>(null);
    useEffect(() => { setSelected(null); setLimit(30); }, [data?.date]);
    const blocks = useMemo(() => {
    const blocks = Array.from({ length: 96 }, () => ({ count: 0, records: 0 }));
    for (const r of data?.records ?? []) {
        const t = new Date(r.start);
        const i = Math.floor(((t.getUTCHours() * 60 + t.getUTCMinutes() + 330) % 1440) / 15);
        if (blocks[i]) {
            blocks[i].count += r.count;
            blocks[i].records++;
        }
    }
        return blocks;
    }, [data?.records]);
    const timeLabel = (minutes: number) => `${Math.floor(minutes / 60) % 12 || 12}:${String(minutes % 60).padStart(2, '0')} ${minutes % 1440 < 720 ? 'AM' : 'PM'}`;
    const range = (i: number) => `${timeLabel(i * 15)} – ${timeLabel((i + 1) * 15)}`;
    const level = (b: {
        count: number;
        records: number;
    }) => !b.records ? 0 : b.count === 0 ? 1 : b.count < 100 ? 2 : b.count < 500 ? 3 : 4;
    return <section className="panel mt-4">
    <h2 className="section-title"><Activity size={20}/> Today's step timeline</h2>
    <p className="muted text-xs my-3">Recorded intervals · separate from daily totals</p>
    {pending ? <p>Loading timeline…</p> : error && !data ? <p>Unable to load timeline. Refresh to retry.</p> : <>
      <div className="dot-grid" aria-label="15-minute activity blocks">
        {blocks.map((block, i) => <button type="button" key={i} className={`activity-dot level-${level(block)}`} aria-pressed={selected === i} aria-label={`${range(i)}, ${block.records ? `${fmt(block.count)} steps, ${block.records} records` : 'No records'}`} onClick={() => setSelected(i)}/>)}
      </div>
      <div className="activity-legend"><span>Less</span>{[0, 1, 2, 3, 4].map(i => <span key={i} className={`legend-dot level-${i}`}/>)}<span>More</span></div>
      <div className="activity-detail" aria-live="polite">
        {selected === null ? <span className="muted">Tap or click any block to view activity.</span> : <><div><strong>{range(selected)}</strong><p className="muted">{blocks[selected].records ? `${fmt(blocks[selected].records)} records` : 'No recorded activity'}</p></div><strong>{blocks[selected].records ? `${compact(blocks[selected].count)} steps` : '—'}</strong><button type="button" aria-label="Clear selected block" onClick={() => setSelected(null)}>×</button></>}
      </div>
      <p className="muted text-xs my-3">15-minute blocks by record start time · {fmt(data?.records.length ?? 0)} records</p>
      <div className="timeline">{data?.records.slice(0, limit).map((r, i) => <div className="timeline-row" key={i}><span className="timeline-dot"/><div><strong>{clock(r.start)} – {clock(r.end)}</strong><p className="muted text-xs">{r.origin === 'com.fitbit.FitbitMobile' ? 'Fitbit' : r.origin === 'unknown' ? 'Unknown source' : r.origin.split('.').at(-1)}</p></div><strong>{compact(r.count)} steps</strong></div>)}</div>
      {limit < (data?.records.length ?? 0) && <button className="mt-3 w-full" onClick={() => setLimit(v => v + 30)}>Show more records</button>}
    </>}
  </section>;
});
function App() {
    const [page, setPage] = useState('Home');
    const [, startTransition] = useTransition();
    const [period, setPeriod] = useState(30);
    const [metric, setMetric] = useState<'steps' | 'distance'>('steps');
    const [theme, setTheme] = useState(localStorage.getItem('theme') || 'dark');
    useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
    useEffect(() => { window.scrollTo(0, 0); }, [page]);
    const q = useQuery<Data>({ queryKey: ['activity'], queryFn: async () => { const r = await fetch('/api/activity'); if (!r.ok)
            throw Error('Unable to load activity'); return r.json(); }, refetchInterval: 60000, staleTime: 15000, retry: 1 });
    const raw = useQuery<Raw>({ queryKey: ['raw'], queryFn: async () => { const r = await fetch('/api/raw'); if (!r.ok)
            throw Error('Unable to load timeline'); return r.json(); }, refetchInterval: 60000, staleTime: 15000, retry: 1 });
    const refreshing = q.isFetching || raw.isFetching;
    const refresh = () => { void Promise.all([q.refetch(), raw.refetch()]); };
    const days = q.data?.days || [];
    const today = days.at(-1);
    const selected = days.slice(-period);
    const known = selected.filter(d => d.steps !== null);
    const total = known.reduce((s, d) => s + (d.steps ?? 0), 0);
    const distances = selected.filter(d => d.distance !== null);
    const km = distances.reduce((s, d) => s + (d.distance ?? 0), 0);
    const completed = known.filter(d => d.date !== today?.date);
    const reached = known.filter(d => (d.steps ?? 0) >= 8000).length;
    const full = known.filter(d => (d.steps ?? 0) >= 10000).length;
    let streak = 0;
    for (const d of [...days].reverse()) {
        if (d === today && (d.steps ?? 0) < 8000)
            continue;
        if ((d.steps ?? 0) < 8000)
            break;
        streak++;
    }
    
    const nav = [['Home', House], ['Analytics', ChartColumn], ['History', CalendarDays], ['Sync', Database]] as const;
    return <main className="shell"><header className="topbar flex items-center justify-between mb-8"><div className="flex gap-3 items-center"><Footprints className="text-emerald-400" size={32}/><div><h1 className="text-2xl font-bold">SanSteps</h1><p className="muted text-xs">DAILY MOVEMENT / IST</p></div></div><div className="flex gap-2"><button aria-label="Change theme" onClick={() => { const next = theme === 'dark' ? 'amoled' : theme === 'amoled' ? 'light' : 'dark'; setTheme(next); localStorage.setItem('theme', next); }}>{theme === 'light' ? <Sun /> : <Moon />}</button><button aria-label="Refresh activity" title="Refresh activity" disabled={refreshing} onClick={refresh}><RefreshCw className={refreshing ? 'animate-spin' : ''}/></button></div></header><div className="sync-note" role="status">{refreshing ? 'Refreshing…' : q.isError ? 'Refresh failed — retry using the refresh button.' : q.dataUpdatedAt ? `Updated ${new Date(q.dataUpdatedAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })} IST` : 'Waiting for activity'}</div>{q.isPending ? <p>Loading activity…</p> : q.isError && !q.data ? <section className="panel">Unable to load activity. <button onClick={() => q.refetch()}>Retry</button></section> : <>{page === 'Home' && <><GoalRing today={today}/><div className="grid grid-cols-2 gap-3 mt-3"><Tile label="Today’s distance" value={today?.distance == null ? '—' : `${fmt(today.distance)} km`} icon={<Route />}/><Tile label="Current goal streak" value={`${streak} days`} icon={<Target />}/></div><RawList data={raw.data} pending={raw.isPending} error={raw.isError}/></>}{page === 'Analytics' && <><div className="flex justify-between items-center mt-8 mb-3"><h2 className="font-semibold text-lg">Activity overview</h2><div className="flex gap-1">{[7, 14, 30].map(p => <button className={p === period ? 'active' : ''} key={p} onClick={() => setPeriod(p)}>{p}D</button>)}</div></div><div className="grid grid-cols-2 sm:grid-cols-4 gap-3"><Tile label="Total steps" value={known.length ? compact(total) : '—'}/><Tile label="Total distance" value={distances.length ? `${fmt(km)} km` : '—'}/><Tile label="Avg. completed days" value={stepText(completed.length ? Math.round(completed.reduce((sum, d) => sum + (d.steps ?? 0), 0) / completed.length) : null)}/><Tile label="8K / 10K days" value={`${reached} / ${full}`}/></div><section className="panel mt-3"><div className="flex gap-2 mb-5"><button className={metric === 'steps' ? 'active' : ''} onClick={() => setMetric('steps')}>Steps</button><button className={metric === 'distance' ? 'active' : ''} onClick={() => setMetric('distance')}>Distance</button></div><ResponsiveContainer width="100%" height={280}><BarChart data={selected}><XAxis dataKey="date" tickFormatter={v => `${v.slice(8)}/${v.slice(5, 7)}`} stroke="var(--muted)"/><YAxis stroke="var(--muted)" width={65} domain={[0, metric === 'steps' ? (max: number) => Math.max(10000, max) : 'auto']} tickFormatter={v => metric === 'steps' ? compact(v) : `${fmt(v)} km`}/><Tooltip cursor={{ fill: 'var(--line)', opacity: .35 }} contentStyle={{ background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--text)', borderRadius: 12 }} itemStyle={{ color: 'var(--text)' }} labelStyle={{ color: 'var(--text)' }} labelFormatter={v => humanDate(String(v))} formatter={v => [typeof v === 'number' ? `${fmt(v)} ${metric === 'distance' ? 'km' : 'steps'}` : 'No data', metric === 'distance' ? 'Distance' : 'Steps']}/>{metric === 'steps' && <><ReferenceLine y={8000} stroke="#34d399" strokeDasharray="4 4"/><ReferenceLine y={10000} stroke="#059669" strokeDasharray="4 4"/></>}<Bar dataKey={metric} isAnimationActive={false} maxBarSize={36} radius={[4, 4, 0, 0]}>{selected.map(d => <Cell key={d.date} fill={metric === 'steps' ? color(d.steps) : '#38bdf8'}/>)}</Bar></BarChart></ResponsiveContainer><p className="muted text-xs">{known.length} of {period} days have step data. Step average excludes today and missing days. Totals include today.</p></section></>}{page === 'History' && <section className="panel"><h2 className="text-xl font-bold mb-4">30-day history</h2><div className="grid grid-cols-7 gap-1 mb-5">{days.map(d => <div key={d.date} title={`${d.date}: ${fmt(d.steps)}`} className="rounded-lg p-2 text-center text-xs" style={{ background: color(d.steps) + '33', color: color(d.steps) }}>{d.date.slice(8)}</div>)}</div><div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr><th>Date</th><th>Steps</th><th>KM</th><th>Goal</th></tr></thead><tbody>{[...days].reverse().map(d => <tr key={d.date}><td>{humanDate(d.date)}</td><td>{stepText(d.steps)}</td><td>{fmt(d.distance)}</td><td style={{ color: color(d.steps) }}>{status(d.steps)}</td></tr>)}</tbody></table></div></section>}{page === 'Sync' && <section className="panel"><h2 className="section-title mb-4"><Database size={20}/> Daily sync status</h2><p className="muted">Manual 30-day bulk sync · JSON</p><p className="my-4 muted">Send a manual sync from your Android app, then refresh this dashboard.</p>{q.data?.last_sync ? Object.entries(q.data.last_sync).map(([k, v]) => <div className="flex justify-between gap-3 border-b border-[var(--line)] py-3" key={k}><span className="capitalize muted flex items-center gap-2">{k === 'timestamp' ? <Clock size={16}/> : k === 'inserted' ? <ArrowDownToLine size={16}/> : <CheckCircle size={16}/>} {k}</span><span>{k === 'timestamp' ? new Date(String(v)).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : v}</span></div>) : <p>No successful sync yet.</p>}<h2 className="section-title mt-6 mb-3"><Activity size={20}/> Raw steps sync</h2>{raw.data?.last_sync ? Object.entries(raw.data.last_sync).map(([k, v]) => <div key={k} className="flex justify-between gap-3 py-3 border-b border-[var(--line)]"><span className="muted capitalize flex gap-2 items-center"><CheckCircle size={16}/>{k}</span><span>{k === 'timestamp' ? new Date(String(v)).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : typeof v === 'number' ? fmt(v) : v}</span></div>) : <p className="muted">No raw sync today.</p>}</section>}</>}<nav className="nav"><div className="max-w-2xl mx-auto flex justify-around">{nav.map(([name, Icon]) => <button key={name} aria-current={page === name ? 'page' : undefined} onClick={() => startTransition(() => setPage(name))} className={`flex flex-col items-center gap-1 ${page === name ? 'selected' : ''}`}><Icon size={21}/><span className="text-xs">{name}</span></button>)}</div></nav></main>;
}
function Tile({ label, value, icon }: {
    label: string;
    value: string;
    icon?: React.ReactNode;
}) { return <div className="panel"><div className="muted text-xs flex items-center gap-2">{icon}{label}</div><p className="text-xl font-semibold mt-2">{value}</p></div>; }
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={new QueryClient()}><App /></QueryClientProvider>);
