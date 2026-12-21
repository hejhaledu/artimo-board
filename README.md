# Artimo Board v4.8

Board pro vedení Artima: úkoly, kurzy a lekce, kalendář, poznámky, vybavení. Aplikace na GitHub Pages, server a databáze na Cloudflare. Alan je volitelný doplněk.

| Část | Kde běží | Soubor | Verze |
|---|---|---|---|
| Aplikace | GitHub Pages – https://hejhaledu.github.io/artimo-board/ | `index.html`, `sw.js`, ikony, `manifest.webmanifest` | 4.8 |
| Server | Cloudflare Worker `artimo-board-api` + D1 `artimo-board` | `worker.js` | 2.4 |

## Nasazení 4.8
Klient (`index.html`, `sw.js`) na GitHub Pages a Worker 2.4 (`worker.js`) v Cloudflare. Databáze se nemění (žádná migrace). Klient 4.8 funguje i s Workerem 2.3 a naopak.
Návrat k předchozí verzi: Worker 2.3 a klient 4.7 jsou v repozitáři v commitu `50d72da`; záloha dat před auditem je v R2 `manual/pre-audit-4.7-2026-12-21.json`.

## 4.8 (21. 12.) – technický audit
- **Zaseknuté spojení**: každý požadavek má časový limit (zápis 30 s, stažení 25–60 s, přílohy 60 s, nahrávání bez limitu). Dřív mohlo spojení bez odpovědi (slabý signál, přepnutí Wi-Fi/mobilních dat) zastavit odesílání i stahování až do obnovení stránky; teď se po limitu zkusí znovu samo.
- **Nová verze hned**: service worker ověřuje stránku u serveru bez mezipaměti prohlížeče, nová verze se projeví při dalším otevření (dřív až po vypršení mezipaměti GitHub Pages).
- Service worker i na `localhost` (testy spuštění bez internetu).
- Worker 2.4: noční úklid (prošlá přihlášení, záznamy zařízení bez přihlášení, staré neúspěšné pokusy o přihlášení, upozornění selhávající 20× a víc) – výsledek v `backup_last.cleanup`; přihlášení trvá stejně dlouho pro existující i neexistující jméno; přílohy se posílají se `Content-Security-Policy: sandbox` a `X-Content-Type-Options: nosniff`, odpovědi API a RSS s `nosniff`.
- Z repozitáře odstraněny nepoužívané soubory z doby Firebase (`config.js`, `firestore.rules`).

## Nasazení 4.7
Klient (`index.html`, `sw.js`) na GitHub Pages a Worker 2.3 (`worker.js`) v Cloudflare. Worker si při prvním požadavku sám založí tabulky `sess_info` a `user_prefs`. Klient 4.7 vyžaduje Worker 2.3.

## 4.7 (20. 12.)
- **Záhlaví** na všech zařízeních: tečka připojení · (na PC jméno, neklikací) · Hledat · Světlý režim · (na PC F) · **panáček** · Odhlásit · Nápověda. Čas ze záhlaví zmizel, z názvu karty počet „(2)“.
- **Osobní nastavení** (panáček): vzhled, **barevné schéma** (modrá, černá, vojenská zelená, fialová, béžová – každé tmavé i světlé, béžová výchozí světlá), rychlé akce, upozornění na tomto zařízení, co chodí a **noční klid**. Ukládá se na server a platí na všech zařízeních (Worker 2.3, `/api/me/prefs`, pole `prefs` v synchronizaci). Rychlé akce na Přehledu bez nadpisu a ozubeného kola, všechny stejné.
- **Heslo a barvu mění jen administrátor** (server `/api/me/password` jen pro admina). Když si admin změní heslo sám, zůstane přihlášený na tomto zařízení.
- **Lidé a zařízení** (Nastavení, jen admin): u každého barva, schéma a vzhled, rychlé akce, aktivita (naposledy aktivní, změny za 7 dní), upozornění (na kolika zařízeních, co chodí, noční klid) a seznam zařízení (iPhone, Mac…, naposledy, přihlášen od, zvonek = upozornění). Odhlásit jedno zařízení nebo všechna – s nimi se vypnou i upozornění. Server: `sess_info` (prohlížeč, poslední aktivita), `/api/admin/people`, `/api/admin/people/logout`.
- **Nastavení**: všechny sekce sbalitelné, po spuštění vždy sbalené; Rozbalit vše / Sbalit vše.
- **Nápověda**: na začátku vždy vše sbalené.
- Administrátor má **Úkoly i Vybavení po otevření na All** (Vybavení má nově tlačítko All).
- **Mapa úkolů**: přiblížení a oddálení dvěma prsty na telefonu a iPadu.

