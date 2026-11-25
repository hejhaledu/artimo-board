# Artimo Board v1.0

Board pro vedení Artima: úkoly, kurzy a lekce, kalendář, poznámky. Nově má vlastní server na Cloudflare a napojení na Alana.

| Část | Kde běží | Soubor |
|---|---|---|
| Aplikace | GitHub Pages – https://hejhaledu.github.io/artimo-board/ | `index.html`, `sw.js` |
| Server (API) | Cloudflare Worker `artimo-board-api` + databáze D1 `artimo-board` | `worker.js` |
| Alan | Mac mini | `alan/board_sync.py`, `alan/secrets.example.json` |

Ukázka bez přihlášení: `https://hejhaledu.github.io/artimo-board/?demo=1`

## 1. Worker (Cloudflare)
1. dash.cloudflare.com → **Compute → Workers & Pages → artimo-board-api → Edit code** (ikona `</>` vpravo nahoře).
2. Smazat celý obsah souboru `worker.js` v editoru a vložit obsah souboru `worker.js` z tohoto balíčku.
3. **Deploy**.
4. Kontrola: adresa https://artimo-board-api.martinhejhal-ai.workers.dev/ má ukázat `{"app":"Artimo Board API","version":"1.0"}`.

Worker potřebuje (už nastaveno): binding **DB** → D1 `artimo-board`, proměnnou **ALLOWED_ORIGIN** = `https://hejhaledu.github.io`, secrety **SETUP_KEY** a **ALAN_TOKEN**. Tabulky si v D1 založí sám.

## 2. Aplikace (GitHub)
1. Repozitář `artimo-board` → **Add file → Upload files** → `index.html` a `sw.js` → Commit.
2. Pokud tam z verze 0.1 zůstal `config.js`, smazat ho (už se nepoužívá, Firebase odpadá).

## 3. První spuštění
1. Otevřít https://hejhaledu.github.io/artimo-board/
2. Board pozná prázdnou databázi a nabídne **založení správce**: instalační klíč = hodnota `SETUP_KEY`, jméno, přihlašovací jméno, heslo.
3. Další lidi: **Nastavení → Přidat uživatele** (jméno, přihlašovací jméno, heslo, role v týmu, oprávnění, **Telegram ID** pro Alana).
4. Odchod člověka: **Upravit → Deaktivovat** (nepřihlásí se, Alan mu přestane odpovídat, historie zůstane).

Přihlášení platí 90 dní na zařízení. Bez signálu Board ukazuje poslední stažená data a změny odešle po připojení (barevná tečka v hlavičce: zelená = uloženo, oranžová = odesílám, červená = offline; klepnutím se data obnoví).

## 4. Alan (Mac mini)
1. Složku `alan/` zkopírovat k Alanovi.
2. `secrets.example.json` přejmenovat na `secrets.json`, vložit hodnotu `ALAN_TOKEN` (stejnou jako ve Workeru) a nastavit práva: `chmod 600 secrets.json`. Do Gitu ani do záloh na cizích místech nepatří.
3. Zkouška: `python3 board_sync.py once` → vypíše `{"ok": true, ...}`. Stav: `python3 board_sync.py status`.
4. V Boardu → Nastavení → karta **Alan** ukáže „připojen“.

### Napojení do Alanova kódu
```python
from board_sync import BoardSync
bs = BoardSync()                                   # secrets.json + lokální kopie v board_data/
threading.Thread(target=bs.run_forever, kwargs={'on_alert': posli_spravci}, daemon=True).start()

kdo = bs.staff_by_telegram(update.message.from_user.id)   # None = neznámý člověk → neodpovídat
t = bs.create_task(kdo['id'], 'Objednat medaile', owner_id=kdo['id'], due_at='2026-12-04T16:00:00Z', project='Open Cup 2026')
bs.complete_task(kdo['id'], t['id'])
bs.cancel_task(kdo['id'], t['id'])                 # mazat Alan nesmí, jen zrušit
bs.tasks_for(kdo['id'])                            # otevřené úkoly člověka
bs.overdue()                                       # po termínu
bs.events_between('2026-12-01T00:00:00Z', '2026-12-08T00:00:00Z')   # akce a lekce (jen čtení)
bs.import_tasks(stare_ukoly, kdo['id'])            # jednorázový převod úkolů z Alana (bez duplicit)
```
Synchronizace: každých 60 s odešle lokální změny a stáhne změny úkolů, každých 15 min akce na 30 dní a zaměstnance. Lokální kopie (`board_data/`) funguje i bez internetu. Výpadek delší než 10 minut → `on_alert`.

## Oprávnění Alana (vynucuje Worker)
| Adresa | Smí |
|---|---|
| `GET /api/alan/staff` | zaměstnanci: id, jméno, role, telegram_id, aktivní |
| `GET /api/alan/tasks?since=<ISO>` | úkoly změněné od času (smazané jako `deleted: true`) |
| `POST /api/alan/tasks` | nový úkol (`Idempotency-Key` = id úkolu → nikdy dvakrát) |
| `PATCH /api/alan/tasks/{id}` | jen pole title, notes, owner_id, due_at, priority, status (open/done/cancelled), project, event_id |
| `GET /api/alan/events?from=&to=` | akce a lekce kurzů (lekce jako `kind: trenink`, id `lesson-…`), bez účastníků |

Vše ostatní (mazání, zápis akcí, poznámky, kurzy, uživatelé, nastavení) vrací 403. Každá změna nese hlavičku `X-Acting-User` (kdo ji zadal) a v Boardu se zobrazí jako „Lucie přes Alana“, včetně historie změn úkolu.
Konflikty: `X-Changed-At` – platí novější změna, při shodě vyhrává Board. Hotový nebo zrušený úkol se znovu otevře jen s `X-Reopen: 1` (v `board_sync.py` parametr `reopen=True`).
Časy pro Alana jsou v UTC (ISO 8601); Board je ukládá v pražském čase. Úkol bez času má `due_at` 23:59 pražského času a `due_has_time: false`.

## GDPR
Do poznámek u akcí nepsat jména dětí ani zdravotní údaje (vidí je i Alan). Telegram ukládá zprávy na svých serverech – do Alana nepsat citlivé osobní údaje.
