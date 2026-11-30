# Artimo Board v2.0

Board pro vedení Artima: úkoly, kurzy a lekce, kalendář, poznámky. Aplikace na GitHub Pages, server a databáze na Cloudflare. Alan je volitelný doplněk.

| Část | Kde běží | Soubor | Verze |
|---|---|---|---|
| Aplikace | GitHub Pages – https://hejhaledu.github.io/artimo-board/ | `index.html`, `sw.js` | 2.0 |
| Server | Cloudflare Worker `artimo-board-api` + D1 `artimo-board` | `worker.js` | 1.1 (beze změny) |

## Nasazení 2.0
1. Worker se **nemění** – v Cloudflare musí běžet 1.1. Kontrola: https://artimo-board-api.martinhejhal-ai.workers.dev/api/status ukazuje `"version":"1.1"`. (Board 2.0 sám upozorní, kdyby server byl starší.)
2. GitHub → repozitář `artimo-board` → **Add file → Upload files** → `index.html` a `sw.js` → Commit.
3. Za 1–2 minuty otevřít Board a v patičce zkontrolovat `v2.0`. Na telefonu z plochy aplikaci jednou zavřít a znovu otevřít.

Data v databázi zůstávají, nic se nemigruje. Poznámky ze starší verze se zobrazí s nadpisem jako prvním řádkem.

## Co je nového v 2.0
- **Vzhled:** modré sklo, hlavička ARTIMO BOARD stejně velkým písmem, na Přehledu jen datum. Zamčený zoom na telefonu.
- **Zadání úkolu** (Přehled i Úkoly): text úkolu, pod ním Kdo, Termín, Priorita, Téma. Povinný je jen text; zkratky `@jméno !vysoká #téma zítra` dál fungují.
- **Řádek úkolu:** priorita a osoba v kolečku, vedle téma; vpravo skleněný čtvereček – po klepnutí úkol zezelená a odjede (Vrátit v hlášce).
- **Hledání a filtry:** nad úkoly pole Hledat a tlačítko filtrů (na počítači se rozbalí najetím myší). Výchozí: počítač = všechny otevřené podle priority, telefon = moje podle priority. Každé zařízení si pamatuje vlastní volbu, „Výchozí filtry“ ji vrátí.
- **Přehled:** rubrika Po termínu jen když tam něco je.
- **Poznámky:** jen text v okně, složka (ikona) a OK. U každé poznámky tlačítko 📎 – přepne do zadání úkolu s připnutou poznámkou; v detailu úkolu je poznámka vidět.
- **Nastavení → Stáhnout zálohu:** dva soubory – `.json` (obnova přes Import z JSON) a `.txt` (čitelný přehled všeho: úkoly se všemi údaji, kurzy s lekcemi, akce, poznámky, uživatelé, nastavení). Před stažením se načtou nejnovější data ze serveru.
- **Spolehlivost:** při chybě serveru (přetížení, denní limit, 5xx) se změny nezahodí, zůstanou ve frontě a odešlou se později. Odmítnutá vadná změna neshodí ostatní. Plné úložiště prohlížeče se hlásí. Upozornění na starší server.
- **Log** (Nastavení → Log, i na přihlašovací obrazovce): start, přihlášení (bez hesla), synchronizace, chyby. Pomůže při potížích s přihlášením.
- **Přihlášení:** tlačítko pro zobrazení hesla; v úpravě uživatele pole hesla bez automatických velkých písmen; přihlašovací jméno je v seznamu uživatelů výrazně.

ArtimoBoard, created by Martin Hejhal, 2026, v2.0