## Nasazení 4.6
Push na GitHub (`index.html`, `sw.js`) a `worker.js` 2.2 přes Cloudflare API (vazby a Cron zůstávají).

## 4.6 (19. 12.)
- **Nápověda** (tlačítko ? vpravo nahoře): přes celou obrazovku myšlenková mapa všech oblastí Boardu a jejich funkcí. Klepnutí na oblast ji sbalí, klepnutí na funkci ukáže popis. Rozbalit vše a Tisk / PDF celé nápovědy. Na telefonu jako strom.
- **Horní menu jako ikony**, název se ukáže při najetí myší.
- **Priorita**: nové úkoly jsou ve výchozím stavu bez priority (i hromadně); klepnutím na vybranou prioritu se zruší u každého úkolu. V Blocích sloupec Bez priority.
- **Zadání úkolu**: užší Termín, Priorita a Druh hned vedle sebe; vejde se i na užší obrazovku.
- **Mapa úkolů**: na užší obrazovce lidé jen vpravo, texty se zkracují podle skutečné šířky – nepřetékají z rámečků.
- **RSS v Nastavení**: název kanálu, počet (3–20), čí úkoly (tým / člověk), které termíny, zda zahrnout úkoly bez termínu, bez priority, Vnější a Myšlenky, „+3 d“ v názvu a co uvádět v popisu (priorita, termín, kdo, téma, podúkoly, popis, alerty). Náhled odpovídá nastavení. Worker 2.2 čte nastavení ze `settings.rss`.
- **Vybavení**: pohled Karty přejmenován na Bloky; tlačítko **Vybrat** – hromadná změna kategorie, lokace, stavu, Vráceno, Smazat.
- Z Přehledu odstraněna věta o ozubeném kole.
- **Upozornění (notifikace)**: v Můj účet → Upozornění na tomto zařízení → Zapnout. Chodí, když mi někdo pošle alert nebo přidělí úkol (vlastní akce ne), i se zavřeným Boardem; typy jde vypnout, Poslat zkušební. Na iPhonu jen z Boardu přidaného na plochu. Worker 2.2: Web Push (VAPID, šifrování aes128gcm), tabulka `push_subs`, tajný klíč `VAPID_JWK`, API `/api/push/key|sub|unsub|test`; mrtvá zařízení (410) se mažou. Při odhlášení se zařízení odhlásí i z upozornění.

## 4.5 (19. 12.)
- **Přehled**: pod zadáním úkolu velký den, datum a čas (číslo a lichost týdne), pod ním 5 **rychlých akcí** – každý si přes ozubené kolo vybere svých 5 z nabídky 37 (výběr se pamatuje pro uživatele v daném zařízení). Vpravo **Rychlý přehled**: alerty pro mě, dlaždice Aktivní úkoly týmu, Moje úkoly, Po termínu, Alerty, které jsem poslal; dnešní lekce, akce a úkoly; nejbližší akce. Pás 7 dní a karty Po termínu, Moje úkoly, Prioritní z Přehledu odstraněny; Stav systému (dříve Alerty) je v Nastavení.
- **Úkoly → Timeline** (3. pohled): úkoly podle toho, kdy přibyly – posledních 12 h, 48 h, 7 dní, starší; u každého kdo a kdy ho přidal.
- **Alerty u úkolů**: v detailu úkolu „Zapnout alert“ pro vybraného člověka (se zprávou). Adresátovi úkol svítí se zvonkem mezi úkoly i na Přehledu, v detailu vidí, kdo a kdy alert zapnul, a vypne ho („Podíval(a) jsem se“). Vypnout může i odesílatel a správce.
- Bloky bez vlaječek priority (jen barevný bok), modrá u nízké priority výraznější.
- **Vybavení → Tabulka**: Název, Kategorie, Kusů, Volné, Umístění, Vypůjčeno, Stav; řazení klepnutím na záhlaví.
- Na telefonu spodní lišta jako ikony.

