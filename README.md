# Gościna · 7nieznajomy

Anonimowy czat z nieznajomymi – **Node.js 22 + Express 5 + Socket.IO 4**, bez frameworków po stronie klienta.

## Funkcje

- 🎲 **Losowy nieznajomy** – rozmowa 1:1, `Esc` ×2 aby się rozłączyć, kolejne `Esc` → następna osoba
- 📹 **Wideo w rozmowie 1:1** (WebRTC, peer-to-peer) – tylko za zgodą obu stron, obraz rozmówcy domyślnie rozmyty, wyciszanie mikrofonu i wyłączanie kamery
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

**Wideo:** obraz i dźwięk płyną bezpośrednio między przeglądarkami (szyfrowanie DTLS-SRTP) i nie przechodzą przez serwer. Serwer przekazuje tylko sygnalizację WebRTC – wyłącznie partnerowi z rozmowy 1:1 i dopiero po zaakceptowaniu propozycji wideo (stan zgody pilnowany po stronie serwera); pola sygnałów są walidowane i limitowane.

## Uruchomienie

```bash
npm install
npm start          # http://localhost:3000
npm run dev        # tryb developerski z automatycznym restartem
npm test           # testy jednostkowe i integracyjne (node:test)
```

### Dostęp z innych urządzeń w sieci (telefon, laptop)

Serwer domyślnie nasłuchuje na wszystkich interfejsach (`HOST=0.0.0.0`), więc po `npm start`:

1. Sprawdź adres IP komputera w sieci lokalnej:
   - Windows: `ipconfig` → „Adres IPv4”, np. `192.168.1.23`
   - macOS: `ipconfig getifaddr en0`
   - Linux: `hostname -I`
2. Na innym urządzeniu w tej samej sieci Wi-Fi otwórz `http://192.168.1.23:3000`.
3. Jeśli strona się nie otwiera – zezwól Node.js w zaporze systemu (Windows pyta o to przy pierwszym uruchomieniu; wybierz „Sieci prywatne”).

> ⚠️ **Wideo w sieci lokalnej nie zadziała pod adresem `http://192.168.x.x`** – przeglądarki udostępniają kamerę tylko na stronach HTTPS (oraz na `localhost`). Do testów wideo na telefonie użyj hostingu z HTTPS (np. Render) albo tunelu HTTPS (np. `npx localtunnel --port 3000`, Cloudflare Tunnel).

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
| `ICE_SERVERS` | publiczne STUN Google i Cloudflare | serwery ICE dla wideo jako JSON, np. `[{"urls":"turn:turn.example.com:3478","username":"u","credential":"p"}]`. Bez serwera TURN wideo może nie połączyć się w części sieci komórkowych i firmowych |

## Struktura

```
src/
  server.js      – start serwera, graceful shutdown
  app.js         – Express + Socket.IO, konfiguracja
  chat.js        – obsługa zdarzeń czatu
  rooms.js       – logika pokoi i kolejki losowania (bez zależności od transportu)
  validation.js  – walidacja i normalizacja danych od klienta (w tym sygnałów WebRTC)
  security.js    – nagłówki, kontrola Origin, limity
public/          – klient: HTML, nowoczesny CSS (light-dark(), oklch, nesting), ES modules
  app.js         – logika interfejsu czatu
  video.js       – wideo 1:1 (WebRTC)
test/            – testy node:test
```
