import os, sqlite3, secrets, json, asyncio, math, logging, re
from contextlib import suppress
from contextlib import contextmanager, asynccontextmanager
from datetime import datetime, timedelta, timezone, time
from zoneinfo import ZoneInfo
from pathlib import Path
from fastapi import FastAPI, Request, HTTPException
from fastapi.responses import JSONResponse, FileResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from dotenv import load_dotenv
load_dotenv()
IST = ZoneInfo('Asia/Kolkata')
DB = Path(os.getenv('DB_PATH', 'data/activity.db'))
TOKEN = os.getenv('WEBHOOK_TOKEN', '')
DIST = Path(__file__).parent / 'frontend/dist'
MAX_BODY = 32 * 1024 * 1024
MAX_RECORDS = 100000
UPLOAD_SLOTS = asyncio.Semaphore(2)
LOG = logging.getLogger('uvicorn.error')

def window():
    today = datetime.now(IST).date()
    return (today - timedelta(days=29), today)

@contextmanager
def db():
    c = sqlite3.connect(DB, timeout=5)
    c.row_factory = sqlite3.Row
    try:
        c.execute('PRAGMA busy_timeout=5000')
        c.execute('PRAGMA trusted_schema=OFF')
        c.execute('PRAGMA secure_delete=ON')
        c.execute('PRAGMA synchronous=FULL')
        with c:
            yield c
    finally:
        c.close()

def prune(c):
    a, b = window()
    c.execute('DELETE FROM activity WHERE day < ? OR day > ?', (str(a), str(b)))
    c.execute('DELETE FROM sync WHERE day < ? OR day > ?', (str(a), str(b)))
    c.execute('DELETE FROM raw_steps WHERE day != ?', (str(b),))
    c.execute('DELETE FROM raw_sync WHERE day != ?', (str(b),))

def init():
    os.umask(63)
    DB.parent.mkdir(parents=True, exist_ok=True)
    with db() as c:
        c.execute('PRAGMA journal_mode=WAL')
        c.execute("CREATE TABLE IF NOT EXISTS activity(day TEXT, metric TEXT CHECK(metric IN ('steps','distance')), value REAL NOT NULL CHECK(value>=0), stamp TEXT NOT NULL, PRIMARY KEY(day,metric))")
        c.execute('CREATE TABLE IF NOT EXISTS sync(day TEXT PRIMARY KEY, stamp TEXT, result TEXT)')
        c.execute('CREATE TABLE IF NOT EXISTS raw_steps(day TEXT NOT NULL, origin TEXT NOT NULL, id TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL, count INTEGER NOT NULL, stamp TEXT NOT NULL, PRIMARY KEY(origin,id))')
        c.execute('CREATE TABLE IF NOT EXISTS raw_sync(day TEXT PRIMARY KEY, stamp TEXT NOT NULL, result TEXT NOT NULL)')
        prune(c)
    DB.chmod(384)

async def cleanup():
    while True:
        now = datetime.now(IST)
        midnight = datetime.combine(now.date() + timedelta(days=1), time.min, IST)
        await asyncio.sleep((midnight - now).total_seconds() + 1)
        while True:
            try:
                await asyncio.to_thread(clean_once)
            except asyncio.CancelledError:
                raise
            except Exception:
                LOG.exception('Scheduled database cleanup failed; retrying in 60 seconds')
                await asyncio.sleep(60)
            else:
                LOG.info('Scheduled database cleanup completed successfully')
                break

def clean_once():
    with db() as c:
        prune(c)

@asynccontextmanager
async def lifespan(app):
    if len(TOKEN) < 24 or TOKEN.startswith('replace-with-'):
        raise RuntimeError('Set a strong WEBHOOK_TOKEN in .env')
    init()
    task = asyncio.create_task(cleanup())
    try:
        yield
    finally:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task
app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

def equal(a, b):
    return secrets.compare_digest(a.encode(), b.encode())