## 4.4 (18. 12.)
- **Jedna věc ve víc lokacích**: v detailu věci „Počet kusů a lokace“ – řádky lokace + počet, + Další lokace, celkový součet. V řádku a na kartě značky s počty (SKL 3 · JIR 1), filtr podle lokace najde věc v kterékoli její lokaci, PDF a CSV seskupené podle lokace ukážou věc v každé lokaci zvlášť. Přejmenování lokace v Nastavení se propíše i do rozdělení.
- **Stáhnout** (místo Tisk): PDF (náhled tisku → Uložit jako PDF), TXT (čitelný seznam), JSON (data s číselníky, lokacemi a historií půjčování), CSV.
- **Inventarizace** (admin a správce): výběr jedné nebo víc kategorií → obrazovka se všemi věcmi (věc rozdělená do lokací má řádek pro každou lokaci). U jednoho kusu tlačítka OK / NENÍ / ROZBITÉ, u víc kusů počty Je / Není / Rozbité (+ Vše OK) s kontrolou součtu. Průběh se ukládá v zařízení – Přerušit a později Pokračovat. Dokončit uloží záznam (datum a čas, kdo, kategorie, výsledky, poznámka) na server a nabídne PDF záznamu s podpisovým řádkem. Dřívější inventarizace s PDF v okně Inventarizace. Worker 2.1: kolekce `inventories` (zápis jen admin a správce), kontrola `locs`; zálohy je obsahují.

## 4.3 (18. 12.)
- Vybavení: zadání nové věci formulářem nahoře jako Nový úkol (víc řádků = hromadně, návod pro AI v náhledu), filtry pod tlačítkem vpravo, pohled Karty / Seznam po kategoriích (přetažení karty mění kategorii), lokace a stav jako drobné značky ze tří písmen.

## 4.2 (18. 12.)
- **Vybavení** – nová záložka se seznamem věcí Artima. Každá věc má název, kategorii, lokaci, stav, počet kusů a poznámku. Seskupení podle kategorie, lokace nebo stavu, filtry podle stavu, lokace a „Půjčené“, hledání. V řádku drobné značky jako u úkolů: počet kusů, lokace, stav s barevnou tečkou, komu je věc půjčená (→LUC 12. 12.).
- **Půjčování**: v detailu věci Půjčit (člověk z týmu nebo libovolné jméno, od kdy) a Vráceno; u věci zůstává historie výpůjček.
- **Úkol k věci**: z detailu věci se založí úkol s odkazem na věc (název předvyplněný). V detailu úkolu blok Vybavení (Otevřít věc, Odepnout), v řádku úkolu ikona 🧰, v detailu věci seznam jejích úkolů.
- **Oprávnění**: věci přidává, upravuje, půjčuje a maže administrátor a správce; člen a návštěvník jen čtou (člen může založit Úkol k věci). Hlídá to i server.
- **Nastavení → Vybavení**: kategorie, lokace a stavy (stavy s barvou) – přidat, přejmenovat (propíše se i do uložených věcí), posunout výš, odebrat (věci si hodnotu ponechají). Výchozí: Technika, Kostýmy, Dekorace, Nábytek, Ostatní · Šestajovice, Jirny, Radonice, Sklad · V pořádku, Opotřebované, Poškozené, V opravě, Vyřazené.
- **Tisk a CSV**: A4 tabulka (seskupená podle kategorie, lokace nebo stavu, volitelně poznámky a sloupec ☐ pro inventuru), export CSV pro Excel.
- **Hromadné vložení**: řádek `Reproduktor JBL [Technika] [Jirny] [V pořádku] [2 ks] [pozn: s kabelem]`, chybějící údaje z výchozích hodnot, náhled s chybami a upozorněním na duplicity, návod pro AI s aktuálními číselníky.
- **Noční záloha databáze** (Worker 2.0): každou noc celá databáze do R2 (`backup/RRRR-MM-DD.json`) ve formátu Stáhnout zálohu – obnova přes Import z JSON. Drží se 7 posledních dní. Nastavení → Noční zálohy na serveru (jen administrátor): seznam, stažení, Zálohovat teď. Uživatelé v záloze bez hesel.
- Hledání (Ctrl+K) prohledává i vybavení; záloha z prohlížeče (.json i .txt) obsahuje vybavení.

