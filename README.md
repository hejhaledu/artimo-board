# Artimo Board v0.1 (beta)

Aplikace pro vedení Artima: úkoly, kurzy a lekce, kalendář, poznámky.
Bez nastavení Firebase funguje jen ukázka: `…/artimo-board/?demo=1`.

## Soubory
| Soubor | Kam |
|---|---|
| `index.html`, `sw.js`, `config.js` | do repozitáře `artimo-board` na GitHubu (GitHub Pages) |
| `firestore.rules` | obsah vložit do Firebase → Firestore → Pravidla |
| `alan/` | **nenahrávat na GitHub**, zkopírovat na Mac mini |

## 1. Firebase (jednou)
1. https://console.firebase.google.com → **Přidat projekt** → název `artimo-board` (Google Analytics není potřeba). Tarif zůstává Spark (zdarma).
2. **Build → Firestore Database → Vytvořit databázi** → umístění `europe-west3 (Frankfurt)` → produkční režim.
3. Firestore → záložka **Pravidla** → nahradit celý obsah souborem `firestore.rules` → **Publikovat**.
4. **Build → Authentication → Začínáme → Email/heslo** → zapnout (jen první přepínač) → Uložit.
5. Ozubené kolo → **Nastavení projektu → Obecné → Vaše aplikace → ikona </>** → přezdívka `artimo-board-web` (Hosting nezaškrtávat) → zaregistrovat. Hodnoty z `firebaseConfig` přepsat do `config.js` (apiKey, authDomain, projectId, storageBucket, messagingSenderId, appId).

## 2. První správce (jednou)
1. Authentication → **Users → Add user**: e-mail `martin@board.artimo.cz`, heslo podle sebe. Přihlašovací jméno v Boardu je pak jen `martin`.
2. Zkopírovat **User UID** nového uživatele.
3. Firestore → **Spustit kolekci** → ID kolekce `members` → ID dokumentu = zkopírované UID → pole:
   - `name` (string) `Martin`
   - `username` (string) `martin`
   - `role` (string) `admin`
   - `color` (string) `#F5D3A8`

Další uživatele (máma, Lucie, Alan…) už zakládáte přímo v Boardu: **Nastavení → Přidat uživatele**.
Odebrání přístupu v Boardu smaže jen členství; účet v Authentication můžete smazat ručně.

## 3. GitHub Pages
1. Nový veřejný repozitář `artimo-board` → **Add file → Upload files** → `index.html`, `sw.js`, `config.js`.
2. **Settings → Pages** → Deploy from a branch → `main` / `(root)` → Save.
3. Adresa: https://hejhaledu.github.io/artimo-board/
4. Aktualizace: nahrát nový `index.html` (a `sw.js`, pokud se změnil). `config.js` se při aktualizacích nemění.

API klíč v `config.js` není tajný; data chrání přihlášení a pravidla Firestore (číst a zapisovat smí jen uživatel v kolekci `members`).

## 4. Alan (Mac mini)
1. Složku `alan/` zkopírovat na Mac mini.
2. V Boardu založit uživatele `alan` (role Člen).
3. `config.example.json` zkopírovat jako `config.json` a vyplnit apiKey, projectId a heslo uživatele `alan`.
4. Zkouška: `python3 artimo_board.py due --days 7`

Příkazy (výstup je JSON):
```
python3 artimo_board.py export ./board-data           # všechna data do JSON souborů
python3 artimo_board.py tasks --open
python3 artimo_board.py due --days 3
python3 artimo_board.py events --from 2026-12-01 --to 2026-12-31
python3 artimo_board.py lessons-today
python3 artimo_board.py add-event "Vánoční ples" 2026-12-12 --start 19:00 --end 23:59 --place Jirny --owner lucie
python3 artimo_board.py add-task "Objednat medaile" --due 2026-12-05 --priority 3 --topic Soutěže --assign lucie
python3 artimo_board.py done <id úkolu>
```
Akce vložené Alanem mají v Boardu štítek „vložil Alan“. Skript potřebuje jen Python 3 (žádné balíčky).

## Ovládání v kostce
- **Rychlý úkol**: `Objednat medaile @Lucie !vysoká #Soutěže 5.12.` (osoba, priorita, téma nebo štítek, termín: dnes, zítra, ve čtvrtek, 5.12.)
- Klávesa **N** = nový úkol (mimo textová pole).
- **Kurzy → Vygenerovat termíny**: dny v týdnu, čas, rozsah; svátky a školní prázdniny se vynechají.
- **Týdenní rozvrh**: lekci přesunete přetažením, dvojklik do prázdna přidá lekci.
- Přesunutá lekce si pamatuje původní termín (štítek Přesunuto, tlačítko Vrátit na původní termín).
- Smazání a hromadné úpravy jdou několik sekund vrátit tlačítkem **Vrátit**.
