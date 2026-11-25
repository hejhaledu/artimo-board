#!/usr/bin/env python3
"""Artimo Board – synchronizace pro Alana (sync.py z dokumentu „Alan v Artimo Boardu“).

Jen standardní knihovna Pythonu 3.8+. Jazykový model se synchronizace neúčastní.

Board je zdroj pravdy. Alan drží lokální kopii (složka board_data/), aby připomínky
a urgence fungovaly i bez internetu. Změny úkolů se ukládají lokálně a odesílají
přes API Boardu (/api/alan/*).

Použití v Alanově kódu:
    from board_sync import BoardSync
    bs = BoardSync()                      # načte secrets.json a board_data/
    clovek = bs.staff_by_telegram(tg_id)  # kdo píše (None = cizí člověk → neodpovídat)
    ukol = bs.create_task(clovek['id'], 'Objednat medaile', due_at='2026-12-04T16:00:00Z', owner_id=clovek['id'])
    bs.complete_task(clovek['id'], ukol['id'])
    bs.sync_once()                        # nebo bs.run_forever(on_alert=posli_spravci)

Příkazová řádka:
    python3 board_sync.py once      # jedna synchronizace (včetně akcí a zaměstnanců)
    python3 board_sync.py loop      # běh ve smyčce (60 s úkoly, 15 min akce a zaměstnanci)
    python3 board_sync.py status    # stav synchronizace a fronty
"""
import json, os, sys, time, threading, datetime, random, string, urllib.request, urllib.error

HERE = os.path.dirname(os.path.abspath(__file__))
TASK_FIELDS = ('title', 'notes', 'owner_id', 'due_at', 'priority', 'status', 'project', 'event_id')
TASK_INTERVAL = 60
SLOW_INTERVAL = 15 * 60
ALERT_AFTER = 10 * 60


def now_iso():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def parse_iso(s):
    if not s:
        return None
    return datetime.datetime.fromisoformat(s.replace('Z', '+00:00'))


def new_id():
    return 'a' + ''.join(random.choice(string.ascii_lowercase + string.digits) for _ in range(15))


class BoardError(Exception):
    def __init__(self, status, data):
        self.status, self.data = status, data or {}
        super().__init__('HTTP %s: %s' % (status, self.data.get('message') or self.data.get('error') or ''))


class NetworkError(Exception):
    pass


class BoardAPI:
    """Tenký klient pro /api/alan/* (jen povolené adresy)."""

    def __init__(self, url, token, timeout=10):
        self.url, self.token, self.timeout = url.rstrip('/'), token, timeout

    def _req(self, method, path, body=None, headers=None):
        h = {'Authorization': 'Bearer ' + self.token, 'Content-Type': 'application/json', 'User-Agent': 'Alan-board-sync/1.0'}
        h.update(headers or {})
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.url + path, data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as r:
                t = r.read().decode()
                return json.loads(t) if t else {}
        except urllib.error.HTTPError as e:
            try:
                d = json.loads(e.read().decode())
            except Exception:
                d = {}
            raise BoardError(e.code, d)
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            raise NetworkError(str(e))

    def staff(self):
        return self._req('GET', '/api/alan/staff')

    def tasks(self, since=None):
        return self._req('GET', '/api/alan/tasks' + ('?since=' + urllib.request.quote(since) if since else ''))

    def events(self, frm, to):
        return self._req('GET', '/api/alan/events?from=%s&to=%s' % (frm, to))

    def create_task(self, fields, acting, key):
        return self._req('POST', '/api/alan/tasks', fields, {'X-Acting-User': acting, 'Idempotency-Key': key})

    def patch_task(self, task_id, fields, acting, changed_at, reopen=False):
        h = {'X-Acting-User': acting, 'X-Changed-At': changed_at}
        if reopen:
            h['X-Reopen'] = '1'
        return self._req('PATCH', '/api/alan/tasks/' + task_id, fields, h)