## 4.1 (17. 12.)
- **Celá šířka obrazovky**: obsah i záhlaví už nejsou omezené na 1280 px uprostřed. Karty Přehledu (Po termínu, Moje, Prioritní, Alerty) jsou od šířky asi 1350 px všechny čtyři vedle sebe a roztáhnou se; poznámky a bloky také využijí celou šířku.
- **Týden na telefonu na jedné obrazovce**: sedm stejně širokých dní bez vodorovného posouvání, zkrácené hlavičky (den a datum pod sebou), hodiny jen v rozsahu, kdy se něco děje (nejméně 6 h), výška hodiny podle displeje, aby se týden vešel nad spodní navigaci. V blocích jen název (nejvýš 3 řádky), čas v nápovědě.
- Oprava: dlouhý název úkolu zkrácený na dva řádky ukazoval kousek třetího řádku. Tlačítka Druh v zadání úkolu jsou zarovnaná s ostatními poli.

## 4.0 (17. 12.)
- **Vnější a Myšlenky** – zvláštní druhy úkolů mimo priority. V Blocích dva další sloupce vedle Vysoké, Střední a Nízké priority, v Seznamu (seskupení podle priority) dvě další skupiny. Úkol s druhem i prioritou je v obou sloupcích. U Vnějšího úkolu a Myšlenky může priorita chybět: klepnutím na vybranou prioritu se zruší. Nastavení v detailu úkolu (Druh) i v zadání nového úkolu; přetažením karty do sloupce Vnější nebo Myšlenky se druh zapne. Hromadné zadání: `[vnější]`, `[myšlenka]`, `[bez]`. V řádku úkolu značka VNĚ / MYŠ. Tisk, export CSV (sloupec Druh) a RSS druh uvádějí; úkol bez priority má v RSS nejnižší váhu.
- **Celá obrazovka**: tlačítko F v záhlaví vedle přepínače vzhledu (na iPhonu se nezobrazuje – Safari to u stránek nepodporuje).
- **Klávesové zkratky** (mimo psaní do pole): **F** celá obrazovka, **N** nový úkol, **M** mapa úkolů, **C** kalendář v týdnu.

## 3.5 (17. 12.)
- **Přílohy u úkolů** (Cloudflare R2 přes Worker): v detailu úkolu sekce Přílohy, tlačítko + Soubor (víc souborů najednou, na telefonu i fotka), nejvýš 25 MB na soubor; fotky větší než 1,5 MB se před nahráním zmenší (delší strana 2560 px, JPEG). Otevření klepnutím na název. Mazání: správce cokoli, člen jen své. Návštěvník jen otevírá. Po smazání úkolu se jeho přílohy odstraní po 15 s (do té doby jde úkol vrátit). V řádku úkolu ikona 🗂 s počtem. Bez zapnutého úložiště se sekce neukazuje.
- **RSS „Nejvíc hoří“**: top 5 aktivních úkolů celého týmu. Skóre = termín (po termínu 60 + 2 za každý den, nejvýš +60; dnes 50; zítra 40; do 3 dnů 30; do 7 dnů 20; do 14 dnů 10; později 3; bez termínu 2 za každý týden stáří, nejvýš 20) + priorita (V 45, S 30, N 15). Odkaz v Nastavení → RSS (jen správce) s náhledem pořadí; Nový odkaz zneplatní starý. Položka obsahuje prioritu, termín, lidi, téma, podúkoly a odkaz `#ukol=<id>`, který v Boardu otevře detail úkolu.
- **Opravy (3.4)**: styl podúkolů z 3.2 prosakoval do záhlaví (rámeček kolem BOARD) a do seznamů kurzů a poznámek; ikony 📎 a A v řádku úkolu (3.3) se zalamovaly na druhý řádek kvůli kolizi třídy s kalendářem.

