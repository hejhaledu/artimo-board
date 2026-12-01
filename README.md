# Artimo Board v2.6

Board pro vedení Artima: úkoly, kurzy a lekce, kalendář, poznámky. Aplikace na GitHub Pages, server a databáze na Cloudflare. Alan je volitelný doplněk.

| Část | Kde běží | Soubor | Verze |
|---|---|---|---|
| Aplikace | GitHub Pages – https://hejhaledu.github.io/artimo-board/ | `index.html`, `sw.js` | 2.6 |
| Server | Cloudflare Worker `artimo-board-api` + D1 `artimo-board` | `worker.js` | **1.2** |

## Nasazení 2.6 – tentokrát i server
1. **Nejdřív Worker:** Cloudflare → Workers & Pages → `artimo-board-api` → Edit code → smazat vše, vložit celý `worker.js` → **Deploy**. Kontrola: https://artimo-board-api.martinhejhal-ai.workers.dev/api/status ukazuje `"version":"1.2"`.
2. **Pak Board:** GitHub → `artimo-board` → Add file → Upload files → `index.html` a `sw.js` → Commit.
3. Za 1–2 minuty v patičce `v2.6`. Bez nového Workeru ukáže Board v Alertech upozornění „Worker 1.1 je starší“.

Data v databázi zůstávají, nic se nemigruje. Poznámky ze starší verze se zobrazí s nadpisem jako prvním řádkem.

## 2.6 (1. 12.)
- **Vzhled:** volba Tmavý / Světlý / Podle systému (klepnutí na své jméno v hlavičce, správce i v Nastavení), platí pro dané zařízení. Tmavý režim je tmavší.
- **Úkoly:** bez štítků (zůstává téma; nerozpoznané `#slovo` zůstane v názvu). Priorita při zadání = tři čtverečky V / S / N. Kdo a Téma se na počítači rozbalí najetím myší. Vedle Hotové úkoly přepínač **Seznam / Bloky** – bloky jsou sloupce podle „Sloupce“ ve filtrech (výchozí priorita); přetažením karty se změní priorita, téma nebo osoba.
- **Telefon:** datum a čas jsou vystředěné jako ostatní pole a datum jde smazat (✕) – formulář, detail úkolu, Alan v Nastavení (ranní přehled ✕ = vypnuto), prázdniny.
- **Poznámky:** pod složkami bubliny lidí – výchozí jen moje, další lidi lze přidat. **Zámek** u vlastní poznámky: vidí ji jen autor; správce ji vidí (jen ke čtení, nic se nezapíše, autor se nic nedozví). Hlídá to server (Worker 1.2): ostatním zamčené poznámky vůbec neposílá a jejich změnu odmítne.

## 2.5 (1. 12.)
- Menší a jednotný vzhled: písmo 13 px, všechna tlačítka, přepínače, pole a výběry stejně vysoké (32 px, telefon 34 px), nižší řádky úkolů.
- **Přehled:** zadání úkolu, Po termínu (jen když něco je), Moje úkoly, Prioritní úkoly (vysoká priorita nebo termín do 7 dní, bez ohledu na osobu), **Alerty** jen pro správce – databáze, server, Alan, limity, chyby za 24 h, úložiště prohlížeče.
- **Úkoly:** formulář je zavřený, otevře ho tlačítko Nový úkol. Tlačítko **Hotové úkoly** – seznam hotových, každý jde otevřít a vrátit do aktivních. Detail úkolu: stav jen Aktivní / Hotovo, bez podúkolů, komentářů a projektu (staré údaje v databázi zůstávají a jsou v záloze).
- **Kalendář** (dřív Kurzy + Kalendář): přepínač Lekce / Týden / Měsíc, vedle Nový kurz a Nová akce. Menu má 5 položek.
- **Nastavení → Hotové úkoly** (jen správce): Zálohovat hotové (.json + .txt), Smazat hotové navždy (dvojí potvrzení).

## 2.0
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

ArtimoBoard, created by Martin Hejhal, 2026, v2.6