class BoardSync:
    def __init__(self, secrets_path=None, data_dir=None, api=None):
        if api is None:
            sp = secrets_path or os.path.join(HERE, 'secrets.json')
            if not os.path.exists(sp):
                raise SystemExit('Chybí secrets.json (vzor secrets.example.json): board_url, alan_token')
            sec = json.load(open(sp, encoding='utf-8'))
            api = BoardAPI(sec['board_url'], sec['alan_token'])
        self.api = api
        self.dir = data_dir or os.path.join(HERE, 'board_data')
        os.makedirs(self.dir, exist_ok=True)
        self.lock = threading.RLock()
        self.tasks = self._load('tasks.json', {})      # id -> {server: {...}|None, pending: {...}|None, synced_at, error}
        self.staff = self._load('staff.json', [])
        self.events = self._load('events.json', [])
        self.state = self._load('state.json', {})

    # ---------- soubory ----------
    def _path(self, name):
        return os.path.join(self.dir, name)

    def _load(self, name, default):
        try:
            return json.load(open(self._path(name), encoding='utf-8'))
        except (FileNotFoundError, ValueError):
            return default

    def _save(self, name, data):
        tmp = self._path(name + '.tmp')
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=1)
        os.replace(tmp, self._path(name))

    def _save_tasks(self):
        self._save('tasks.json', self.tasks)

    def _audit(self, kind, **info):
        info.update({'at': now_iso(), 'kind': kind})
        with open(self._path('audit.jsonl'), 'a', encoding='utf-8') as f:
            f.write(json.dumps(info, ensure_ascii=False) + '\n')

    # ---------- čtení pro Alana ----------
    def view(self, task_id):
        """Úkol tak, jak ho vidí Alan: verze z Boardu + neodeslané změny."""
        r = self.tasks.get(task_id)
        if not r:
            return None
        t = dict(r.get('server') or {'id': task_id})
        p = r.get('pending')
        if p:
            t.update(p['fields'])
            t['_unsynced'] = True
        if r.get('error'):
            t['_error'] = r['error']
        return t

    def all_tasks(self, include_closed=False):
        out = [self.view(i) for i in list(self.tasks)]
        return [t for t in out if t and not t.get('deleted') and (include_closed or t.get('status') == 'open')]

    def tasks_for(self, staff_id, include_closed=False):
        return [t for t in self.all_tasks(include_closed) if t.get('owner_id') == staff_id or staff_id in (t.get('assignees') or [])]

    def overdue(self, at=None):
        at = at or datetime.datetime.now(datetime.timezone.utc)
        return [t for t in self.all_tasks() if t.get('due_at') and parse_iso(t['due_at']) < at]

    def staff_by_telegram(self, telegram_id):
        for s in self.staff:
            if s.get('telegram_id') and int(s['telegram_id']) == int(telegram_id) and s.get('active'):
                return s
        return None

    def staff_by_id(self, sid):
        return next((s for s in self.staff if s['id'] == sid), None)

    def events_between(self, frm, to):
        """frm/to: datetime (UTC) nebo ISO. Vrací akce, které v intervalu začínají nebo probíhají."""
        a = parse_iso(frm) if isinstance(frm, str) else frm
        b = parse_iso(to) if isinstance(to, str) else to
        out = []
        for e in self.events:
            s, en = parse_iso(e['starts_at']), parse_iso(e.get('ends_at')) or parse_iso(e['starts_at'])
            if s <= b and en >= a:
                out.append(e)
        return out

    # ---------- změny z Alana (lokálně, pak odeslat) ----------
    def _check_actor(self, acting):
        s = self.staff_by_id(acting)
        if not s or not s.get('active'):
            raise PermissionError('Neznámý nebo deaktivovaný zaměstnanec: %s' % acting)

    def create_task(self, acting, title, notes='', owner_id=None, due_at=None, priority=2, project='', event_id=None, task_id=None, push=True):
        if not title or not title.strip():
            raise ValueError('Chybí název úkolu')
        if priority not in (1, 2, 3):
            raise ValueError('Priorita 1–3')
        with self.lock:
            self._check_actor(acting)
            tid = task_id or new_id()
            if tid in self.tasks:
                return self.view(tid)
            fields = {'title': title.strip(), 'notes': notes or '', 'owner_id': owner_id, 'due_at': due_at, 'priority': priority,
                      'status': 'open', 'project': project or '', 'event_id': event_id}
            self.tasks[tid] = {'server': None, 'pending': {'create': True, 'fields': fields, 'acting': acting, 'changed_at': now_iso(), 'reopen': False},
                               'synced_at': None, 'error': None}
            self._save_tasks()
            self._audit('local_create', id=tid, by=acting, title=fields['title'])
        if push:
            self._try_push()
        return self.view(tid)

    def update_task(self, acting, task_id, reopen=False, push=True, **fields):
        bad = [k for k in fields if k not in TASK_FIELDS]
        if bad:
            raise ValueError('Nepovolená pole: %s' % ', '.join(bad))
        if 'status' in fields and fields['status'] not in ('open', 'done', 'cancelled'):
            raise ValueError('Stav: open | done | cancelled')
        with self.lock:
            self._check_actor(acting)
            cur = self.view(task_id)
            if not cur or cur.get('deleted'):
                raise KeyError('Úkol neexistuje: %s' % task_id)
            if fields.get('status') == 'open' and cur.get('status') in ('done', 'cancelled') and not reopen:
                raise ValueError('Uzavřený úkol lze znovu otevřít jen výslovně (reopen=True)')
            r = self.tasks[task_id]
            p = r.get('pending') or {'create': False, 'fields': {}, 'acting': acting, 'reopen': False}
            p['fields'].update(fields)
            p['acting'] = acting
            p['changed_at'] = now_iso()
            p['reopen'] = p.get('reopen') or reopen
            r['pending'], r['error'] = p, None
            self._save_tasks()
            self._audit('local_update', id=task_id, by=acting, fields=list(fields))
        if push:
            self._try_push()
        return self.view(task_id)

    def complete_task(self, acting, task_id):
        return self.update_task(acting, task_id, status='done')

    def cancel_task(self, acting, task_id):
        """Mazat Alan nesmí, jen nastavit stav „zrušeno“."""
        return self.update_task(acting, task_id, status='cancelled')

    def import_tasks(self, items, acting):
        """Jednorázový převod úkolů z Alana. items: dicty s title (+ notes, owner_id, due_at, priority, project, status, id)."""
        n = 0
        for it in items:
            t = self.create_task(acting, it['title'], it.get('notes', ''), it.get('owner_id'), it.get('due_at'), it.get('priority', 2),
                                 it.get('project', ''), it.get('event_id'), task_id=it.get('id'), push=False)
            if it.get('status') in ('done', 'cancelled'):
                self.tasks[t['id']]['pending']['fields']['status'] = it['status']
            n += 1
        self._save_tasks()
        self._try_push()
        return n

    # ---------- synchronizace ----------
    def _try_push(self):
        try:
            self.push()
        except NetworkError:
            pass

    def push(self):
        """Odeslat lokální změny. Chyby 400/403/404 se neopakují (úkol je „nesynchronizováno“)."""
        sent = 0
        with self.lock:
            ids = [i for i, r in self.tasks.items() if r.get('pending') and not r.get('error')]
        for tid in ids:
            with self.lock:
                r = self.tasks.get(tid)
                if not r or not r.get('pending') or r.get('error'):
                    continue
                p = json.loads(json.dumps(r['pending']))
            try:
                if p.get('create'):
                    f = {k: v for k, v in p['fields'].items() if v is not None and v != ''}
                    f['title'] = p['fields']['title']
                    res = self.api.create_task(f, p['acting'], tid)
                else:
                    res = self.api.patch_task(tid, p['fields'], p['acting'], p['changed_at'], p.get('reopen'))
                server, conflict = res['task'], None
            except BoardError as e:
                if e.status == 409 and e.data.get('task'):
                    server, conflict = e.data['task'], e.data.get('error')
                elif e.status == 404 and not p.get('create'):
                    server, conflict = {'id': tid, 'deleted': True}, 'deleted_in_board'
                else:
                    with self.lock:
                        if tid in self.tasks:
                            self.tasks[tid]['error'] = '%s %s' % (e.status, e.data.get('message') or e.data.get('error') or '')
                            self._save_tasks()
                    self._audit('push_rejected', id=tid, status=e.status, error=e.data)
                    self._alert('Board odmítl změnu úkolu %s (%s). Úkol je označen jako nesynchronizovaný.' % (tid, e.data.get('message') or e.status))
                    continue
            with self.lock:
                r = self.tasks.get(tid)
                if r is None:
                    continue
                r['server'] = server
                r['synced_at'] = now_iso()
                # pokud se úkol mezitím v Alanovi znovu změnil, zůstane novější změna ve frontě
                if r.get('pending') and r['pending'].get('changed_at') == p.get('changed_at'):
                    r['pending'] = None
                elif r.get('pending'):
                    r['pending']['create'] = False
                if conflict:
                    self._audit('conflict', id=tid, rule='vyhrál Board' if conflict == 'conflict' else conflict, dropped=p['fields'])
                self._save_tasks()
            sent += 1
        return sent

    def pull_tasks(self):
        since = self.state.get('tasks_since')
        res = self.api.tasks(since)
        with self.lock:
            for t in res.get('tasks', []):
                r = self.tasks.get(t['id'])
                if t.get('deleted'):
                    if r:
                        if r.get('pending'):
                            self._audit('conflict', id=t['id'], rule='úkol smazán v Boardu', dropped=r['pending']['fields'])
                        del self.tasks[t['id']]
                    continue
                if r is None:
                    self.tasks[t['id']] = {'server': t, 'pending': None, 'synced_at': now_iso(), 'error': None}
                else:
                    r['server'] = t
                    r['synced_at'] = now_iso()
            self.state['tasks_since'] = res.get('now')
            self._save_tasks()
            self._save('state.json', self.state)
        return len(res.get('tasks', []))

    def pull_slow(self):
        st = self.api.staff()
        today = datetime.date.today()
        ev = self.api.events(today.isoformat(), (today + datetime.timedelta(days=30)).isoformat())
        with self.lock:
            self.staff = st.get('staff', [])
            self.events = ev.get('events', [])
            self._save('staff.json', self.staff)
            self._save('events.json', self.events)
            self.state['slow_at'] = time.time()
            self._save('state.json', self.state)

    def sync_once(self, force_slow=False):
        """Jedna synchronizace: odeslat → stáhnout úkoly → (každých 15 min) akce a zaměstnanci."""
        rep = {'ok': False, 'pushed': 0, 'pulled': 0}
        try:
            if force_slow or not self.staff or time.time() - self.state.get('slow_at', 0) >= SLOW_INTERVAL:
                self.pull_slow()
            rep['pushed'] = self.push()
            rep['pulled'] = self.pull_tasks()
            rep['ok'] = True
            with self.lock:
                was_failing = self.state.get('fail_since')
                self.state['last_ok'] = time.time()
                self.state['fail_since'] = None
                alerted = self.state.pop('alerted', False)
                self._save('state.json', self.state)
            if was_failing and alerted:
                self._alert('Synchronizace s Boardem znovu funguje.')
        except (NetworkError, BoardError) as e:
            rep['error'] = str(e)
            with self.lock:
                self.state['fail_since'] = self.state.get('fail_since') or time.time()
                failing_for = time.time() - self.state['fail_since']
                if failing_for >= ALERT_AFTER and not self.state.get('alerted'):
                    self.state['alerted'] = True
                    self._alert('Synchronizace s Boardem selhává už %d minut: %s' % (failing_for // 60, e))
                self._save('state.json', self.state)
            if isinstance(e, BoardError) and e.status == 401:
                self._alert('Board odmítl Alanův token (401). Zkontrolujte ALAN_TOKEN ve Workeru a v secrets.json.')
        return rep

    def status(self):
        with self.lock:
            pend = [i for i, r in self.tasks.items() if r.get('pending') and not r.get('error')]
            err = {i: r['error'] for i, r in self.tasks.items() if r.get('error')}
            return {'tasks': len(self.tasks), 'pending': len(pend), 'unsynced_errors': err, 'staff': len(self.staff), 'events': len(self.events),
                    'last_ok': self.state.get('last_ok'), 'failing_since': self.state.get('fail_since'), 'tasks_since': self.state.get('tasks_since')}

    # ---------- smyčka ----------
    on_alert = None

    def _alert(self, msg):
        self._audit('alert', message=msg)
        if self.on_alert:
            try:
                self.on_alert(msg)
            except Exception as e:  # hlášení nesmí shodit synchronizaci
                self._audit('alert_failed', error=str(e))

    def run_forever(self, on_alert=None, stop_event=None, interval=TASK_INTERVAL):
        if on_alert:
            self.on_alert = on_alert
        stop_event = stop_event or threading.Event()
        self.sync_once(force_slow=True)
        while not stop_event.wait(interval):
            self.sync_once()


def main(argv):
    cmd = argv[1] if len(argv) > 1 else 'status'
    bs = BoardSync()
    bs.on_alert = lambda m: print('[ALERT]', m, file=sys.stderr)
    if cmd == 'once':
        print(json.dumps(bs.sync_once(force_slow=True), ensure_ascii=False))
    elif cmd == 'loop':
        print('Synchronizace běží (Ctrl+C ukončí)')
        try:
            bs.run_forever()
        except KeyboardInterrupt:
            pass
    elif cmd == 'status':
        print(json.dumps(bs.status(), ensure_ascii=False, indent=1))
    else:
        print(__doc__)


if __name__ == '__main__':
    main(sys.argv)