## 3.3 (12. 12.)
- **Řádek úkolu na jeden řádek** (Přehled i Úkoly → Seznam): vpravo drobné značky stejným písmem na účaří prvního řádku názvu – podúkoly (`1/3`), termín (červené `+3` = dny po termínu, jinak `dnes`, `zítra` nebo datum), lidé jako první tři písmena kapitálkami v jejich barvě (víc než dva: první dva a `+1`), tečka priority (červená V, oranžová S, šedá N). Téma se v řádku neukazuje (zůstává v detailu a ve filtrech). Dlouhý název nejvýš na dva řádky. Bloky beze změny.

## 3.2 (9. 12.)
- **Odložit** a **Čekám na** úplně odstraněny (tlačítko s hodinami, nabídka, sekce Odložené a Čekám na, pole v detailu, Přehled, souhrn týdne, Alan API).
- **Podúkoly** v detailu úkolu: tlačítko **+ Podúkol**, zaškrtávátko, × odebere (navždy, bez historie). Enter přidá další řádek, Backspace v prázdném ho smaže. Ukládá se tlačítkem Uložit. V seznamu a blocích odznak ☑ hotovo/celkem. Alan je dostane jen pro čtení.
- **Tisk a export úkolů** (Úkoly → Tisk): zobrazené / vybrané / všechny aktivní / všechny vč. hotových; seskupit podle termínu, priority, osoby, tématu; zahrnout podúkoly, popis. Tisk A4 na výšku (priorita, termín, kdo, téma, akce, stav, opakování; poznámky se netisknou), **Export CSV** pro Excel / Google Tabulky.
- **Tisk kalendáře**: měsíc na A4 na šířku, A3 na šířku nebo A3 na výšku; pololetí jako **Výpis a tabulka** nebo **Kalendář** (každý měsíc na vlastní straně A3).
- **Ikona** v záložce prohlížeče a jako ikona aplikace na ploše (tmavě modrá s bílým A).
- **Datum a čas** v záhlaví vlevo od lupy (na úzkém displeji jen čas).
- **Přepínač světlý / tmavý režim** v záhlaví (slunce / měsíc); „Podle systému“ dál v Můj účet. Opraveno: ikona lupy v okně Hledat byla přes celé okno. Záhlaví se nezalamuje na tabletu, na telefonu odhlášení ikonou.

## 3.1 (8. 12.)
- **Role** (Nastavení → Uživatelé → Upravit → Přístup):

| Přístup | Co smí |
|---|---|
| Administrátor | vše: uživatelé, Alan, import, mazání hotových, nastavení |
| Správce | vše kromě administrace: kurzy a akce (úpravy, vrácení změn), témata, šablony, mazání čehokoli |
| Člen | přidává a upravuje úkoly a poznámky; maže jen úkol přidělený **výhradně** jemu a vlastní poznámky; nemění kurzy, akce ani nastavení |
| Návštěvník | jen čte – nic nezaloží, neupraví ani nesmaže (ani přes Alana); může si změnit heslo |

  Pravidla hlídá server (Worker 1.6), Board navíc skrývá tlačítka, na která uživatel nemá právo. Sám sobě administrátor přístup odebrat nemůže.
- **Poznámka u úkolu** se v detailu roztáhne na celou délku textu; vpravo dole tlačítko **COPY** zkopíruje její text.
- Oprava: výběr víc lidí (Kdo) na počítači – položky už nejsou průhledné.
- Oprava: ikona hodin na Přehledu otevře Odložit, ne detail úkolu.