@app.middleware('http')
async def security(request, call_next):
    path = request.url.path
    if request.method == 'POST' and path in ('/api/webhook', '/api/raw') and (not equal(request.headers.get('authorization', ''), 'Bearer ' + TOKEN)):
        response = JSONResponse({'detail': 'Unauthorized'}, 401, headers={'WWW-Authenticate': 'Bearer'})
    else:
        response = await call_next(request)
    response.headers.update({'Strict-Transport-Security': 'max-age=31536000', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), bluetooth=(), serial=(), hid=()', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin', 'X-Permitted-Cross-Domain-Policies': 'none', 'X-XSS-Protection': '0', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow, noarchive', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"})
    return response

class PayloadError(ValueError):
    pass

def instant(s, field='timestamp'):
    try:
        if isinstance(s, str):
            s = s.strip()
            if s.lstrip('-').isdigit():
                s = int(s)
        if type(s) in (int, float):
            d = datetime.fromtimestamp(s / 1000 if abs(s) >= 100000000000 else s, timezone.utc)
        elif isinstance(s, str):
            s = re.sub(r'^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:)(\d)(?=(?:[.,]\d+)?(?:Z|[+-]\d{2}:\d{2})$)', r'\g<1>0\2', s)
            d = datetime.fromisoformat(s.replace('Z', '+00:00'))
        else:
            raise ValueError()
        if d.tzinfo is None:
            raise ValueError()
        return d
    except (ValueError, TypeError, OverflowError, OSError):
        raise PayloadError(f'Invalid timestamp at {field}; expected ISO 8601 with offset or Unix seconds/milliseconds') from None

def ingest(payload):
    sent = instant(payload.get('timestamp')).astimezone(timezone.utc)
    if sent > datetime.now(timezone.utc) + timedelta(minutes=15):
        LOG.warning('Webhook device clock is ahead of server; check time synchronization')
        sent = datetime.now(timezone.utc)
    stamp = sent.isoformat(timespec='microseconds')
    a, b = window()
    records = {}
    ignored = 0
    invalid = 0
    errors = []
    if not any((k in payload for k in ('steps', 'distance'))):
        raise ValueError('No steps or distance arrays')
    for metric, key in [('steps', 'count'), ('distance', 'meters')]:
        items = payload.get(metric, [])
        if not isinstance(items, list) or len(items) > MAX_RECORDS:
            raise ValueError('Expected metric array (max 100000 records)')
        for i, r in enumerate(items):
            try:
                if not isinstance(r, dict):
                    raise ValueError("Invalid record")
                start = instant(r.get('start_time'), f'{metric}[{i}].start_time').astimezone(IST)
                end = instant(r.get('end_time'), f'{metric}[{i}].end_time').astimezone(IST)
                day = start.date()
                value = r[key]
                if not a <= day <= b:
                    ignored += 1
                    continue
                if not start < end:
                    raise ValueError('Invalid interval')
                if r.get('metadata') or start.time() != time.min or end > start + timedelta(days=1) or (day < b and end != start + timedelta(days=1)):
                    ignored += 1
                    continue
                if type(value) not in (int, float) or not math.isfinite(value) or value < 0 or (value > 1000000000.0) or (metric == 'steps' and type(value) != int):
                    raise ValueError('Invalid metric value')
                k = (str(day), metric)
                if k in records and records[k] != value:
                    raise ValueError('Conflicting daily aggregates')
                records[k] = value
            except (ValueError, KeyError, TypeError, AttributeError, OverflowError) as exc:
                invalid += 1
                if len(errors) < 20:
                    errors.append(dict(metric=metric, index=i, detail=str(exc) if isinstance(exc, PayloadError) else "Invalid record"))
    if invalid and not records:
        raise PayloadError('No valid records; first error: ' + json.dumps(errors[0]))
    result = dict(inserted=0, updated=0, unchanged=0, stale=0, ignored=ignored, invalid=invalid, errors=errors)
    with db() as c:
        c.execute('BEGIN IMMEDIATE')
        prune(c)
        a, b = window()
        for (day, metric), value in records.items():
            if not str(a) <= day <= str(b):
                result['ignored'] += 1
                continue
            old = c.execute('SELECT value,stamp FROM activity WHERE day=? AND metric=?', (day, metric)).fetchone()
            if old and old['stamp'] > stamp:
                result['stale'] += 1
                continue
            if old and old['stamp'] == stamp and (old['value'] != value):
                result['ignored'] += 1
                continue
            result['inserted' if old is None else 'unchanged' if old['value'] == value else 'updated'] += 1
            c.execute('INSERT INTO activity VALUES(?,?,?,?) ON CONFLICT(day,metric) DO UPDATE SET value=excluded.value,stamp=excluded.stamp', (day, metric, value, stamp))
        c.execute('INSERT INTO sync VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET stamp=excluded.stamp,result=excluded.result', (str(b), datetime.now(IST).isoformat(), json.dumps(result)))
    return result

def decode_payload(body):
    try:
        payload = json.loads(bytes(body))
        for _ in range(3):
            if isinstance(payload, str):
                payload = json.loads(payload)
            elif isinstance(payload, dict) and 'payload' in payload and (not any((k in payload for k in ('steps', 'distance')))):
                payload = payload['payload']
            else:
                break
    except json.JSONDecodeError as exc:
        raise PayloadError(f'Malformed JSON at line {exc.lineno}, column {exc.colno}, character {exc.pos}') from None
    except UnicodeError:
        raise PayloadError('Invalid JSON text encoding') from None
    if not isinstance(payload, dict):
        raise PayloadError('Expected JSON object')
    return payload

def dispatch_daily(payload):
    steps = payload.get('steps')
    if isinstance(steps, list) and steps and all((isinstance(r, dict) and r.get('metadata') for r in steps)) and (not payload.get('distance') or (isinstance(payload['distance'], list) and all((isinstance(r, dict) and r.get('metadata') for r in payload['distance'])))):
        return dict(ingest_raw(payload), mode='raw')
    return dict(ingest(payload), mode='daily')

async def receive(request: Request, handler):
    async with UPLOAD_SLOTS:
        body = bytearray()
        async for chunk in request.stream():
            if len(body) + len(chunk) > MAX_BODY:
                raise HTTPException(413, 'Payload exceeds 32 MiB')
            body.extend(chunk)
        try:
            result = await asyncio.to_thread(lambda: handler(decode_payload(body)))
            LOG.info('Webhook %s: %s', request.url.path, result)
            return result
        except PayloadError as exc:
            LOG.warning('Webhook %s rejected (%d bytes): %s', request.url.path, len(body), str(exc))
            raise HTTPException(422, str(exc)) from None
        except ValueError as exc:
            safe = {'Invalid interval', 'Expected JSON object', 'Invalid metric value', 'Conflicting daily aggregates', 'No steps or distance arrays', 'Expected metric array (max 100000 records)', 'Offset required', 'Expected raw steps array (max 100000 records)', 'Invalid raw step interval', 'Invalid raw metadata'}
            detail = str(exc) if str(exc) in safe else 'Invalid value during payload processing'
            LOG.warning('Webhook %s rejected: %s', request.url.path, detail)
            raise HTTPException(422, detail) from None
        except sqlite3.OperationalError:
            LOG.warning('Webhook database unavailable')
            raise HTTPException(503, 'Database temporarily unavailable') from None
        except (KeyError, TypeError, AttributeError, OverflowError, RecursionError):
            LOG.warning('Webhook %s rejected: invalid fields or types', request.url.path)
            raise HTTPException(422, 'Invalid payload fields or types') from None

@app.post('/api/webhook')
async def webhook(request: Request):
    return await receive(request, dispatch_daily)

@app.post('/api/raw')
async def raw_webhook(request: Request):
    return await receive(request, ingest_raw)

def ingest_raw(payload):
    sent = instant(payload.get('timestamp')).astimezone(timezone.utc)
    if sent > datetime.now(timezone.utc) + timedelta(minutes=15):
        LOG.warning('Webhook device clock is ahead of server; check time synchronization')
        sent = datetime.now(timezone.utc)
    items = payload.get('steps')
    if not isinstance(items, list) or len(items) > MAX_RECORDS:
        raise ValueError('Expected raw steps array (max 100000 records)')
    today = window()[1]
    day = str(today)
    records = {}
    ignored = 0
    invalid = 0
    errors = []
    metadata_fallbacks = 0
    for i, r in enumerate(items):
        try:
            if not isinstance(r, dict):
                raise ValueError("Invalid record")
            start = instant(r.get('start_time'), f'steps[{i}].start_time').astimezone(IST)
            if start.date() != today:
                ignored += 1
                continue
            end = instant(r.get('end_time'), f'steps[{i}].end_time').astimezone(IST)
            if not start < end:
                raise ValueError('Invalid raw step interval')
            if end > datetime.combine(today + timedelta(days=1), time.min, IST):
                ignored += 1
                continue
            if start.time() == time.min and end - start > timedelta(hours=1) and (not r.get('metadata')):
                ignored += 1
                continue
            count = r['count']
            if type(count) != int or not 0 <= count <= 1000000000:
                raise ValueError('Invalid metric value')
            meta = r.get('metadata') or {}
            origin = meta.get('data_origin') or 'unknown'
            start = start.isoformat(timespec='microseconds')
            end = end.isoformat(timespec='microseconds')
            rid = meta.get('id') or start + '|' + end
            if not isinstance(origin, str) or not isinstance(rid, str) or len(origin) > 512 or (len(rid) > 512):
                raise ValueError('Invalid raw metadata')
            try:
                modified = instant(meta.get('last_modified_time'), f'steps[{i}].metadata.last_modified_time').astimezone(timezone.utc)
            except PayloadError:
                modified = sent
                metadata_fallbacks += 1
            stamp = min(modified, sent).isoformat(timespec='microseconds')
            key = (origin, rid)
            row = (day, origin, rid, start, end, count, stamp)
            old = records.get(key)
            if old and old[-1] == stamp and (old != row):
                ignored += 1
                continue
            if not old or old[-1] <= stamp:
                records[key] = row
        except (ValueError, KeyError, TypeError, AttributeError, OverflowError) as exc:
            invalid += 1
            if len(errors) < 20:
                errors.append(dict(metric='steps', index=i, detail=str(exc) if isinstance(exc, PayloadError) else "Invalid record"))
    if invalid and not records:
        raise PayloadError('No valid records; first error: ' + json.dumps(errors[0]))
    result = dict(inserted=0, updated=0, unchanged=0, stale=0, ignored=ignored, invalid=invalid, errors=errors, metadata_fallbacks=metadata_fallbacks)
    if metadata_fallbacks:
        LOG.warning('Raw steps: used upload timestamp for %d invalid or missing modification timestamps', metadata_fallbacks)
    with db() as c:
        c.execute('BEGIN IMMEDIATE')
        prune(c)
        if window()[1] != today:
            return dict(result, ignored=ignored + len(records))
        for row in records.values():
            old = c.execute('SELECT * FROM raw_steps WHERE origin=? AND id=?', row[1:3]).fetchone()
            if old and old['stamp'] > row[-1]:
                result['stale'] += 1
                continue
            same = old and tuple(old)[3:6] == row[3:6]
            if old and old['stamp'] == row[-1] and (not same):
                result['ignored'] += 1
                continue
            result['inserted' if old is None else 'unchanged' if same else 'updated'] += 1
            c.execute('INSERT INTO raw_steps VALUES(?,?,?,?,?,?,?) ON CONFLICT(origin,id) DO UPDATE SET day=excluded.day,start=excluded.start,end=excluded.end,count=excluded.count,stamp=excluded.stamp', row)
        c.execute('INSERT INTO raw_sync VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET stamp=excluded.stamp,result=excluded.result', (day, datetime.now(IST).isoformat(), json.dumps(result)))
    return result

@app.get('/api/raw')
def raw_activity():
    with db() as c:
        prune(c)
        rows = [dict(r) for r in c.execute('SELECT start,end,count,origin FROM raw_steps ORDER BY start DESC,origin,id')]
        last = c.execute('SELECT * FROM raw_sync ORDER BY day DESC LIMIT 1').fetchone()
    return dict(date=str(window()[1]), records=rows, last_sync=dict(timestamp=last['stamp'], **json.loads(last['result'])) if last else None)

@app.get('/api/activity')
def activity():
    a, b = window()
    days = {str(a + timedelta(days=i)): dict(date=str(a + timedelta(days=i)), steps=None, distance=None) for i in range(30)}
    with db() as c:
        prune(c)
        for r in c.execute('SELECT * FROM activity'):
            if r['day'] in days:
                days[r['day']][r['metric']] = int(r['value']) if r['metric'] == 'steps' else r['value'] / 1000
        last = c.execute('SELECT * FROM sync ORDER BY day DESC LIMIT 1').fetchone()
    return dict(days=list(days.values()), last_sync=dict(timestamp=last['stamp'], **json.loads(last['result'])) if last else None)

@app.get('/robots.txt')
def robots():
    return PlainTextResponse('User-agent: *\nDisallow: /\n')

@app.get('/')
def home():
    if not (DIST / 'index.html').exists():
        return PlainTextResponse('Build frontend first', 503)
    return FileResponse(DIST / 'index.html')
if (DIST / 'assets').exists():
    app.mount('/assets', StaticFiles(directory=DIST / 'assets'), name='assets')
