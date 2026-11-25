#!/usr/bin/env python3
"""Artimo Board – klient pro Alana (jen standardní knihovna Pythonu).

Přihlásí se jako běžný uživatel Boardu (doporučeno: uživatel „alan“ s rolí Člen)
a čte / zapisuje přes Firestore REST API. Platí stejná pravidla jako v aplikaci.

Nastavení: soubor config.json vedle skriptu (vzor config.example.json).

Příklady:
  python3 artimo_board.py export ./board-data          # všechna data do JSON souborů
  python3 artimo_board.py tasks --open                  # otevřené úkoly
  python3 artimo_board.py due --days 3                  # po termínu a do 3 dnů
  python3 artimo_board.py events --from 2026-12-01 --to 2026-12-31
  python3 artimo_board.py add-event "Vánoční ples" 2026-12-12 --start 19:00 --end 01:00 --place Jirny
  python3 artimo_board.py add-task "Objednat medaile" --due 2026-12-05 --priority 3 --topic Soutěže --assign lucie
Výstup je JSON (vhodné pro další zpracování).
"""
import json, os, sys, time, argparse, random, string, datetime, urllib.request, urllib.error, urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
COLS = ['tasks', 'courses', 'lessons', 'events', 'notes', 'members']
LOGIN_DOMAIN = 'board.artimo.cz'
_TOKEN_FILE = os.path.join(HERE, '.token.json')


def load_config():
    p = os.path.join(HERE, 'config.json')
    if not os.path.exists(p):
        sys.exit('Chybí config.json – zkopírujte config.example.json a vyplňte ho.')
    return json.load(open(p, encoding='utf-8'))


# ---------- převod hodnot Firestore <-> Python ----------
def to_fs(v):
    if v is None: return {'nullValue': None}
    if isinstance(v, bool): return {'booleanValue': v}
    if isinstance(v, int): return {'integerValue': str(v)}
    if isinstance(v, float): return {'doubleValue': v}
    if isinstance(v, str): return {'stringValue': v}
    if isinstance(v, (list, tuple)): return {'arrayValue': {'values': [to_fs(x) for x in v]}}
    if isinstance(v, dict): return {'mapValue': {'fields': {k: to_fs(x) for k, x in v.items()}}}
    raise TypeError('Nepodporovaný typ: %r' % type(v))


def from_fs(v):
    k = next(iter(v))
    x = v[k]
    if k == 'nullValue': return None
    if k == 'booleanValue': return x
    if k == 'integerValue': return int(x)
    if k == 'doubleValue': return float(x)
    if k in ('stringValue', 'timestampValue', 'referenceValue'): return x
    if k == 'arrayValue': return [from_fs(i) for i in x.get('values', [])]
    if k == 'mapValue': return {a: from_fs(b) for a, b in x.get('fields', {}).items()}
    return x


def doc_to_obj(d):
    o = {k: from_fs(v) for k, v in d.get('fields', {}).items()}
    o['id'] = d['name'].rsplit('/', 1)[1]
    return o


# ---------- spojení ----------
class Board:
    def __init__(self, cfg):
        self.cfg = cfg
        self.base = 'https://firestore.googleapis.com/v1/projects/%s/databases/(default)/documents' % cfg['projectId']
        self.uid = None
        self.token = None

    def _http(self, method, url, body=None, auth=True):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(url, data=data, method=method, headers={'Content-Type': 'application/json'})
        if auth: req.add_header('Authorization', 'Bearer ' + self.login())
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                t = r.read().decode()
                return json.loads(t) if t else {}
        except urllib.error.HTTPError as e:
            msg = e.read().decode(errors='replace')
            raise SystemExit('HTTP %s %s: %s' % (e.code, url.split('?')[0], msg[:400]))

    def login(self):
        if self.token and time.time() < self.exp: return self.token
        if os.path.exists(_TOKEN_FILE):
            t = json.load(open(_TOKEN_FILE))
            if time.time() < t['exp'] - 60:
                self.token, self.exp, self.uid = t['token'], t['exp'], t['uid']
                return self.token
            r = self._http('POST', 'https://securetoken.googleapis.com/v1/token?key=' + self.cfg['apiKey'],
                           {'grant_type': 'refresh_token', 'refresh_token': t['refresh']}, auth=False)
            self._store(r.get('id_token'), r.get('refresh_token'), r.get('expires_in'), r.get('user_id'))
            return self.token
        user = self.cfg['username']
        email = user if '@' in user else user + '@' + LOGIN_DOMAIN
        r = self._http('POST', 'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + self.cfg['apiKey'],
                       {'email': email, 'password': self.cfg['password'], 'returnSecureToken': True}, auth=False)
        self._store(r['idToken'], r['refreshToken'], r['expiresIn'], r['localId'])
        return self.token

    def _store(self, tok, ref, exp, uid):
        self.token, self.exp, self.uid = tok, time.time() + int(exp), uid
        json.dump({'token': tok, 'refresh': ref, 'exp': self.exp, 'uid': uid}, open(_TOKEN_FILE, 'w'))
        try: os.chmod(_TOKEN_FILE, 0o600)
        except OSError: pass

    def list(self, col):
        out, tok = [], ''
        while True:
            url = '%s/%s?pageSize=300%s' % (self.base, col, '&pageToken=' + urllib.parse.quote(tok) if tok else '')
            r = self._http('GET', url)
            out += [doc_to_obj(d) for d in r.get('documents', [])]
            tok = r.get('nextPageToken')
            if not tok: return out

    def get(self, col, id):
        return doc_to_obj(self._http('GET', '%s/%s/%s' % (self.base, col, id)))

    def put(self, col, obj):
        """Vytvoří nebo celý přepíše dokument."""
        obj = dict(obj)
        id = obj.pop('id', None) or new_id()
        now = int(time.time() * 1000)
        self.login()
        obj.setdefault('createdAt', now); obj.setdefault('createdBy', self.uid)
        obj['updatedAt'] = now; obj['updatedBy'] = self.uid
        self._http('PATCH', '%s/%s/%s' % (self.base, col, id), {'fields': {k: to_fs(v) for k, v in obj.items()}})
        obj['id'] = id
        return obj

    def patch(self, col, id, fields):
        """Změní jen uvedená pole."""
        fields = dict(fields)
        self.login()
        fields['updatedAt'] = int(time.time() * 1000); fields['updatedBy'] = self.uid
        mask = '&'.join('updateMask.fieldPaths=' + urllib.parse.quote(k) for k in fields)
        self._http('PATCH', '%s/%s/%s?%s' % (self.base, col, id, mask), {'fields': {k: to_fs(v) for k, v in fields.items()}})

    def delete(self, col, id):
        self._http('DELETE', '%s/%s/%s' % (self.base, col, id))