## 3.0 (8. 12.)
- Priorita všude v pořadí **N, S, V**; vybraná je výrazně barevná, bez bílého rámečku.
- **Kdo** při zadání úkolu: zaškrtnout lze víc lidí najednou (platí i jako výchozí pro hromadné zadání).
- Pole Nový úkol má vždy jeden řádek; při delším textu nebo víc řádcích (Shift+Enter, vložení) se roztáhne.
- **Detail úkolu**: změny se ukládají tlačítkem **Uložit** dole (Zavřít, Smazat, Historie vedle). Zavření s neuloženými změnami se zeptá (Uložit / Zahodit). Termín se při výběru data už nepřekresluje – opravuje chybné ukládání data hlavně na iPhonu.
- Úkoly: tlačítko **All** vedle filtrů – úplně všechny úkoly všech lidí bez filtrů (znovu klepnutím zpět).
- Pohledy **Bloky, Seznam, Mapa**; výchozí na počítači Bloky, na telefonu Seznam. **Mapa** = myšlenková mapa: uprostřed úkoly, kolem lidé, u nich jejich úkoly (barva = priorita, termín, téma); úkol s víc lidmi má čárkované spojnice k dalším. Klepnutí na člověka zvýrazní jeho úkoly, na úkol otevře detail; přibližování +/−/Celé, kolečkem s Ctrl, posun tažením.
- Kalendář: pořadí **Týden, Kurzy, Akce, Měsíc**, výchozí Týden.
- **Tisk** (Kalendář → Kurzy / Akce, mezi Historií změn a Upravit): měsíc (A4 na šířku, kalendář po týdnech) nebo pololetí (A3 na výšku / na šířku: rozpis kurzů jako tabulka, akce, svátky a prázdniny, úkoly). Zahrnout: kurzy, akce, svátky a prázdniny, úkoly s termínem. Otevře se náhled s tlačítkem Tisknout.

## 2.9 (7. 12.) – audit spolehlivosti a opravy
- **Fronta neodeslaných změn po kartách:** každá karta prohlížeče má vlastní frontu; dvě karty offline si už nepřepíšou neodeslané změny. Frontu zavřené karty převezme další spuštěná karta. Obnovení stránky si frontu ponechá.
- Neodeslané změny se po obnovení stránky offline hned zobrazí (dřív byly ve frontě, ale v seznamu chyběly).
- **Import zálohy s přehledem:** kolik záznamů je nových, stejných, starších a novějších v Boardu. Výchozí volba nepřepíše nic, co se v Boardu od zálohy změnilo. Čtení souboru funguje i ve starších Safari.
- **Stažení zálohy:** okno se dvěma tlačítky (.json a .txt) – Safari a některé prohlížeče blokovaly druhé automatické stažení. JSON nově obsahuje i historii změn rozpisu. Když server není dostupný, záloha to řekne (data ze zařízení).
- **Rozpis:** rozpracované úpravy se průběžně ukládají v zařízení – po obnovení stránky nebo zavření prohlížeče je Board nabídne k pokračování. Velké uložení (víc než 400 záznamů) jde po částech kvůli limitu výpočtu serveru. Úpravy rozpisu se se starým serverem nespustí (jasná hláška).
- **Server 1.5:** uložení rozpisu i vrácení změny zapisuje data a historii v jedné transakci (buď obojí, nebo nic).
- **Start při slabém signálu:** když síť do 4 s neodpoví, otevře se uložená verze stránky (dřív hrozilo „Aplikace se nespustila“).

