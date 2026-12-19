# Gościna · 7nieznajomy

Anonimowy czat z nieznajomymi – **Node.js 22 + Express 5 + Socket.IO 4**, bez frameworków po stronie klienta.

## Funkcje

- 🎲 **Losowy nieznajomy** – rozmowa 1:1, `Esc` ×2 aby się rozłączyć, kolejne `Esc` → następna osoba
- 🏷️ **Pokoje tematyczne** – publiczne pokoje grupowe (do 50 osób) z licznikiem obecnych na żywo
- 🔒 **Prywatne pokoje** – własna nazwa i limit osób (2–20), zaproszenie linkiem lub 10-znakowym kodem; pokój znika, gdy wszyscy wyjdą
- ✏️ Własna ksywka (pamiętana w przeglądarce), wskaźnik „pisze…”, licznik nieprzeczytanych w tytule karty
- 🌗 Motyw jasny / ciemny / systemowy, responsywny układ (telefon, tablet, desktop), PWA (manifest)
- ♿ Dostępność: role ARIA, `aria-live`, pełna obsługa klawiatury, `prefers-reduced-motion`

## Bezpieczeństwo

| Zagrożenie | Zabezpieczenie |
|---|---|
| XSS | treść wiadomości wstawiana wyłącznie przez `textContent`; restrykcyjny **CSP** bez `unsafe-inline` |
| Cross-Site WebSocket Hijacking | weryfikacja nagłówka `Origin` przy handshake (opcjonalnie `ALLOWED_ORIGINS`) |
| Flood / spam | token bucket per połączenie: ogólny, dla wiadomości i dla operacji na pokojach; rozłączenie przy powtarzających się naruszeniach |
| Wiele kart / boty | limit równoczesnych połączeń z jednego IP (`MAX_CONNECTIONS_PER_IP`) |
| Złośliwe dane | walidacja typów i długości wszystkich zdarzeń; usuwanie znaków sterujących, bidi i zero-width (podszywanie się pod ksywki) |
| Zgadywanie pokoi | kody z `crypto.randomBytes` (31¹⁰ kombinacji), kod w części `#` URL – nie trafia do logów serwera ani nagłówka Referer |
| Duże pakiety | `maxHttpBufferSize` 8 KB, timeouty HTTP |
| Inne | `X-Frame-Options`, `Referrer-Policy: no-referrer`, `nosniff`, COOP/CORP, `Permissions-Policy`, HSTS za HTTPS, brak `X-Powered-By`, blokada plików ukrytych, brak stack trace w odpowiedziach, kontener uruchamiany jako użytkownik bez uprawnień root |

Serwer nie przechowuje historii rozmów – wiadomości są tylko przekazywane dalej.

## Uruchomienie

```bash
npm install
npm start          # http://localhost:3000
npm run dev        # tryb developerski z automatycznym restartem
npm test           # testy jednostkowe i integracyjne (node:test)
```

Docker:

```bash
docker build -t goscina .
docker run -p 3000:3000 goscina
```

### Deploy na Render (darmowo)

Repozytorium zawiera `render.yaml`. Na [render.com](https://render.com): **New → Blueprint**, wybierz to repozytorium i gałąź – Render sam zbuduje i uruchomi aplikację (WebSockety działają na darmowym planie; usługa usypia po ~15 min bez ruchu, pierwsze wejście budzi ją w ok. 30–60 s).

### Zmienne środowiskowe

| Zmienna | Domyślnie | Opis |
|---|---|---|
| `PORT` | `3000` | port HTTP |
| `HOST` | `0.0.0.0` | adres nasłuchu |
| `TRUST_PROXY` | `false` | ustaw `true` za reverse proxy (IP z `X-Forwarded-For`, HSTS) |
| `ALLOWED_ORIGINS` | (ten sam host) | lista dozwolonych originów oddzielona przecinkami |
| `MAX_CONNECTIONS_PER_IP` | `8` | limit równoczesnych połączeń z jednego IP |

## Struktura

```
src/
  server.js      – start serwera, graceful shutdown
  app.js         – Express + Socket.IO, konfiguracja
  chat.js        – obsługa zdarzeń czatu
  rooms.js       – logika pokoi i kolejki losowania (bez zależności od transportu)
  validation.js  – walidacja i normalizacja danych od klienta
  security.js    – nagłówki, kontrola Origin, limity
public/          – klient: HTML, nowoczesny CSS (light-dark(), oklch, nesting), ES modules
test/            – testy node:test
```