def new_id():
    a = 'abcdefghijkmnopqrstuvwxyz23456789'
    return ''.join(random.choice(a) for _ in range(16))


def today(): return datetime.date.today().isoformat()


def member_id(b, name):
    if not name: return None
    n = name.lower()
    for m in b.list('members'):
        if m.get('username', '').lower() == n or m.get('name', '').lower().startswith(n): return m['id']
    raise SystemExit('Neznámý uživatel: ' + name)


def main(argv=None):
    ap = argparse.ArgumentParser(description='Artimo Board – klient pro Alana')
    sp = ap.add_subparsers(dest='cmd', required=True)
    e = sp.add_parser('export', help='uloží všechna data do JSON souborů'); e.add_argument('dir')
    t = sp.add_parser('tasks', help='výpis úkolů'); t.add_argument('--open', action='store_true')
    d = sp.add_parser('due', help='úkoly po termínu a s blízkým termínem'); d.add_argument('--days', type=int, default=3)
    ev = sp.add_parser('events', help='výpis akcí'); ev.add_argument('--from', dest='frm'); ev.add_argument('--to')
    sp.add_parser('lessons-today', help='dnešní lekce')
    ae = sp.add_parser('add-event', help='nová akce')
    ae.add_argument('title'); ae.add_argument('date'); ae.add_argument('--to'); ae.add_argument('--start', default='')
    ae.add_argument('--end', default=''); ae.add_argument('--place', default=''); ae.add_argument('--note', default='')
    ae.add_argument('--owner'); ae.add_argument('--color', default='#F5D3A8')
    at = sp.add_parser('add-task', help='nový úkol')
    at.add_argument('title'); at.add_argument('--due', default=''); at.add_argument('--priority', type=int, choices=[1, 2, 3], default=2)
    at.add_argument('--topic', default=''); at.add_argument('--assign', action='append', default=[]); at.add_argument('--desc', default='')
    at.add_argument('--tag', action='append', default=[])
    dn = sp.add_parser('done', help='označí úkol jako hotový'); dn.add_argument('id')
    a = ap.parse_args(argv)

    b = Board(load_config())
    out = None
    if a.cmd == 'export':
        os.makedirs(a.dir, exist_ok=True)
        counts = {}
        for c in COLS:
            rows = b.list(c); counts[c] = len(rows)
            json.dump(rows, open(os.path.join(a.dir, c + '.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
        s = [x for x in b.list('settings') if x['id'] == 'main']
        json.dump(s[0] if s else {}, open(os.path.join(a.dir, 'settings.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
        json.dump({'exportedAt': datetime.datetime.now().isoformat(timespec='seconds'), 'counts': counts},
                  open(os.path.join(a.dir, '_meta.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
        out = counts
    elif a.cmd == 'tasks':
        out = [x for x in b.list('tasks') if not a.open or x.get('status') != 'done']
    elif a.cmd == 'due':
        lim = (datetime.date.today() + datetime.timedelta(days=a.days)).isoformat()
        out = sorted([x for x in b.list('tasks') if x.get('status') != 'done' and x.get('due') and x['due'] <= lim], key=lambda x: x['due'])
        for x in out: x['overdue'] = x['due'] < today()
    elif a.cmd == 'events':
        out = sorted([x for x in b.list('events') if (not a.frm or (x.get('to') or x['from']) >= a.frm) and (not a.to or x['from'] <= a.to)], key=lambda x: x['from'])
    elif a.cmd == 'lessons-today':
        cs = {c['id']: c for c in b.list('courses')}
        out = sorted([dict(l, course=cs.get(l['courseId'], {}).get('name')) for l in b.list('lessons') if l.get('date') == today()], key=lambda x: x['start'])
    elif a.cmd == 'add-event':
        out = b.put('events', {'title': a.title, 'from': a.date, 'to': a.to or a.date, 'start': a.start, 'end': a.end, 'place': a.place,
                               'note': a.note, 'owner': member_id(b, a.owner) or '', 'color': a.color, 'source': 'alan'})
    elif a.cmd == 'add-task':
        out = b.put('tasks', {'title': a.title, 'desc': a.desc, 'topic': a.topic, 'tags': a.tag, 'assignees': [member_id(b, x) for x in a.assign],
                              'priority': a.priority, 'due': a.due, 'status': 'new', 'checklist': [], 'comments': [], 'source': 'alan'})
    elif a.cmd == 'done':
        b.patch('tasks', a.id, {'status': 'done', 'doneAt': int(time.time() * 1000)}); out = {'ok': True}
    print(json.dumps(out, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