## 2.8 (7. 12.)
- **Hromadné zadání:** do pole Nový úkol jde vložit víc úkolů, každý na řádek: `Text úkolu [komu] [priorita] [téma] [termín]` (dále `[17:00]`, `[každý týden / každé 2 týdny / každý měsíc / každý rok]`). Jakmile Board uvidí závorku nebo víc řádků, ukáže náhled všech úkolů (chyby červeně) a Enter / Přidat vše je přidá najednou. Kdo, Termín, Priorita a Téma ve formuláři platí pro řádky, kde chybí. Shift+Enter = nový řádek. Jména fungují i v pádech, data jako 5. 12., zítra, pondělí, za týden.
- **Nastavení → Hromadné zadání – návod pro AI:** vždy aktuální návod se seznamem lidí a témat, tlačítko Zkopírovat návod. Totéž pod „Jak psát“ v náhledu.
- **Opakované úkoly:** v detailu Opakovat (každý den / týden / 2 týdny / měsíc / rok). Po Hotovo vznikne další úkol se stejnými údaji a dalším termínem (stejný den v měsíci). Funguje i z Alana (Worker 1.4).
- **Čekám na…:** stav úkolu vedle Aktivní / Hotovo – na koho (člověk nebo text) a kdy připomenout. Úkol zmizí ze seznamů do sekce „Čekám na“ (dole v Úkolech); v den připomenutí je na Přehledu v kartě „Čekám na – připomenout“.
- **Odložit:** na počítači ikona hodin u úkolu (najetím), v detailu pole Odloženo do. Zítra / pozítří / pondělí / za týden / za 2 týdny / datum. Úkol se do té doby schová (sekce „Odložené“), termín se nemění.
- **Výběr a hromadné úpravy:** v Úkolech tlačítko Vybrat → klepáním označit úkoly → Přiřadit, Termín, Priorita, Téma, Odložit, Hotovo, Smazat (vše s Vrátit).
- **Přehled:** decentní pás 7 dní (lekce, akce, úkoly s termínem, odpadající lekce; klepnutím den). Tlačítko **Souhrn týdne** (v pondělí zvýrazněné): minulý týden hotovo, po termínu, úkoly a akce tohoto týdne, lekce a odpadající, změny v rozpisu za 7 dní, nejbližší akce s postupem úkolů; Zkopírovat jako text.
- **Detail akce (dashboard):** odpočet, navázané úkoly s ukazatelem hotovo (dají se rovnou odškrtnout), připnuté poznámky, Přidat úkol, **Ze šablony**.
- **Šablony úkolů k akcím** (Nastavení, pro každý druh akce): stejný zápis jako hromadné zadání, termín jako dny před akcí `[-14]`, `[0]`, `[+2]`. Bez osoby dostane úkol ten, kdo za akci odpovídá. Při přesunu akce (uložení rozpisu akcí) se termíny navázaných otevřených úkolů posunou o stejný počet dní.
- **Kopírovat pro web, EOS a e-mail** (Kalendář → Kurzy / Akce): termíny kurzu, celý rozpis období (i jako tabulka), odpadající lekce na 3 týdny, nadcházející akce.
- **Hledání:** lupa v hlavičce nebo Ctrl+K / ⌘K – úkoly (i hotové, čekající a odložené), akce, kurzy, poznámky k termínům, poznámky. Šipky + Enter.

## 2.7 (7. 12.) – rozpis kurzů a akcí
- **Kalendář → Kurzy:** živá tabulka jako „Termíny Artimo kurzy“ – číslo, kurz, lektor, termín, délka, týdny po měsících (v buňce den), počet lekcí. Přepínání období Zima / Jaro. Značky: „–“ červeně = nekoná se, „–“ šedě = svátek nebo prázdniny, modře = přesunuto, podtržení = jiný čas, šrafování = týden bez termínu. Najetím na číslo čas a poznámka.
- **Kalendář → Akce:** tabulka akcí po měsících (datum, den, čas, název, druh, místo, odpovídá, poznámka).
- **Jen pro čtení, dokud se neklepne na Upravit.** V režimu úprav: přidat kurz (řádek), upravit číslo / název / lektora přímo v tabulce, čas kurzu (všechny budoucí termíny), klepnutím na číslo upravit nebo smazat termín nebo označit „nekoná se“, klepnutím do prázdného políčka přidat termín, tlačítko Kurz → barva, blok, poznámka, řada termínů, smazání. Akce stejně (klepnutí na řádek, Nová akce).
- Změny se sbírají v konceptu a **ukládají najednou** tlačítkem Uložit po kontrole seznamu změn. Změněné je v tabulce zvýrazněné. Zrušit = nic se nezmění. Odchod z Kalendáře s neuloženými úpravami se ptá.
- **Ochrana proti omylům a přepsání:**
  - Týden a Měsíc jsou jen pro čtení – nic nejde přetáhnout ani upravit; klepnutí ukáže podrobnosti.
  - Upravovat smí jen správce, vedení a manažeři; trenéři rozpis jen vidí.
  - Když někdo rozpis právě upravuje, ostatní to uvidí (zámek 20 minut, kurzy a akce zvlášť).
  - Server uložení odmítne, pokud mezitím někdo změnil stejné termíny nebo akce – nic se nepřepíše, zobrazí se seznam vlastních změn ke zkopírování.
  - Běžný zápis kurzů, lekcí a akcí server odmítne (např. starší verze Boardu v jiném zařízení). Výjimka: import zálohy správcem.
- **Historie změn:** kdo, kdy a co přesně uložil (každý termín, čas, lektor, akce). Správce může uloženou změnu vrátit – jen pokud se ty záznamy od té doby znovu nezměnily.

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
